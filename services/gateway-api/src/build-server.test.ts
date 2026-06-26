import { describe, it, expect, afterEach } from 'vitest';
import { buildServer } from './build-server';
import { StripeProvider, type StripePaymentIntentsPort } from '../../payments/src/providers/stripe/provider';
import { MomoProvider, type HttpTransport as MomoTransport } from '../../payments/src/providers/momo/provider';
import { PayPalProvider } from '../../payments/src/providers/paypal/provider';
import { VietQrProvider } from '../../payments/src/providers/vietqr/provider';

const stripeIntents: StripePaymentIntentsPort = { async create(p) { return { id: `pi_${p.metadata.orderId}`, client_secret: 'cs' }; } };
const momoTransport: MomoTransport = { async post() { return { status: 200, body: { resultCode: 0, payUrl: 'https://pay', deeplink: 'momo://', qrCodeUrl: 'https://qr' } }; } };
const paypalClient = { async createOrder() { return { id: 'O', approveUrl: 'https://paypal/approve' }; } };

function app() {
  return buildServer({
    stripe: { provider: new StripeProvider(stripeIntents), signingSecret: 'whsec', store: memStore(), publisher: noopPub() },
    momo: { provider: new MomoProvider(momoTransport, { partnerCode: 'P', accessKey: 'a', secretKey: 's', ipnUrl: 'i' }), accessKey: 'a', secretKey: 's', store: memStore(), publisher: noopPub() },
    paypal: { provider: new PayPalProvider(paypalClient), verifier: { async verify() { return true; } }, store: memStore(), publisher: noopPub() },
    vietqr: { provider: new VietQrProvider({ bankBin: '970415', accountNumber: '0011' }), verifier: { async getExpectedAmountMinor() { return 1000; } }, webhookSecret: 'k', store: memStore(), publisher: noopPub() },
  });
}
const memStore = () => { const s = new Set<string>(); return { async seen(p: string, e: string) { return s.has(`${p}:${e}`); }, async mark(p: string, e: string) { s.add(`${p}:${e}`); } }; };
const noopPub = () => ({ async publish() {} });

let server: ReturnType<typeof app>;
afterEach(async () => { await server?.close(); });

describe('buildServer — all four gateways coexist on one app', () => {
  it('health check responds', async () => {
    server = app();
    expect((await server.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
  });

  it('Stripe intent → CLIENT_SECRET', async () => {
    server = app();
    const res = await server.inject({ method: 'POST', url: '/payments/stripe/intents', payload: { orderId: 'o', amountMinor: 100, currency: 'USD', customer: { email: 'e' }, returnUrl: 'r' } });
    expect(res.statusCode).toBe(201);
    expect(res.json().action.kind).toBe('CLIENT_SECRET');
  });

  it('MoMo intent (QR channel) → QR', async () => {
    server = app();
    const res = await server.inject({ method: 'POST', url: '/payments/momo/intents', payload: { orderId: 'o', amountMinor: 1000, currency: 'VND', customer: { email: 'e' }, returnUrl: 'r', channel: 'QR' } });
    expect(res.statusCode).toBe(201);
    expect(res.json().action.kind).toBe('QR');
  });

  it('PayPal order → APPROVE', async () => {
    server = app();
    const res = await server.inject({ method: 'POST', url: '/payments/paypal/orders', payload: { orderId: 'o', amountMinor: 100, currency: 'USD', customer: { email: 'e' }, returnUrl: 'r' } });
    expect(res.statusCode).toBe(201);
    expect(res.json().action.kind).toBe('APPROVE');
  });

  it('VietQR intent → QR (each gateway keeps its own JSON body parser)', async () => {
    server = app();
    const res = await server.inject({ method: 'POST', url: '/payments/vietqr/intents', payload: { orderId: 'o', amountMinor: 1000, currency: 'VND', customer: { email: 'e' }, returnUrl: 'r' } });
    expect(res.statusCode).toBe(201);
    expect(res.json().action.kind).toBe('QR');
  });
});
