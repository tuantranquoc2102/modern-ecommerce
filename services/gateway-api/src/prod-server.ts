// Production gateway server. Wires REAL providers (live SDKs / HTTP), the
// Prisma-backed idempotency store + outbox (via the routes' `prisma` path), and
// graceful shutdown. Boots only when the environment is fully configured.
//
// Run:  node --import tsx services/gateway-api/src/prod-server.ts   (or compiled JS)
import { PrismaClient } from '@prisma/client';
import { buildServer } from './build-server';
import { loadConfig } from './config';
import { fetchTransport } from './http';

import { createStripeProvider } from '../../payments/src/providers/stripe/client';
import { MomoProvider } from '../../payments/src/providers/momo/provider';
import { PayPalProvider } from '../../payments/src/providers/paypal/provider';
import { createPayPalClient, createPayPalTokenProvider } from '../../payments/src/providers/paypal/client';
import { createPayPalWebhookVerifier } from '../../payments/src/providers/paypal/webhook';
import { VietQrProvider } from '../../payments/src/providers/vietqr/provider';
import { createPrismaAmountVerifier } from '../../payments/src/providers/vietqr/prisma-amount-verifier';
import type { PrismaClientLike } from '../../payments/src/persistence/prisma-webhook';

import { RevealService } from '../../assets/src/vault/reveal';
import { createPrismaRevealRepo } from '../../assets/src/vault/prisma-reveal';
import { VaultSeeder } from '../../catalog/src/vault/seeder';
import { createPrismaSeeder } from '../../catalog/src/vault/prisma-seeder';

async function main() {
  const cfg = loadConfig();
  const prisma = new PrismaClient();
  await prisma.$connect();
  const db = prisma as unknown as PrismaClientLike;
  const encKey = Buffer.from(cfg.license.encKeyHex, 'hex');
  const http = fetchTransport();

  // PayPal: one shared token provider for both order creation and webhook verify.
  const paypalToken = createPayPalTokenProvider(http, cfg.paypal);
  const paypalClient = createPayPalClient(http, cfg.paypal, () => Date.now(), paypalToken);

  const app = buildServer({
    stripe: {
      provider: createStripeProvider({ secretKey: cfg.stripe.secretKey }),
      signingSecret: cfg.stripe.webhookSecret,
      prisma: db, // → persistWebhook (txn: WebhookEvent + Outbox)
    },
    momo: {
      provider: new MomoProvider(http, { partnerCode: cfg.momo.partnerCode, accessKey: cfg.momo.accessKey, secretKey: cfg.momo.secretKey, ipnUrl: cfg.momo.ipnUrl }),
      accessKey: cfg.momo.accessKey,
      secretKey: cfg.momo.secretKey,
      prisma: db,
    },
    paypal: {
      provider: new PayPalProvider(paypalClient),
      verifier: createPayPalWebhookVerifier(http, { accessTokenProvider: paypalToken, webhookId: cfg.paypal.webhookId, baseUrl: cfg.paypal.baseUrl }),
      prisma: db,
    },
    vietqr: {
      provider: new VietQrProvider({ bankBin: cfg.vietqr.bankBin, accountNumber: cfg.vietqr.accountNumber, merchantName: cfg.vietqr.merchantName }),
      verifier: createPrismaAmountVerifier(prisma),
      webhookSecret: cfg.vietqr.webhookSecret,
      prisma: db,
    },
    reveal: {
      service: new RevealService(createPrismaRevealRepo(prisma), encKey),
      // The BFF/auth layer injects the authenticated customer id upstream.
      authenticate: (req) => (req.headers['x-customer-id'] as string) || null,
    },
    seed: {
      seeder: new VaultSeeder(createPrismaSeeder(prisma), { encryptionKey: encKey, hmacKey: cfg.license.hmacKey }),
      authorizeAdmin: (req) => req.headers['x-admin-token'] === cfg.admin.token,
    },
  });

  await app.listen({ port: cfg.port, host: '0.0.0.0' });
  console.log(`gateway-api listening on :${cfg.port}`);

  // Graceful shutdown: stop accepting, drain in-flight, close the DB pool.
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received — shutting down`);
    try {
      await app.close();
      await prisma.$disconnect();
      process.exit(0);
    } catch (err) {
      console.error('error during shutdown', err);
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('failed to start gateway-api:', err);
  process.exit(1);
});
