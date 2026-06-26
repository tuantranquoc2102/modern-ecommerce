// Wires the real Prisma adapters into consumeOrderPaid against a fake raw-SQL
// client, proving the ports + mappers behave correctly inside the consumer.
import { describe, it, expect, vi } from 'vitest';
import { consumeOrderPaid, type FulfillmentDeps } from '../consumers/order-paid';
import { createPrismaOrderRepo } from './prisma-order-repo';
import { createPrismaFulfillmentRepo } from './prisma-fulfillment-repo';

const ADDRESS = { name: 'Tran', line1: '1 Le Loi', city: 'HCMC', postalCode: '70000', phone: '0900' };

/** Typed Prisma double matching the slices the adapters use; tracks inserts. */
function fakeDb(lines: Array<{ id: string; sku: string; productType: string; quantity: number }>, address: unknown) {
  const records: Array<{ orderLineId: string; stream: string; status: string }> = [];
  const SUCCESS = new Set(['AWAITING_PICKUP', 'IN_TRANSIT', 'DELIVERED', 'DIGITAL_READY']);
  const db = {
    orderLine: {
      async findMany() { return lines; },
    },
    order: {
      async findUnique() { return { shipAddress: address }; },
    },
    fulfillmentRecord: {
      async findFirst(args: { where: { orderLineId: string; stream: string; status: { in: string[] } } }) {
        const { orderLineId, stream } = args.where;
        const hit = records.find((r) => r.orderLineId === orderLineId && r.stream === stream && SUCCESS.has(r.status));
        return hit ? { status: hit.status } : null;
      },
      async create(args: { data: Record<string, unknown> }) {
        records.push({ orderLineId: args.data.orderLineId as string, stream: args.data.stream as string, status: args.data.status as string });
        return {};
      },
    },
  };
  return { db, records };
}

function deps(db: ReturnType<typeof fakeDb>['db']): FulfillmentDeps {
  return {
    orders: createPrismaOrderRepo(db),
    records: createPrismaFulfillmentRepo(db),
    logistics: { createShipment: vi.fn().mockResolvedValue({ carrier: 'GHN', trackingNumber: 'T1', labelUrl: 'L' }) },
    assets: { allocateDigitalGrant: vi.fn().mockResolvedValue({ grantId: 'g1', kind: 'LICENSE_CODE' }) },
    bus: { publish: vi.fn() },
  };
}

describe('consumeOrderPaid + Prisma adapters (integration)', () => {
  it('fulfills a mixed order read from the DB and writes records back', async () => {
    const { db, records } = fakeDb(
      [
        { id: 'p1', sku: 'book', productType: 'PHYSICAL', quantity: 1 },
        { id: 'd1', sku: 'ebook', productType: 'DIGITAL', quantity: 1 },
      ],
      ADDRESS,
    );
    const res = await consumeOrderPaid({ eventId: 'e1', orderId: 'o1' }, deps(db));
    expect(res.outcomes.find((o) => o.stream === 'PHYSICAL')?.status).toBe('AWAITING_PICKUP');
    expect(res.outcomes.find((o) => o.stream === 'DIGITAL')?.status).toBe('DIGITAL_READY');
    expect(records).toHaveLength(2);
  });

  it('is idempotent through the adapters: redelivery skips already-saved lines', async () => {
    const { db, records } = fakeDb([{ id: 'd1', sku: 'ebook', productType: 'DIGITAL', quantity: 1 }], ADDRESS);
    const d = deps(db);
    await consumeOrderPaid({ eventId: 'e1', orderId: 'o1' }, d);
    const second = await consumeOrderPaid({ eventId: 'e1', orderId: 'o1' }, d);
    expect(second.outcomes[0].status).toBe('SKIPPED');
    expect(records).toHaveLength(1); // not written twice
    expect(d.assets.allocateDigitalGrant).toHaveBeenCalledTimes(1);
  });

  it('marks physical FAILED when the DB has no shipping address', async () => {
    const { db } = fakeDb([{ id: 'p1', sku: 'book', productType: 'PHYSICAL', quantity: 1 }], null);
    const res = await consumeOrderPaid({ eventId: 'e1', orderId: 'o1' }, deps(db));
    expect(res.outcomes[0]).toMatchObject({ status: 'FAILED', error: 'MISSING_SHIPPING_ADDRESS' });
  });
});
