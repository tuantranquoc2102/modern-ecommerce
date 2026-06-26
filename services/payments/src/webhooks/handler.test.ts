import { createHmac } from 'node:crypto';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  handlePaymentWebhook,
  type IdempotencyStore,
  type EventPublisher,
  type OrderPaidEvent,
} from './handler';

const SECRET = 'whsec_abc';
const NOW = 1_700_000_000;
const sign = (b: string) => createHmac('sha256', SECRET).update(b).digest('hex');

class MemStore implements IdempotencyStore {
  private keys = new Set<string>();
  async seen(p: string, e: string) { return this.keys.has(`${p}:${e}`); }
  async mark(p: string, e: string) { this.keys.add(`${p}:${e}`); }
}
class SpyPublisher implements EventPublisher {
  events: OrderPaidEvent[] = [];
  async publish(e: OrderPaidEvent) { this.events.push(e); }
}

const body = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    providerEventId: 'evt_1',
    eventType: 'payment.succeeded',
    orderId: 'order_1',
    paymentId: 'pay_1',
    ...over,
  });

describe('handlePaymentWebhook', () => {
  let store: MemStore;
  let pub: SpyPublisher;
  beforeEach(() => { store = new MemStore(); pub = new SpyPublisher(); });

  const req = (raw: string) => ({
    provider: 'stripe', secret: SECRET, rawBody: raw,
    signatureHeader: sign(raw), timestamp: NOW, now: NOW,
  });

  it('processes a valid event and emits exactly one ORDER.PAID', async () => {
    const raw = body();
    const out = await handlePaymentWebhook(req(raw), store, pub);
    expect(out).toEqual({ status: 'PROCESSED', orderId: 'order_1' });
    expect(pub.events).toHaveLength(1);
    expect(pub.events[0]).toMatchObject({ type: 'ORDER.PAID', orderId: 'order_1' });
  });

  it('does NOT double-credit on replay (idempotency)', async () => {
    const raw = body();
    await handlePaymentWebhook(req(raw), store, pub);
    const second = await handlePaymentWebhook(req(raw), store, pub);
    expect(second).toEqual({ status: 'DUPLICATE' });
    expect(pub.events).toHaveLength(1); // still exactly one
  });

  it('rejects a forged signature before any processing', async () => {
    const raw = body();
    const out = await handlePaymentWebhook(
      { provider: 'stripe', secret: SECRET, rawBody: raw, signatureHeader: 'deadbeef'.repeat(8), timestamp: NOW, now: NOW },
      store, pub,
    );
    expect(out.status).toBe('REJECTED');
    expect(pub.events).toHaveLength(0);
  });

  it('does not emit ORDER.PAID for non-success event types', async () => {
    const raw = body({ eventType: 'payment.failed' });
    const out = await handlePaymentWebhook(req(raw), store, pub);
    expect(out.status).toBe('PROCESSED');
    expect(pub.events).toHaveLength(0);
  });

  it('rejects malformed JSON payloads', async () => {
    const out = await handlePaymentWebhook(req('not json'), store, pub);
    expect(out).toMatchObject({ status: 'REJECTED' });
  });
});
