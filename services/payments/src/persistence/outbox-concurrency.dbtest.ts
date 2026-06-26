// LIVE: validates the outbox relay's atomic lease claim under genuine multi-
// worker concurrency. N relay workers drain a shared pool simultaneously; each
// row MUST be processed by exactly one worker (no double-claim, none dropped).
import { randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createPrismaOutboxRelay } from './prisma-outbox-relay';
import { drainOutbox } from '../../../fulfillment/src/consumers/fulfillment-bus';
import type { BusSender } from './outbox-relay';

const prisma = new PrismaClient();
const TAG = randomBytes(4).toString('hex');
const N_ROWS = 60;
const N_WORKERS = 6;

beforeAll(async () => {
  await prisma.$connect();
  // Drain any pre-existing rows so this test only sees its own.
  await prisma.outboxEvent.updateMany({ where: { publishedAt: null }, data: { publishedAt: new Date() } });
});
afterAll(async () => { await prisma.$disconnect(); });

describe('LIVE: outbox relay SKIP LOCKED lease under concurrency', () => {
  it('processes each row exactly once across N concurrent workers', async () => {
    // Seed N unpublished rows, each carrying a unique marker in its payload.
    const orderId = randomBytes(16).toString('hex'); // valid-shaped uuid source not needed; aggregateId is uuid
    const aggId = (await prisma.order.create({ data: { customerId: (await prisma.customer.create({ data: { email: `cc-${TAG}@x.com` } })).id, status: 'PAID', shape: 'DIGITAL', currency: 'USD', subtotalMinor: 0, totalMinor: 0, contactEmail: 'x' } })).id;
    await prisma.outboxEvent.createMany({
      data: Array.from({ length: N_ROWS }, (_, i) => ({ aggregateType: 'Order', aggregateId: aggId, eventType: 'TEST.MARK', payload: { marker: `${TAG}-${i}` } })),
    });
    void orderId;

    // Each worker records the markers it processed. A small async hop widens the
    // race window between claim and publish.
    const processed: string[] = [];
    const makeBus = (): BusSender => ({
      async send(_type, payload) {
        await new Promise((r) => setTimeout(r, 1));
        processed.push((payload as { marker: string }).marker);
      },
    });

    // Fire N independent relay workers concurrently against the same DB.
    const counts = await Promise.all(
      Array.from({ length: N_WORKERS }, () => drainOutbox(createPrismaOutboxRelay(prisma), makeBus(), 5)),
    );

    // Every seeded marker processed exactly once — no duplicates, none missing.
    const expected = Array.from({ length: N_ROWS }, (_, i) => `${TAG}-${i}`).sort();
    expect([...processed].sort()).toEqual(expected);
    expect(new Set(processed).size).toBe(N_ROWS); // no double-processing
    expect(counts.reduce((a, b) => a + b, 0)).toBe(N_ROWS); // workers' totals sum to N

    // All rows ended up published.
    const unpublished = await prisma.outboxEvent.count({ where: { aggregateId: aggId, publishedAt: null } });
    expect(unpublished).toBe(0);
  });

  it('two concurrent claims return strictly DISJOINT row sets (the lease primitive)', async () => {
    const customer = await prisma.customer.create({ data: { email: `cc2-${TAG}@x.com` } });
    const aggId = (await prisma.order.create({ data: { customerId: customer.id, status: 'PAID', shape: 'DIGITAL', currency: 'USD', subtotalMinor: 0, totalMinor: 0, contactEmail: 'x' } })).id;
    await prisma.outboxEvent.createMany({
      data: Array.from({ length: 20 }, (_, i) => ({ aggregateType: 'Order', aggregateId: aggId, eventType: 'TEST.CLAIM', payload: { i } })),
    });

    const relay = createPrismaOutboxRelay(prisma);
    // Both workers try to claim ALL 20 at once. The atomic lease + SKIP LOCKED
    // must partition them — never hand the same row to both.
    const [a, b] = await Promise.all([relay.claimUnpublished(20), relay.claimUnpublished(20)]);
    const idsA = new Set(a.map((r) => r.id));
    const idsB = new Set(b.map((r) => r.id));
    const overlap = [...idsA].filter((id) => idsB.has(id));
    expect(overlap).toEqual([]); // strictly disjoint
    expect(idsA.size + idsB.size).toBeLessThanOrEqual(20); // no row claimed twice
  });
});
