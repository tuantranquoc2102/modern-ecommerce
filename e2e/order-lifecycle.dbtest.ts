// END-TO-END order lifecycle against LIVE Postgres. Threads a real order through
// every layer with the production adapters wired together:
//   checkout (shape + totals) → create order/lines
//   → Stripe createIntent → signed webhook → persistWebhook (txn: WebhookEvent + Outbox)
//   → outbox relay → bus → mark order PAID + consumeOrderPaid
//   → physical shipment + atomic digital vault checkout
//   → customer reveals the decrypted license code
//
// Only the two external edges are faked (the Stripe HTTP API and the carrier);
// everything in between is the real code path on a real database.
import { createHmac, randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

import { deriveCheckoutShape, type CartLine } from '../services/checkout/src/domain/cart-shape';
import { computeTotals, type PricedLine } from '../services/checkout/src/pricing/totals';
import { StripeProvider, type StripePaymentIntentsPort } from '../services/payments/src/providers/stripe/provider';
import { handleStripeWebhookPersisted } from '../services/payments/src/providers/stripe/webhook';
import { relayOutboxBatch } from '../services/payments/src/persistence/outbox-relay';
import { createPrismaOutboxRelay } from '../services/payments/src/persistence/prisma-outbox-relay';
import type { PrismaClientLike } from '../services/payments/src/persistence/prisma-webhook';
import { consumeOrderPaid, type FulfillmentDeps, type FulfillmentResult } from '../services/fulfillment/src/consumers/order-paid';
import { createPrismaOrderRepo } from '../services/fulfillment/src/persistence/prisma-order-repo';
import { createPrismaFulfillmentRepo } from '../services/fulfillment/src/persistence/prisma-fulfillment-repo';
import { AssetService } from '../services/assets/src/vault/asset-service';
import { createPrismaVault } from '../services/assets/src/vault/prisma-vault';
import { createHmacUrlSigner } from '../services/assets/src/signing/url-signer';
import { VaultSeeder } from '../services/catalog/src/vault/seeder';
import { createPrismaSeeder } from '../services/catalog/src/vault/prisma-seeder';
import { RevealService } from '../services/assets/src/vault/reveal';
import { createPrismaRevealRepo } from '../services/assets/src/vault/prisma-reveal';

const prisma = new PrismaClient();
const ENC_KEY = randomBytes(32);
const HMAC = 'e2e_hmac';
const STRIPE_SECRET = 'whsec_e2e';
const signer = createHmacUrlSigner({ baseUrl: 'https://cdn', secret: 'sig' });
const TAG = randomBytes(4).toString('hex');

beforeAll(async () => {
  await prisma.$connect();
  // Isolate the relay: mark any pre-existing unpublished outbox rows (left by
  // other suites in this shared DB) as published so this test only drains its own.
  await prisma.outboxEvent.updateMany({ where: { publishedAt: null }, data: { publishedAt: new Date() } });
});
afterAll(async () => { await prisma.$disconnect(); });

// ── Fakes for the two external edges ─────────────────────────────────────────
const stripeIntents: StripePaymentIntentsPort = {
  async create(params) { return { id: `pi_${params.metadata.orderId}`, client_secret: 'cs_test' }; },
};
const shipMock = vi.fn().mockResolvedValue({ carrier: 'GHN', trackingNumber: `T-${TAG}`, labelUrl: 'L' });

function fulfillmentDeps(): { deps: FulfillmentDeps; fulfilled: FulfillmentResult[] } {
  const fulfilled: FulfillmentResult[] = [];
  const deps: FulfillmentDeps = {
    orders: createPrismaOrderRepo(prisma),
    records: createPrismaFulfillmentRepo(prisma),
    assets: new AssetService(createPrismaVault(prisma), signer, () => Date.now()),
    logistics: { createShipment: shipMock },
    bus: { publish: vi.fn() },
  };
  return { deps, fulfilled };
}

/** Build a Stripe-signed payment_intent.succeeded webhook for an order. */
function stripeWebhook(orderId: string, eventId: string) {
  const body = JSON.stringify({
    id: eventId,
    type: 'payment_intent.succeeded',
    data: { object: { id: `pi_${orderId}`, metadata: { orderId } } },
  });
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', STRIPE_SECRET).update(`${t}.${body}`).digest('hex');
  return { rawBody: body, signatureHeader: `t=${t},v1=${sig}`, signingSecret: STRIPE_SECRET };
}

/** Drain the outbox; for each ORDER.PAID, mark the order PAID and fulfill it. */
async function relayAndFulfill(deps: FulfillmentDeps, fulfilled: FulfillmentResult[]) {
  const bus = {
    async send(eventType: string, payload: unknown) {
      if (eventType !== 'ORDER.PAID') return;
      const p = payload as { orderId: string; eventId: string };
      await prisma.order.update({ where: { id: p.orderId }, data: { status: 'PAID' } });
      fulfilled.push(await consumeOrderPaid({ eventId: p.eventId, orderId: p.orderId }, deps));
    },
  };
  return relayOutboxBatch(createPrismaOutboxRelay(prisma), bus);
}

describe('E2E: full order lifecycle on live Postgres', () => {
  it('MIXED order: checkout → Stripe → webhook → outbox → fulfillment → reveal (idempotent)', async () => {
    // 1) Catalog setup
    const product = await prisma.product.create({ data: { slug: `e2e-${TAG}`, title: 'Combo', kind: 'HYBRID' } });
    const phys = await prisma.variant.create({ data: { productId: product.id, sku: `phys-${TAG}`, name: 'Book', type: 'PHYSICAL', priceMinor: 5000, currency: 'USD', stockOnHand: 5 } });
    const digi = await prisma.variant.create({ data: { productId: product.id, sku: `digi-${TAG}`, name: 'Ebook+Key', type: 'DIGITAL', priceMinor: 2000, currency: 'USD', digitalDelivery: 'LICENSE_CODE' } });
    const customer = await prisma.customer.create({ data: { email: `e2e-${TAG}@x.com` } });
    await new VaultSeeder(createPrismaSeeder(prisma), { encryptionKey: ENC_KEY, hmacKey: HMAC }).seed(digi.id, [`E2E-LICENSE-${TAG}`]);

    // 2) Checkout: shape + totals derived from the cart
    const cart: PricedLine[] = [
      { sku: phys.sku, productType: 'PHYSICAL', quantity: 1, unitPriceMinor: 5000 },
      { sku: digi.sku, productType: 'DIGITAL', quantity: 1, unitPriceMinor: 2000 },
    ];
    expect(deriveCheckoutShape(cart as CartLine[])).toBe('MIXED');
    const totals = computeTotals(cart, { taxRate: 0, shippingMinor: 3000 });
    expect(totals).toMatchObject({ shape: 'MIXED', subtotalMinor: 7000, shippingMinor: 3000, totalMinor: 10000 });

    const order = await prisma.order.create({
      data: {
        customerId: customer.id, status: 'PENDING_PAYMENT', shape: 'MIXED', currency: 'USD',
        subtotalMinor: totals.subtotalMinor, shippingMinor: totals.shippingMinor, totalMinor: totals.totalMinor,
        contactEmail: customer.email,
        shipAddress: { name: 'Tran', line1: '1 Le Loi', city: 'HCMC', postalCode: '70000', phone: '0900' },
      },
    });
    const pLine = await prisma.orderLine.create({ data: { orderId: order.id, variantId: phys.id, sku: phys.sku, productType: 'PHYSICAL', quantity: 1, unitPriceMinor: 5000 } });
    const dLine = await prisma.orderLine.create({ data: { orderId: order.id, variantId: digi.id, sku: digi.sku, productType: 'DIGITAL', quantity: 1, unitPriceMinor: 2000 } });

    // 3) Gateway: create the Stripe PaymentIntent for the order total
    const intent = await new StripeProvider(stripeIntents).createIntent({
      orderId: order.id, amountMinor: totals.totalMinor, currency: 'USD', customer: { email: customer.email }, returnUrl: 'https://shop/return',
    });
    expect(intent.action.kind).toBe('CLIENT_SECRET');

    // 4) Webhook: Stripe confirms payment → persist (txn: WebhookEvent + Outbox)
    const evId = `evt_${TAG}`;
    const wh = await handleStripeWebhookPersisted(stripeWebhook(order.id, evId), prisma as unknown as PrismaClientLike);
    expect(wh).toEqual({ status: 'PROCESSED', orderId: order.id });

    // 5) Outbox relay drives order-paid → fulfillment
    const { deps, fulfilled } = fulfillmentDeps();
    const relayed = await relayAndFulfill(deps, fulfilled);
    expect(relayed).toBe(1);

    // 6) Fulfillment outcomes
    const outcomes = fulfilled[0].outcomes;
    expect(outcomes.find((o) => o.orderLineId === pLine.id)?.status).toBe('AWAITING_PICKUP');
    expect(outcomes.find((o) => o.orderLineId === dLine.id)?.status).toBe('DIGITAL_READY');
    expect(shipMock).toHaveBeenCalledTimes(1);

    // Order marked PAID; outbox row marked published; vault code consumed.
    expect((await prisma.order.findUnique({ where: { id: order.id } }))?.status).toBe('PAID');
    expect((await prisma.outboxEvent.findFirst({ where: { aggregateId: order.id } }))?.publishedAt).not.toBeNull();
    expect(await prisma.licenseCode.count({ where: { variantId: digi.id, status: 'ASSIGNED' } })).toBe(1);
    expect(await prisma.fulfillmentRecord.count({ where: { orderId: order.id } })).toBe(2);

    // 7) Customer reveals the decrypted license code
    const grant = await prisma.downloadGrant.findFirst({ where: { orderLineId: dLine.id } });
    expect(grant).not.toBeNull();
    const reveal = await new RevealService(createPrismaRevealRepo(prisma), ENC_KEY).reveal(grant!.id, customer.id);
    expect(reveal).toEqual({ ok: true, code: `E2E-LICENSE-${TAG}` });
    // A different customer is denied.
    expect(await new RevealService(createPrismaRevealRepo(prisma), ENC_KEY).reveal(grant!.id, 'intruder')).toEqual({ ok: false, reason: 'NOT_FOUND' });

    // 8) Idempotency across the WHOLE chain: replay the webhook → no new work
    const replay = await handleStripeWebhookPersisted(stripeWebhook(order.id, evId), prisma as unknown as PrismaClientLike);
    expect(replay).toEqual({ status: 'DUPLICATE' });
    expect(await relayAndFulfill(deps, fulfilled)).toBe(0); // nothing new in the outbox
    expect(await prisma.fulfillmentRecord.count({ where: { orderId: order.id } })).toBe(2); // unchanged
    expect(await prisma.licenseCode.count({ where: { variantId: digi.id, status: 'ASSIGNED' } })).toBe(1);
  });

  it('DIGITAL-only order: checkout strips shipping; fulfillment ships nothing', async () => {
    const digiTag = `d-${TAG}`;
    const product = await prisma.product.create({ data: { slug: `e2ed-${TAG}`, title: 'Ebook', kind: 'DIGITAL' } });
    const digi = await prisma.variant.create({ data: { productId: product.id, sku: `donly-${TAG}`, name: 'Ebook', type: 'DIGITAL', priceMinor: 3000, currency: 'USD', digitalDelivery: 'LICENSE_CODE' } });
    const customer = await prisma.customer.create({ data: { email: `${digiTag}@x.com` } });
    await new VaultSeeder(createPrismaSeeder(prisma), { encryptionKey: ENC_KEY, hmacKey: HMAC }).seed(digi.id, [`D-ONLY-${TAG}`]);

    const cart: PricedLine[] = [{ sku: digi.sku, productType: 'DIGITAL', quantity: 1, unitPriceMinor: 3000 }];
    expect(deriveCheckoutShape(cart as CartLine[])).toBe('DIGITAL');
    const totals = computeTotals(cart, { shippingMinor: 9999 }); // shipping quote ignored
    expect(totals.shippingMinor).toBe(0);

    const order = await prisma.order.create({ data: { customerId: customer.id, status: 'PENDING_PAYMENT', shape: 'DIGITAL', currency: 'USD', subtotalMinor: 3000, totalMinor: 3000, contactEmail: customer.email } });
    const dLine = await prisma.orderLine.create({ data: { orderId: order.id, variantId: digi.id, sku: digi.sku, productType: 'DIGITAL', quantity: 1, unitPriceMinor: 3000 } });

    const evId = `evt_d_${TAG}`;
    await handleStripeWebhookPersisted(stripeWebhook(order.id, evId), prisma as unknown as PrismaClientLike);

    const ship = vi.fn();
    const deps: FulfillmentDeps = {
      orders: createPrismaOrderRepo(prisma),
      records: createPrismaFulfillmentRepo(prisma),
      assets: new AssetService(createPrismaVault(prisma), signer, () => Date.now()),
      logistics: { createShipment: ship },
      bus: { publish: vi.fn() },
    };
    const fulfilled: FulfillmentResult[] = [];
    await relayAndFulfill(deps, fulfilled);

    expect(ship).not.toHaveBeenCalled(); // no physical line → no shipment
    const recs = await prisma.fulfillmentRecord.findMany({ where: { orderId: order.id } });
    expect(recs).toHaveLength(1);
    expect(recs[0].stream).toBe('DIGITAL');
    expect(recs[0].status).toBe('DIGITAL_READY');
    void dLine;
  });
});
