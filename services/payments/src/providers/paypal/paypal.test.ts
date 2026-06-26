import Fastify from 'fastify';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createPayPalClient, type HttpTransport, type HttpResponse } from './client';
import { PayPalProvider } from './provider';
import { handlePayPalWebhook, type PayPalWebhookVerifier } from './webhook';
import { registerPayPalRoutes } from './route';
import type { IdempotencyStore, EventPublisher, OrderPaidEvent } from '../../webhooks/handler';

const cfg = { clientId: 'cid', clientSecret: 'secret' };
const NOW = 1_700_000_000_000;

// Route transport responses by URL so one fake covers token + order.
function routedTransport(map: (url: string) => HttpResponse) {
  const post = vi.fn<HttpTransport['post']>(async (url) => map(url));
  return { transport: { post } as HttpTransport, post };
}

const TOKEN_OK: HttpResponse = { status: 200, body: { access_token: 'A-TOKEN', expires_in: 3600 } };
const ORDER_OK: HttpResponse = {
  status: 201,
  body: { id: 'ORD-PP-1', links: [{ rel: 'self', href: 's' }, { rel: 'approve', href: 'https://paypal/approve/ORD-PP-1' }] },
};

describe('createPayPalClient.createOrder', () => {
  it('fetches a token, creates an order in USD, and returns the approve link', async () => {
    const { transport, post } = routedTransport((url) => (url.includes('/oauth2/token') ? TOKEN_OK : ORDER_OK));
    const client = createPayPalClient(transport, cfg, () => NOW);

    const order = await client.createOrder({ orderId: 'o1', amountMinor: 2599, currency: 'USD', customer: { email: 'e' }, returnUrl: 'r' });
    expect(order).toEqual({ id: 'ORD-PP-1', approveUrl: 'https://paypal/approve/ORD-PP-1' });

    const orderCall = post.mock.calls.find(([u]) => u.includes('/v2/checkout/orders'))!;
    const body = orderCall[1].body as { purchase_units: Array<{ custom_id: string; amount: { value: string } }> };
    expect(body.purchase_units[0].custom_id).toBe('o1'); // matched on the webhook later
    expect(body.purchase_units[0].amount.value).toBe('25.99'); // cents → decimal string
    expect(orderCall[1].headers.Authorization).toBe('Bearer A-TOKEN');
  });

  it('caches the access token across calls', async () => {
    const { transport, post } = routedTransport((url) => (url.includes('/oauth2/token') ? TOKEN_OK : ORDER_OK));
    const client = createPayPalClient(transport, cfg, () => NOW);
    await client.createOrder({ orderId: 'o1', amountMinor: 100, currency: 'USD', customer: { email: 'e' }, returnUrl: 'r' });
    await client.createOrder({ orderId: 'o2', amountMinor: 100, currency: 'USD', customer: { email: 'e' }, returnUrl: 'r' });
    expect(post.mock.calls.filter(([u]) => u.includes('/oauth2/token'))).toHaveLength(1); // token fetched once
  });

  it('rejects a non-USD currency', async () => {
    const { transport } = routedTransport(() => TOKEN_OK);
    const client = createPayPalClient(transport, cfg, () => NOW);
    await expect(client.createOrder({ orderId: 'o', amountMinor: 1, currency: 'VND', customer: { email: 'e' }, returnUrl: 'r' })).rejects.toThrow(/USD/);
  });
});

describe('PayPalProvider.createIntent', () => {
  it('returns an APPROVE action', async () => {
    const client = { createOrder: vi.fn().mockResolvedValue({ id: 'ORD-9', approveUrl: 'https://paypal/approve/9' }) };
    const res = await new PayPalProvider(client).createIntent({ orderId: 'o', amountMinor: 500, currency: 'USD', customer: { email: 'e' }, returnUrl: 'r' });
    expect(res).toEqual({ paymentId: 'ORD-9', method: 'PAYPAL', action: { kind: 'APPROVE', approveUrl: 'https://paypal/approve/9' } });
  });
});

// ── Webhook ────────────────────────────────────────────────────────────────
const verifierReturning = (ok: boolean): PayPalWebhookVerifier => ({ verify: vi.fn().mockResolvedValue(ok) });

const captureEvent = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    id: 'WH-1',
    event_type: 'PAYMENT.CAPTURE.COMPLETED',
    resource: { id: 'CAPTURE-1', custom_id: 'order_1' },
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

describe('handlePayPalWebhook', () => {
  let store: MemStore; let pub: SpyPublisher;
  beforeEach(() => { store = new MemStore(); pub = new SpyPublisher(); });
  const req = (raw: string) => ({ headers: {}, rawBody: raw, now: NOW / 1000 });

  it('verifies and emits ORDER.PAID for a completed capture', async () => {
    const out = await handlePayPalWebhook(req(captureEvent()), verifierReturning(true), store, pub);
    expect(out).toEqual({ status: 'PROCESSED', orderId: 'order_1' });
    expect(pub.events[0]).toMatchObject({ method: 'PAYPAL', orderId: 'order_1', paymentId: 'CAPTURE-1' });
  });

  it('rejects when PayPal verification fails', async () => {
    const out = await handlePayPalWebhook(req(captureEvent()), verifierReturning(false), store, pub);
    expect(out).toMatchObject({ status: 'REJECTED', reason: 'INVALID_SIGNATURE' });
    expect(pub.events).toHaveLength(0);
  });

  it('is idempotent on a replayed webhook (same event id)', async () => {
    await handlePayPalWebhook(req(captureEvent()), verifierReturning(true), store, pub);
    expect(await handlePayPalWebhook(req(captureEvent()), verifierReturning(true), store, pub)).toEqual({ status: 'DUPLICATE' });
    expect(pub.events).toHaveLength(1);
  });

  it('acks a non-capture event without emitting', async () => {
    const out = await handlePayPalWebhook(req(captureEvent({ event_type: 'PAYMENT.CAPTURE.PENDING' })), verifierReturning(true), store, pub);
    expect(out.status).toBe('PROCESSED');
    expect(pub.events).toHaveLength(0);
  });
});

describe('PayPal Fastify routes', () => {
  it('POST /orders creates; /webhook verifies, emits once, 200', async () => {
    const events: OrderPaidEvent[] = [];
    const keys = new Set<string>();
    const client = { createOrder: vi.fn().mockResolvedValue({ id: 'O', approveUrl: 'https://a' }) };
    const app = Fastify();
    registerPayPalRoutes(app, {
      provider: new PayPalProvider(client),
      verifier: verifierReturning(true),
      store: { async seen(p, e) { return keys.has(`${p}:${e}`); }, async mark(p, e) { keys.add(`${p}:${e}`); } },
      publisher: { async publish(e) { events.push(e); } },
    });

    const create = await app.inject({ method: 'POST', url: '/payments/paypal/orders', payload: { orderId: 'o', amountMinor: 100, currency: 'USD', customer: { email: 'e' }, returnUrl: 'r' } });
    expect(create.statusCode).toBe(201);
    expect(create.json()).toMatchObject({ action: { kind: 'APPROVE' } });

    const hook = await app.inject({ method: 'POST', url: '/payments/paypal/webhook', headers: { 'content-type': 'application/json' }, payload: captureEvent() });
    expect(hook.statusCode).toBe(200);
    expect(events).toHaveLength(1);
    await app.close();
  });
});
