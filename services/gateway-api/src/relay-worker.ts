// Outbox relay worker. Polls the transactional outbox, relays ORDER.PAID to the
// fulfillment bus (mark paid → fulfill → update order status), and FULFILL.*
// to notify. At-least-once: a row is marked published only after its handler
// succeeds, and the fulfillment consumer is idempotent, so retries are safe.
//
// In a multi-broker deployment the BusSender would publish to Kafka/SQS and a
// separate subscriber would fulfill; here the bus drives fulfillment in-process,
// with the outbox as the durability boundary.
//
// Run:  node --import tsx services/gateway-api/src/relay-worker.ts
import { PrismaClient } from '@prisma/client';

import { createPrismaOutboxRelay } from '../../payments/src/persistence/prisma-outbox-relay';
import { consumeOrderPaid, type FulfillmentDeps } from '../../fulfillment/src/consumers/order-paid';
import { createFulfillmentBus, drainOutbox, createPrismaOrderStatus } from '../../fulfillment/src/consumers/fulfillment-bus';
import { createPrismaOrderRepo } from '../../fulfillment/src/persistence/prisma-order-repo';
import { createPrismaFulfillmentRepo } from '../../fulfillment/src/persistence/prisma-fulfillment-repo';
import { AssetService } from '../../assets/src/vault/asset-service';
import { createPrismaVault } from '../../assets/src/vault/prisma-vault';
import { createHmacUrlSigner } from '../../assets/src/signing/url-signer';
import { GhnProvider } from '../../fulfillment/src/streams/physical/ghn';
import { createLogisticsRouter } from '../../fulfillment/src/streams/physical/router';
import { fetchTransport as logisticsFetch, type AddressResolver, LogisticsError } from '../../fulfillment/src/streams/physical/transport';
import type { LogisticsPort } from '../../fulfillment/src/consumers/order-paid';

function required(key: string): string {
  const v = process.env[key];
  if (!v) throw new Error(`Missing required environment variable: ${key}`);
  return v;
}

// Placeholder address resolver — a real deploy resolves province/district/ward
// codes from each carrier's master-data API (cached). See transport.ts.
const addressResolver: AddressResolver = {
  async resolve(a) {
    return {
      provinceName: a.city, districtName: a.city, wardName: '',
      ghnDistrictId: Number(process.env.GHN_FROM_DISTRICT ?? 0),
      ghnWardCode: process.env.GHN_DEFAULT_WARD ?? '',
    };
  },
};

function buildLogistics(): LogisticsPort {
  if (process.env.GHN_TOKEN) {
    return createLogisticsRouter([
      new GhnProvider(logisticsFetch(), addressResolver, {
        token: required('GHN_TOKEN'), shopId: Number(required('GHN_SHOP_ID')), fromDistrictId: Number(required('GHN_FROM_DISTRICT')),
      }),
    ]);
  }
  // Unconfigured carriers → physical lines fail (and retry); digital still flows.
  return { async createShipment() { throw new LogisticsError('NONE', 'LOGISTICS_NOT_CONFIGURED'); } };
}

async function main() {
  required('DATABASE_URL');
  const pollMs = Number(process.env.RELAY_POLL_MS ?? 2000);
  const batchSize = Number(process.env.RELAY_BATCH_SIZE ?? 100);

  const prisma = new PrismaClient();
  await prisma.$connect();

  const signer = createHmacUrlSigner({ baseUrl: process.env.SIGNED_URL_BASE_URL ?? 'https://cdn.local', secret: process.env.SIGNED_URL_SECRET ?? 'dev' });
  const deps: FulfillmentDeps = {
    orders: createPrismaOrderRepo(prisma),
    records: createPrismaFulfillmentRepo(prisma),
    assets: new AssetService(createPrismaVault(prisma), signer, () => Date.now()),
    logistics: buildLogistics(),
    bus: { async publish(eventType, payload) { console.log('[relay] FULFILL event →', eventType, payload); } },
  };

  const bus = createFulfillmentBus({
    orders: createPrismaOrderStatus(prisma),
    fulfill: (msg) => consumeOrderPaid(msg, deps),
    notify: async (eventType) => console.log('[relay] notify →', eventType),
  });
  const relayPort = createPrismaOutboxRelay(prisma);

  let running = true;
  let draining = false;
  console.log(`[relay] worker started (poll ${pollMs}ms, batch ${batchSize})`);

  const tick = async () => {
    if (!running || draining) return;
    draining = true;
    try {
      const n = await drainOutbox(relayPort, bus, batchSize);
      if (n > 0) console.log(`[relay] relayed ${n} event(s)`);
    } catch (err) {
      console.error('[relay] drain error (will retry next tick):', err);
    } finally {
      draining = false;
    }
  };
  const timer = setInterval(() => void tick(), pollMs);
  void tick(); // drain immediately on boot

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    running = false;
    clearInterval(timer);
    console.log(`[relay] ${signal} received — finishing in-flight drain`);
    // Let an in-flight drain settle before disconnecting.
    for (let i = 0; i < 50 && draining; i++) await new Promise((r) => setTimeout(r, 100));
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[relay] failed to start:', err);
  process.exit(1);
});
