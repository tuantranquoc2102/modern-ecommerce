import { createHmac } from 'node:crypto';
import { describe, it, expect, beforeEach } from 'vitest';
import { handleStripeWebhook } from './webhook';
import type { IdempotencyStore, EventPublisher, OrderPaidEvent } from '../../webhooks/handler';

const SECRET = 'whsec_stripe';
const NOW = 1_700_000_000;

function header(body: string, t = NOW): string {
  const sig = createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex');
  return `t=${t},v1=${sig}`;
}

const event = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    id: 'evt_stripe_1',
    type: 'payment_intent.succeeded',
    data: { object: { id: 'pi_1', metadata: { orderId: 'order_1' } } },
    ...over,
  });

class MemStore implements IdempotencyStore {
  keys = new Set<string>();
  async seen(p: string, e: string) { return this.keys.has(`${p}:${e}`); }
  async mark(p: string, e: string) { this.keys.add(`${p}:${e}`); }
}
class SpyPublisher implements EventPublisher {
  events: OrderPaidEvent[] = [];
  async publish(e: OrderPaidEvent) { this.events.push(e); }
}

describe('handleStripeWebhook (end-to-end ingestion)', () => {
  let store: MemStore;
  let pub: SpyPublisher;
  beforeEach(() => { store = new MemStore(); pub = new SpyPublisher(); });

  const req = (body: string) => ({ rawBody: body, signatureHeader: header(body), signingSecret: SECRET, now: NOW });

  it('verifies, normalizes a payment_intent.succeeded, and emits ORDER.PAID once', async () => {
    const body = event();
    const out = await handleStripeWebhook(req(body), store, pub);
    expect(out).toEqual({ status: 'PROCESSED', orderId: 'order_1' });
    expect(pub.events).toHaveLength(1);
    expect(pub.events[0]).toMatchObject({ type: 'ORDER.PAID', orderId: 'order_1', paymentId: 'pi_1', method: 'STRIPE' });
  });

  it('is idempotent on Stripe retry (same evt id → no second ORDER.PAID)', async () => {
    const body = event();
    await handleStripeWebhook(req(body), store, pub);
    const second = await handleStripeWebhook(req(body), store, pub);
    expect(second).toEqual({ status: 'DUPLICATE' });
    expect(pub.events).toHaveLength(1);
  });

  it('rejects a forged signature without emitting', async () => {
    const body = event();
    const out = await handleStripeWebhook(
      { rawBody: body, signatureHeader: `t=${NOW},v1=${'0'.repeat(64)}`, signingSecret: SECRET, now: NOW },
      store, pub,
    );
    expect(out.status).toBe('REJECTED');
    expect(pub.events).toHaveLength(0);
  });

  it('processes but does not emit for non-success event types', async () => {
    const body = event({ type: 'payment_intent.payment_failed' });
    const out = await handleStripeWebhook(req(body), store, pub);
    expect(out.status).toBe('PROCESSED');
    expect(pub.events).toHaveLength(0);
  });

  it('rejects events missing orderId metadata', async () => {
    const body = event({ data: { object: { id: 'pi_1', metadata: {} } } });
    const out = await handleStripeWebhook(req(body), store, pub);
    expect(out).toMatchObject({ status: 'REJECTED' });
  });
});
