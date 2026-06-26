import Fastify from 'fastify';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { buildIpnSignature, verifyIpnSignature, type MomoIpnFields } from './signature';
import { MomoProvider, type HttpTransport, type HttpResponse } from './provider';
import { handleMomoWebhook } from './webhook';
import { registerMomoRoutes } from './route';
import type { IdempotencyStore, EventPublisher, OrderPaidEvent } from '../../webhooks/handler';

const ACCESS = 'accessKey1';
const SECRET = 'secretKey1';
const NOW = 1_700_000_000_000;

const cfg = { partnerCode: 'MOMOABC', accessKey: ACCESS, secretKey: SECRET, ipnUrl: 'https://shop/ipn' };

function transportReturning(res: HttpResponse) {
  const post = vi.fn<HttpTransport['post']>().mockResolvedValue(res);
  return { transport: { post } as HttpTransport, post };
}

const CREATE_OK: HttpResponse = {
  status: 200,
  body: { resultCode: 0, payUrl: 'https://pay', deeplink: 'momo://pay', qrCodeUrl: 'https://qr.png', orderId: 'order_1' },
};

// ── Provider ──────────────────────────────────────────────────────────────
describe('MomoProvider.createIntent', () => {
  it('WEB channel → REDIRECT to payUrl, signs the request', async () => {
    const { transport, post } = transportReturning(CREATE_OK);
    const provider = new MomoProvider(transport, cfg, () => NOW);
    const res = await provider.createIntent({ orderId: 'order_1', amountMinor: 50000, currency: 'VND', customer: { email: 'a@b.c' }, returnUrl: 'https://ret', channel: 'WEB' });
    expect(res).toEqual({ paymentId: 'order_1', method: 'MOMO', action: { kind: 'REDIRECT', url: 'https://pay' } });
    const body = post.mock.calls[0][1].body as { signature: string; amount: string };
    expect(body.amount).toBe('50000');
    expect(body.signature).toMatch(/^[0-9a-f]{64}$/);
  });

  it('APP channel → REDIRECT to deeplink (App-to-App)', async () => {
    const { transport } = transportReturning(CREATE_OK);
    const res = await new MomoProvider(transport, cfg, () => NOW).createIntent({ orderId: 'o', amountMinor: 1000, currency: 'VND', customer: { email: 'e' }, returnUrl: 'r', channel: 'APP' });
    expect(res.action).toEqual({ kind: 'REDIRECT', url: 'momo://pay' });
  });

  it('QR channel → QR payload with an expiry', async () => {
    const { transport } = transportReturning(CREATE_OK);
    const res = await new MomoProvider(transport, cfg, () => NOW).createIntent({ orderId: 'o', amountMinor: 1000, currency: 'VND', customer: { email: 'e' }, returnUrl: 'r', channel: 'QR' });
    expect(res.action).toMatchObject({ kind: 'QR', payload: 'https://qr.png' });
    expect((res.action as { expiresAt: string }).expiresAt).toBe(new Date(NOW + 900_000).toISOString());
  });

  it('rejects a non-VND currency', async () => {
    const { transport } = transportReturning(CREATE_OK);
    await expect(new MomoProvider(transport, cfg).createIntent({ orderId: 'o', amountMinor: 1, currency: 'USD', customer: { email: 'e' }, returnUrl: 'r' })).rejects.toThrow(/VND/);
  });

  it('throws when MoMo returns a non-zero resultCode', async () => {
    const { transport } = transportReturning({ status: 200, body: { resultCode: 99, message: 'bad sig' } });
    await expect(new MomoProvider(transport, cfg).createIntent({ orderId: 'o', amountMinor: 1, currency: 'VND', customer: { email: 'e' }, returnUrl: 'r' })).rejects.toThrow(/bad sig/);
  });
});

// ── IPN signature + webhook ─────────────────────────────────────────────────
const ipnFields = (over: Partial<MomoIpnFields> = {}): MomoIpnFields => ({
  partnerCode: 'MOMOABC', orderId: 'order_1', requestId: 'order_1', amount: 50000,
  orderInfo: 'pay', orderType: 'momo_wallet', transId: 222333, resultCode: 0,
  message: 'Success', payType: 'qr', responseTime: 1700000000000, extraData: '', ...over,
});
const signed = (over: Partial<MomoIpnFields> = {}) => {
  const f = ipnFields(over);
  return { ...f, signature: buildIpnSignature(f, ACCESS, SECRET) };
};

describe('verifyIpnSignature', () => {
  it('accepts a correctly signed IPN', () => {
    expect(verifyIpnSignature(signed(), ACCESS, SECRET)).toEqual({ valid: true, reason: 'OK' });
  });
  it('rejects a tampered amount', () => {
    const p = signed();
    expect(verifyIpnSignature({ ...p, amount: 999999 }, ACCESS, SECRET)).toEqual({ valid: false, reason: 'INVALID_SIGNATURE' });
  });
  it('flags a missing signature', () => {
    expect(verifyIpnSignature(ipnFields(), ACCESS, SECRET)).toEqual({ valid: false, reason: 'MISSING_SIGNATURE' });
  });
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

describe('handleMomoWebhook', () => {
  let store: MemStore; let pub: SpyPublisher;
  beforeEach(() => { store = new MemStore(); pub = new SpyPublisher(); });
  const req = (over: Partial<MomoIpnFields> = {}) => ({ payload: signed(over), accessKey: ACCESS, secretKey: SECRET });

  it('verifies and emits ORDER.PAID once for a successful IPN', async () => {
    const out = await handleMomoWebhook(req(), store, pub);
    expect(out).toEqual({ status: 'PROCESSED', orderId: 'order_1' });
    expect(pub.events).toHaveLength(1);
    expect(pub.events[0]).toMatchObject({ method: 'MOMO', orderId: 'order_1' });
  });

  it('is idempotent on a replayed IPN (same transId)', async () => {
    await handleMomoWebhook(req(), store, pub);
    expect(await handleMomoWebhook(req(), store, pub)).toEqual({ status: 'DUPLICATE' });
    expect(pub.events).toHaveLength(1);
  });

  it('does not emit ORDER.PAID for a failed payment (resultCode != 0)', async () => {
    const out = await handleMomoWebhook(req({ resultCode: 1006 }), store, pub);
    expect(out.status).toBe('PROCESSED');
    expect(pub.events).toHaveLength(0);
  });

  it('rejects a forged signature without emitting', async () => {
    const out = await handleMomoWebhook({ payload: { ...ipnFields(), signature: 'deadbeef' }, accessKey: ACCESS, secretKey: SECRET }, store, pub);
    expect(out.status).toBe('REJECTED');
    expect(pub.events).toHaveLength(0);
  });
});

// ── Route ────────────────────────────────────────────────────────────────────
describe('MoMo Fastify routes', () => {
  it('POST /intents returns the action; /ipn returns 204 and emits once', async () => {
    const events: OrderPaidEvent[] = [];
    const keys = new Set<string>();
    const app = Fastify();
    const { transport } = transportReturning(CREATE_OK);
    registerMomoRoutes(app, {
      provider: new MomoProvider(transport, cfg, () => NOW),
      accessKey: ACCESS, secretKey: SECRET,
      store: { async seen(p, e) { return keys.has(`${p}:${e}`); }, async mark(p, e) { keys.add(`${p}:${e}`); } },
      publisher: { async publish(e) { events.push(e); } },
    });

    const intent = await app.inject({ method: 'POST', url: '/payments/momo/intents', payload: { orderId: 'o', amountMinor: 1000, currency: 'VND', customer: { email: 'e' }, returnUrl: 'r', channel: 'WEB' } });
    expect(intent.statusCode).toBe(201);

    const ipn = await app.inject({ method: 'POST', url: '/payments/momo/ipn', payload: signed() });
    expect(ipn.statusCode).toBe(204);
    expect(events).toHaveLength(1);

    const forged = await app.inject({ method: 'POST', url: '/payments/momo/ipn', payload: { ...ipnFields(), signature: 'beef' } });
    expect(forged.statusCode).toBe(400);
    await app.close();
  });
});
