// Live-Postgres validation of the concurrency-critical adapters. Exercises the
// REAL generated Prisma client + our adapters against the migrated schema.
import { randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

import { persistWebhook, type PrismaClientLike } from './prisma-webhook';
import type { NormalizedEvent } from '../webhooks/handler';
import { createPrismaVault } from '../../../assets/src/vault/prisma-vault';
import { AssetService } from '../../../assets/src/vault/asset-service';
import { createHmacUrlSigner } from '../../../assets/src/signing/url-signer';
import { VaultSeeder } from '../../../catalog/src/vault/seeder';
import { createPrismaSeeder } from '../../../catalog/src/vault/prisma-seeder';
import { createPrismaRevealRepo } from '../../../assets/src/vault/prisma-reveal';
import { RevealService } from '../../../assets/src/vault/reveal';
import { handleMomoWebhookPersisted } from '../providers/momo/webhook';
import { buildIpnSignature, type MomoIpnFields } from '../providers/momo/signature';
import { consumeOrderPaid, type FulfillmentDeps } from '../../../fulfillment/src/consumers/order-paid';
import { createPrismaOrderRepo } from '../../../fulfillment/src/persistence/prisma-order-repo';
import { createPrismaFulfillmentRepo } from '../../../fulfillment/src/persistence/prisma-fulfillment-repo';
import { vi } from 'vitest';

const prisma = new PrismaClient();
const ENC_KEY = randomBytes(32);
const HMAC = 'codehash_key';
const signer = createHmacUrlSigner({ baseUrl: 'https://cdn', secret: 's' });

// Unique suffix so reruns don't collide.
const TAG = randomBytes(4).toString('hex');

async function seedVariant(sku: string, customerEmail: string) {
  const product = await prisma.product.create({ data: { slug: `p-${sku}`, title: 'T', kind: 'DIGITAL' } });
  const variant = await prisma.variant.create({
    data: { productId: product.id, sku, name: 'V', type: 'DIGITAL', priceMinor: 1000, currency: 'USD', digitalDelivery: 'LICENSE_CODE' },
  });
  const customer = await prisma.customer.create({ data: { email: customerEmail } });
  const order = await prisma.order.create({
    data: { customerId: customer.id, shape: 'DIGITAL', currency: 'USD', subtotalMinor: 1000, totalMinor: 1000, contactEmail: customerEmail },
  });
  return { variant, customer, order };
}

beforeAll(async () => { await prisma.$connect(); });
afterAll(async () => { await prisma.$disconnect(); });

describe('LIVE: vault seeding + atomic checkout (SKIP LOCKED)', () => {
  it('seeds codes (encrypted) and dedupes a re-seed via the unique index', async () => {
    const { variant } = await seedVariant(`lic-${TAG}-A`, `a-${TAG}@x.com`);
    const seeder = new VaultSeeder(createPrismaSeeder(prisma), { encryptionKey: ENC_KEY, hmacKey: HMAC });

    const first = await seeder.seed(variant.id, ['K-1', 'K-2', 'K-3']);
    expect(first.inserted).toBe(3);

    const again = await seeder.seed(variant.id, ['K-1', 'K-2', 'K-4']); // 2 dup, 1 new
    expect(again.inserted).toBe(1);
    expect(again.alreadyPresent).toBe(2);

    const count = await prisma.licenseCode.count({ where: { variantId: variant.id } });
    expect(count).toBe(4);
  });

  it('never double-issues a code under REAL concurrent SKIP LOCKED claims', async () => {
    const { variant, order } = await seedVariant(`lic-${TAG}-B`, `b-${TAG}@x.com`);
    const seeder = new VaultSeeder(createPrismaSeeder(prisma), { encryptionKey: ENC_KEY, hmacKey: HMAC });
    await seeder.seed(variant.id, ['C1', 'C2', 'C3']); // pool of 3

    // 6 distinct order lines, all claiming concurrently from a pool of 3.
    const lines = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        prisma.orderLine.create({ data: { orderId: order.id, variantId: variant.id, sku: variant.sku, productType: 'DIGITAL', quantity: 1, unitPriceMinor: 1000 } }),
      ),
    );
    const vault = createPrismaVault(prisma);
    const claims = await Promise.all(lines.map((l) => vault.claimLicenseCode(variant.id, l.id)));

    const claimedIds = claims.filter((c): c is { licenseCodeId: string } => c !== null).map((c) => c.licenseCodeId);
    expect(claimedIds).toHaveLength(3); // exactly the pool size
    expect(new Set(claimedIds).size).toBe(3); // all DISTINCT — no double-issue
    expect(claims.filter((c) => c === null)).toHaveLength(3); // rest see exhaustion

    const assigned = await prisma.licenseCode.count({ where: { variantId: variant.id, status: 'ASSIGNED' } });
    expect(assigned).toBe(3);
  });
});

describe('LIVE: allocate grant + reveal round-trip', () => {
  it('allocates a LICENSE_CODE grant and reveals the decrypted code for the owner', async () => {
    const { variant, customer, order } = await seedVariant(`lic-${TAG}-C`, `c-${TAG}@x.com`);
    const seeder = new VaultSeeder(createPrismaSeeder(prisma), { encryptionKey: ENC_KEY, hmacKey: HMAC });
    await seeder.seed(variant.id, ['SECRET-CODE-XYZ']);
    const line = await prisma.orderLine.create({ data: { orderId: order.id, variantId: variant.id, sku: variant.sku, productType: 'DIGITAL', quantity: 1, unitPriceMinor: 1000 } });

    const assets = new AssetService(createPrismaVault(prisma), signer, () => Date.now());
    const grant = await assets.allocateDigitalGrant({ orderId: order.id, orderLineId: line.id, sku: variant.sku });
    expect(grant.kind).toBe('LICENSE_CODE');

    const reveal = new RevealService(createPrismaRevealRepo(prisma), ENC_KEY);
    const owned = await reveal.reveal(grant.grantId, customer.id);
    expect(owned).toEqual({ ok: true, code: 'SECRET-CODE-XYZ' });

    const stranger = await reveal.reveal(grant.grantId, 'someone-else');
    expect(stranger).toEqual({ ok: false, reason: 'NOT_FOUND' }); // no enumeration
  });
});

describe('LIVE: webhook idempotency (transaction + unique backstop)', () => {
  it('persists ORDER.PAID once and dedupes a replay across a real transaction', async () => {
    const { order } = await seedVariant(`lic-${TAG}-D`, `d-${TAG}@x.com`);
    const ev: NormalizedEvent = { providerEventId: `evt-${TAG}`, orderId: order.id, paymentId: `pi-${TAG}`, isPaymentSuccess: true };
    const input = { provider: 'STRIPE', ev, eventType: 'payment_intent.succeeded', payload: { raw: true }, signatureValid: true, occurredAtIso: new Date().toISOString() };

    const first = await persistWebhook(prisma as unknown as PrismaClientLike, input);
    expect(first).toEqual({ status: 'PROCESSED', orderId: order.id });

    const replay = await persistWebhook(prisma as unknown as PrismaClientLike, input);
    expect(replay).toEqual({ status: 'DUPLICATE' });

    const webhooks = await prisma.webhookEvent.count({ where: { provider: 'STRIPE', providerEventId: `evt-${TAG}` } });
    const outbox = await prisma.outboxEvent.count({ where: { aggregateId: order.id, eventType: 'ORDER.PAID' } });
    expect(webhooks).toBe(1); // audit row once
    expect(outbox).toBe(1); // ORDER.PAID emitted exactly once
  });
});

describe('LIVE: consumeOrderPaid through the Prisma order/fulfillment adapters', () => {
  it('fulfills a paid mixed order read from the DB and is idempotent on redelivery', async () => {
    const product = await prisma.product.create({ data: { slug: `pm-${TAG}`, title: 'Mix', kind: 'HYBRID' } });
    const phys = await prisma.variant.create({ data: { productId: product.id, sku: `phys-${TAG}`, name: 'Book', type: 'PHYSICAL', priceMinor: 5000, currency: 'USD', stockOnHand: 10 } });
    const digi = await prisma.variant.create({ data: { productId: product.id, sku: `digi-${TAG}`, name: 'Ebook', type: 'DIGITAL', priceMinor: 2000, currency: 'USD', digitalDelivery: 'LICENSE_CODE' } });
    const customer = await prisma.customer.create({ data: { email: `mix-${TAG}@x.com` } });
    const order = await prisma.order.create({
      data: {
        customerId: customer.id, status: 'PAID', shape: 'MIXED', currency: 'USD',
        subtotalMinor: 7000, totalMinor: 7000, contactEmail: customer.email,
        shipAddress: { name: 'Tran', line1: '1 Le Loi', city: 'HCMC', postalCode: '70000', phone: '0900' },
      },
    });
    const pLine = await prisma.orderLine.create({ data: { orderId: order.id, variantId: phys.id, sku: phys.sku, productType: 'PHYSICAL', quantity: 1, unitPriceMinor: 5000 } });
    const dLine = await prisma.orderLine.create({ data: { orderId: order.id, variantId: digi.id, sku: digi.sku, productType: 'DIGITAL', quantity: 1, unitPriceMinor: 2000 } });

    const seeder = new VaultSeeder(createPrismaSeeder(prisma), { encryptionKey: ENC_KEY, hmacKey: HMAC });
    await seeder.seed(digi.id, ['MIX-CODE-1']);

    const deps: FulfillmentDeps = {
      orders: createPrismaOrderRepo(prisma),
      records: createPrismaFulfillmentRepo(prisma),
      assets: new AssetService(createPrismaVault(prisma), signer, () => Date.now()),
      logistics: { createShipment: vi.fn().mockResolvedValue({ carrier: 'GHN', trackingNumber: `T-${TAG}`, labelUrl: 'L' }) },
      bus: { publish: vi.fn() },
    };

    const res = await consumeOrderPaid({ eventId: `ev-${TAG}`, orderId: order.id }, deps);
    expect(res.outcomes.find((o) => o.orderLineId === pLine.id)?.status).toBe('AWAITING_PICKUP');
    expect(res.outcomes.find((o) => o.orderLineId === dLine.id)?.status).toBe('DIGITAL_READY');

    const recCount = await prisma.fulfillmentRecord.count({ where: { orderId: order.id } });
    expect(recCount).toBe(2);

    // Redelivery: both lines already fulfilled → SKIPPED, no new records/shipment.
    const again = await consumeOrderPaid({ eventId: `ev-${TAG}`, orderId: order.id }, deps);
    expect(again.outcomes.every((o) => o.status === 'SKIPPED')).toBe(true);
    expect(await prisma.fulfillmentRecord.count({ where: { orderId: order.id } })).toBe(2);
    expect(deps.logistics.createShipment).toHaveBeenCalledTimes(1);
  });
});

describe('LIVE: MoMo IPN persists through the MOMO enum + outbox', () => {
  it('verifies the IPN and emits ORDER.PAID once (idempotent on replay)', async () => {
    const { order } = await seedVariant(`lic-${TAG}-M`, `m-${TAG}@x.com`);
    const ACCESS = 'acc';
    const SECRET = 'sec';
    const fields: MomoIpnFields = {
      partnerCode: 'P', orderId: order.id, requestId: order.id, amount: 1000,
      orderInfo: 'pay', orderType: 'momo_wallet', transId: `momo-${TAG}`, resultCode: 0,
      message: 'Success', payType: 'qr', responseTime: 1700000000000, extraData: '',
    };
    const payload = { ...fields, signature: buildIpnSignature(fields, ACCESS, SECRET) };
    const req = { payload, accessKey: ACCESS, secretKey: SECRET };

    const first = await handleMomoWebhookPersisted(req, prisma as unknown as PrismaClientLike);
    expect(first).toEqual({ status: 'PROCESSED', orderId: order.id });
    const replay = await handleMomoWebhookPersisted(req, prisma as unknown as PrismaClientLike);
    expect(replay).toEqual({ status: 'DUPLICATE' });

    const webhooks = await prisma.webhookEvent.count({ where: { provider: 'MOMO', providerEventId: `momo-${TAG}` } });
    const outbox = await prisma.outboxEvent.count({ where: { aggregateId: order.id, eventType: 'ORDER.PAID' } });
    expect(webhooks).toBe(1);
    expect(outbox).toBe(1);
  });
});
