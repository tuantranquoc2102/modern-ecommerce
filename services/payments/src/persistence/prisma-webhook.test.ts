import { describe, it, expect, beforeEach } from 'vitest';
import { persistWebhook } from './prisma-webhook';
import { FakePrisma } from './fake-prisma';
import type { NormalizedEvent } from '../webhooks/handler';

const NOW_ISO = '2026-06-26T00:00:00.000Z';

const success: NormalizedEvent = {
  providerEventId: 'evt_1',
  orderId: 'order_1',
  paymentId: 'pi_1',
  isPaymentSuccess: true,
};

function input(over: Partial<Parameters<typeof persistWebhook>[1]> = {}) {
  return {
    provider: 'STRIPE',
    ev: success,
    eventType: 'payment_intent.succeeded',
    payload: { id: 'evt_1', raw: true },
    signatureValid: true,
    occurredAtIso: NOW_ISO,
    ...over,
  };
}

describe('persistWebhook (Prisma idempotency store + outbox publisher)', () => {
  let db: FakePrisma;
  beforeEach(() => { db = new FakePrisma(); });

  it('writes a WebhookEvent audit row AND an ORDER.PAID outbox row atomically', async () => {
    const out = await persistWebhook(db, input());
    expect(out).toEqual({ status: 'PROCESSED', orderId: 'order_1' });

    expect(db.webhookEvents.size).toBe(1);
    const wh = [...db.webhookEvents.values()][0];
    expect(wh).toMatchObject({ provider: 'STRIPE', providerEventId: 'evt_1', eventType: 'payment_intent.succeeded', signatureValid: true });
    expect(wh.payload).toEqual({ id: 'evt_1', raw: true });

    expect(db.outboxEvents).toHaveLength(1);
    expect(db.outboxEvents[0]).toMatchObject({ aggregateType: 'Order', aggregateId: 'order_1', eventType: 'ORDER.PAID', publishedAt: null });
    expect(db.outboxEvents[0].payload).toMatchObject({ type: 'ORDER.PAID', orderId: 'order_1', paymentId: 'pi_1' });
  });

  it('is idempotent on replay: second delivery is DUPLICATE, no second outbox row', async () => {
    await persistWebhook(db, input());
    const second = await persistWebhook(db, input());
    expect(second).toEqual({ status: 'DUPLICATE' });
    expect(db.webhookEvents.size).toBe(1);
    expect(db.outboxEvents).toHaveLength(1);
  });

  it('records the audit row but emits NO outbox event for a non-success event', async () => {
    const out = await persistWebhook(db, input({ ev: { ...success, isPaymentSuccess: false }, eventType: 'payment_intent.payment_failed' }));
    expect(out.status).toBe('PROCESSED');
    expect(db.webhookEvents.size).toBe(1);
    expect(db.outboxEvents).toHaveLength(0);
  });

  it('rolls back the outbox write when a concurrent duplicate loses the race (P2002)', async () => {
    // seen() returns null, publish() inserts an outbox row, then mark() throws
    // P2002 — the whole transaction must roll back, leaving zero outbox rows.
    db.forceCreateConflict = true;
    const out = await persistWebhook(db, input());
    expect(out).toEqual({ status: 'DUPLICATE' });
    expect(db.webhookEvents.size).toBe(0);
    expect(db.outboxEvents).toHaveLength(0); // <-- outbox write rolled back
  });
});
