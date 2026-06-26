import { createHmac } from 'node:crypto';
import Fastify from 'fastify';
import { describe, it, expect } from 'vitest';
import { registerStripeRoutes } from './route';
import { StripeProvider, type StripePaymentIntentsPort } from './provider';
import type { IdempotencyStore, EventPublisher, OrderPaidEvent } from '../../webhooks/handler';
import { FakePrisma } from '../../persistence/fake-prisma';

const SECRET = 'whsec_route_test';

function buildApp() {
  const events: OrderPaidEvent[] = [];
  const keys = new Set<string>();
  const store: IdempotencyStore = {
    async seen(p, e) { return keys.has(`${p}:${e}`); },
    async mark(p, e) { keys.add(`${p}:${e}`); },
  };
  const publisher: EventPublisher = { async publish(e) { events.push(e); } };
  const intents: StripePaymentIntentsPort = {
    async create() { return { id: 'pi_route', client_secret: 'pi_route_secret' }; },
  };
  const app = Fastify();
  registerStripeRoutes(app, { provider: new StripeProvider(intents), store, publisher, signingSecret: SECRET });
  return { app, events };
}

function sign(body: string): string {
  const t = Math.floor(Date.now() / 1000);
  return `t=${t},v1=${createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex')}`;
}

describe('Stripe Fastify routes (HTTP wiring)', () => {
  it('POST /intents returns a client_secret', async () => {
    const { app } = buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/payments/stripe/intents',
      payload: { orderId: 'o1', amountMinor: 1000, currency: 'USD', customer: { email: 'a@b.c' }, returnUrl: 'r' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ method: 'STRIPE', action: { kind: 'CLIENT_SECRET' } });
    await app.close();
  });

  it('accepts a correctly signed webhook over the RAW body and emits ORDER.PAID', async () => {
    const { app, events } = buildApp();
    const body = JSON.stringify({
      id: 'evt_route_1', type: 'payment_intent.succeeded',
      data: { object: { id: 'pi_1', metadata: { orderId: 'order_77' } } },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/payments/stripe/webhook',
      headers: { 'content-type': 'application/json', 'stripe-signature': sign(body) },
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ orderId: 'order_77', method: 'STRIPE' });
    await app.close();
  });

  it('returns 400 for a forged signature and emits nothing', async () => {
    const { app, events } = buildApp();
    const body = JSON.stringify({ id: 'evt_x', type: 'payment_intent.succeeded', data: { object: { id: 'pi', metadata: { orderId: 'o' } } } });
    const res = await app.inject({
      method: 'POST',
      url: '/payments/stripe/webhook',
      headers: { 'content-type': 'application/json', 'stripe-signature': 't=1,v1=deadbeef' },
      payload: body,
    });
    expect(res.statusCode).toBe(400);
    expect(events).toHaveLength(0);
    await app.close();
  });

  it('persists to the DB (Prisma path): writes WebhookEvent + OutboxEvent through HTTP', async () => {
    const db = new FakePrisma();
    const app = Fastify();
    const intents: StripePaymentIntentsPort = { async create() { return { id: 'pi', client_secret: 's' }; } };
    registerStripeRoutes(app, { provider: new StripeProvider(intents), prisma: db, signingSecret: SECRET });

    const body = JSON.stringify({ id: 'evt_db', type: 'payment_intent.succeeded', data: { object: { id: 'pi_db', metadata: { orderId: 'order_db' } } } });
    const res = await app.inject({
      method: 'POST', url: '/payments/stripe/webhook',
      headers: { 'content-type': 'application/json', 'stripe-signature': sign(body) }, payload: body,
    });
    expect(res.statusCode).toBe(200);
    expect(db.webhookEvents.size).toBe(1);
    expect(db.outboxEvents).toHaveLength(1);
    expect(db.outboxEvents[0]).toMatchObject({ eventType: 'ORDER.PAID', aggregateId: 'order_db' });
    await app.close();
  });

  it('returns 200 on a duplicate delivery without re-emitting', async () => {
    const { app, events } = buildApp();
    const body = JSON.stringify({ id: 'evt_dup', type: 'payment_intent.succeeded', data: { object: { id: 'pi', metadata: { orderId: 'o' } } } });
    const headers = { 'content-type': 'application/json', 'stripe-signature': sign(body) };
    await app.inject({ method: 'POST', url: '/payments/stripe/webhook', headers, payload: body });
    const res2 = await app.inject({ method: 'POST', url: '/payments/stripe/webhook', headers, payload: body });
    expect(res2.statusCode).toBe(200);
    expect(events).toHaveLength(1);
    await app.close();
  });
});
