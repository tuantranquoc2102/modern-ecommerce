// Local dev gateway server — boots WITHOUT real provider credentials by wiring
// fake transports that return realistic success payloads, plus an in-memory
// idempotency store + console publisher. The Vite dev proxy forwards the
// storefront's /payments, /assets, /admin calls here.
//
// Run:  npx vite-node services/gateway-api/src/dev-server.ts
import { buildServer } from './build-server';
import { StripeProvider } from '../../payments/src/providers/stripe/provider';
import { MomoProvider } from '../../payments/src/providers/momo/provider';
import { PayPalProvider } from '../../payments/src/providers/paypal/provider';
import { VietQrProvider } from '../../payments/src/providers/vietqr/provider';
import type { IdempotencyStore, EventPublisher } from '../../payments/src/webhooks/handler';

const PORT = Number(process.env.GATEWAY_PORT ?? 3000);

// ── Dev doubles (no external network / credentials) ──────────────────────────
const seen = new Set<string>();
const store: IdempotencyStore = {
  async seen(p, e) { return seen.has(`${p}:${e}`); },
  async mark(p, e) { seen.add(`${p}:${e}`); },
};
const publisher: EventPublisher = {
  async publish(event) { console.log('[dev] ORDER.PAID →', event.orderId, `(${event.method})`); },
};

const stripe = new StripeProvider({ async create(p) { return { id: `pi_${p.metadata.orderId}`, client_secret: `cs_dev_${p.metadata.orderId}` }; } });
const momo = new MomoProvider(
  { async post() { return { status: 200, body: { resultCode: 0, payUrl: 'https://dev/momo/pay', deeplink: 'momo://dev/pay', qrCodeUrl: '00020101...DEVMOMOQR' } }; } },
  { partnerCode: 'DEV', accessKey: 'dev', secretKey: 'dev', ipnUrl: `http://localhost:${PORT}/payments/momo/ipn` },
);
const paypal = new PayPalProvider({ async createOrder(i) { return { id: `PP-${i.orderId}`, approveUrl: `https://dev/paypal/approve/${i.orderId}` }; } });
const vietqr = new VietQrProvider({ bankBin: '970415', accountNumber: '0011002345', merchantName: 'DEV SHOP', merchantCity: 'HCM' });

const app = buildServer({
  stripe: { provider: stripe, signingSecret: 'whsec_dev', store, publisher },
  momo: { provider: momo, accessKey: 'dev', secretKey: 'dev', store, publisher },
  paypal: { provider: paypal, verifier: { async verify() { return true; } }, store, publisher },
  vietqr: { provider: vietqr, verifier: { async getExpectedAmountMinor() { return 0; } }, webhookSecret: 'dev', store, publisher },
});

app.listen({ port: PORT, host: '0.0.0.0' }).then(() => {
  console.log(`[dev] gateway-api listening on http://localhost:${PORT}`);
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
