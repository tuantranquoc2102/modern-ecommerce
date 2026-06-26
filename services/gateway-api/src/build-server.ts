// Assembles all gateway + asset routes into one Fastify app. Each gateway is
// registered as an ENCAPSULATED plugin so per-gateway content-type parsers
// (Stripe/PayPal/VietQR all install a raw-body 'application/json' parser) don't
// collide — Fastify scopes parsers to the plugin instance.
import Fastify, { type FastifyInstance } from 'fastify';
import { registerStripeRoutes, type StripeRouteDeps } from '../../payments/src/providers/stripe/route';
import { registerMomoRoutes, type MomoRouteDeps } from '../../payments/src/providers/momo/route';
import { registerPayPalRoutes, type PayPalRouteDeps } from '../../payments/src/providers/paypal/route';
import { registerVietQrRoutes, type VietQrRouteDeps } from '../../payments/src/providers/vietqr/route';
import { registerRevealRoutes, type RevealRouteDeps } from '../../assets/src/http/reveal-route';
import { registerSeedRoutes, type SeedRouteDeps } from '../../catalog/src/http/seed-route';

export interface GatewayApiDeps {
  stripe?: StripeRouteDeps;
  momo?: MomoRouteDeps;
  paypal?: PayPalRouteDeps;
  vietqr?: VietQrRouteDeps;
  reveal?: RevealRouteDeps;
  seed?: SeedRouteDeps;
}

export function buildServer(deps: GatewayApiDeps): FastifyInstance {
  const app = Fastify({ logger: false });

  app.get('/health', async () => ({ ok: true }));

  if (deps.stripe) app.register(async (i) => { await registerStripeRoutes(i, deps.stripe!); });
  if (deps.momo) app.register(async (i) => { await registerMomoRoutes(i, deps.momo!); });
  if (deps.paypal) app.register(async (i) => { await registerPayPalRoutes(i, deps.paypal!); });
  if (deps.vietqr) app.register(async (i) => { await registerVietQrRoutes(i, deps.vietqr!); });
  if (deps.reveal) app.register(async (i) => { await registerRevealRoutes(i, deps.reveal!); });
  if (deps.seed) app.register(async (i) => { await registerSeedRoutes(i, deps.seed!); });

  return app;
}
