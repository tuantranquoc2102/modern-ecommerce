// LIVE: the relay worker's drain→fulfill path against real Postgres. Seeds an
// order + an unpublished ORDER.PAID outbox row, drains once, and asserts the
// order is fulfilled, the vault code consumed, and the outbox row published.
import { randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

import { createPrismaOutboxRelay } from '../../payments/src/persistence/prisma-outbox-relay';
import { consumeOrderPaid, type FulfillmentDeps } from '../../fulfillment/src/consumers/order-paid';
import { createFulfillmentBus, drainOutbox, createPrismaOrderStatus } from '../../fulfillment/src/consumers/fulfillment-bus';
import { createPrismaOrderRepo } from '../../fulfillment/src/persistence/prisma-order-repo';
import { createPrismaFulfillmentRepo } from '../../fulfillment/src/persistence/prisma-fulfillment-repo';
import { AssetService } from '../../assets/src/vault/asset-service';
import { createPrismaVault } from '../../assets/src/vault/prisma-vault';
import { createHmacUrlSigner } from '../../assets/src/signing/url-signer';
import { VaultSeeder } from '../../catalog/src/vault/seeder';
import { createPrismaSeeder } from '../../catalog/src/vault/prisma-seeder';

const prisma = new PrismaClient();
const ENC = randomBytes(32);
const TAG = randomBytes(4).toString('hex');
const signer = createHmacUrlSigner({ baseUrl: 'https://cdn', secret: 's' });

beforeAll(async () => {
  await prisma.$connect();
  await prisma.outboxEvent.updateMany({ where: { publishedAt: null }, data: { publishedAt: new Date() } });
});
afterAll(async () => { await prisma.$disconnect(); });

describe('LIVE: relay worker drains ORDER.PAID and fulfills', () => {
  it('drains a digital order end-to-end and marks it FULFILLED', async () => {
    const product = await prisma.product.create({ data: { slug: `rw-${TAG}`, title: 'E', kind: 'DIGITAL' } });
    const digi = await prisma.variant.create({ data: { productId: product.id, sku: `rw-${TAG}`, name: 'E', type: 'DIGITAL', priceMinor: 1000, currency: 'USD', digitalDelivery: 'LICENSE_CODE' } });
    const customer = await prisma.customer.create({ data: { email: `rw-${TAG}@x.com` } });
    const order = await prisma.order.create({ data: { customerId: customer.id, status: 'PENDING_PAYMENT', shape: 'DIGITAL', currency: 'USD', subtotalMinor: 1000, totalMinor: 1000, contactEmail: customer.email } });
    await prisma.orderLine.create({ data: { orderId: order.id, variantId: digi.id, sku: digi.sku, productType: 'DIGITAL', quantity: 1, unitPriceMinor: 1000 } });
    await new VaultSeeder(createPrismaSeeder(prisma), { encryptionKey: ENC, hmacKey: 'h' }).seed(digi.id, [`RW-${TAG}`]);

    // The webhook would have written this; we insert it directly.
    await prisma.outboxEvent.create({
      data: { aggregateType: 'Order', aggregateId: order.id, eventType: 'ORDER.PAID', payload: { type: 'ORDER.PAID', eventId: `ev-${TAG}`, orderId: order.id, paymentId: 'pi', method: 'STRIPE' } },
    });

    const deps: FulfillmentDeps = {
      orders: createPrismaOrderRepo(prisma),
      records: createPrismaFulfillmentRepo(prisma),
      assets: new AssetService(createPrismaVault(prisma), signer, () => Date.now()),
      logistics: { createShipment: vi.fn() },
      bus: { publish: vi.fn() },
    };
    const bus = createFulfillmentBus({ orders: createPrismaOrderStatus(prisma), fulfill: (m) => consumeOrderPaid(m, deps) });

    const relayed = await drainOutbox(createPrismaOutboxRelay(prisma), bus);
    expect(relayed).toBe(1);

    // Order fulfilled, code consumed, outbox row published.
    expect((await prisma.order.findUnique({ where: { id: order.id } }))?.status).toBe('FULFILLED');
    expect(await prisma.fulfillmentRecord.count({ where: { orderId: order.id, status: 'DIGITAL_READY' } })).toBe(1);
    expect(await prisma.licenseCode.count({ where: { variantId: digi.id, status: 'ASSIGNED' } })).toBe(1);
    const outbox = await prisma.outboxEvent.findFirst({ where: { aggregateId: order.id } });
    expect(outbox?.publishedAt).not.toBeNull();

    // Second drain finds nothing (published) — no duplicate fulfillment.
    expect(await drainOutbox(createPrismaOutboxRelay(prisma), bus)).toBe(0);
    expect(await prisma.fulfillmentRecord.count({ where: { orderId: order.id } })).toBe(1);
  });
});
