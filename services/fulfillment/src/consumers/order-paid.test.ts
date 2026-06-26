import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  consumeOrderPaid,
  type FulfillmentDeps,
  type FulfillmentRecordInput,
  type PaidLine,
  type ShippingAddress,
  type Stream,
} from './order-paid';

const ADDRESS: ShippingAddress = { name: 'Tran', line1: '1 Le Loi', city: 'HCMC', postalCode: '70000', phone: '0900' };
const phys = (id: string): PaidLine => ({ orderLineId: id, sku: id, productType: 'PHYSICAL', quantity: 1 });
const digi = (id: string): PaidLine => ({ orderLineId: id, sku: id, productType: 'DIGITAL', quantity: 1 });

/** In-memory fulfillment ledger: a line is "fulfilled" only in a SUCCESS state. */
class FakeRecords {
  saved: FulfillmentRecordInput[] = [];
  async isFulfilled(orderLineId: string, stream: Stream) {
    return this.saved.some(
      (r) => r.orderLineId === orderLineId && r.stream === stream && r.status !== 'FAILED',
    );
  }
  async save(rec: FulfillmentRecordInput) { this.saved.push(rec); }
}

function build(lines: PaidLine[], opts: { address?: ShippingAddress | null; allocate?: () => Promise<{ grantId: string; kind: 'LICENSE_CODE' | 'SIGNED_FILE' }> } = {}) {
  const records = new FakeRecords();
  const published: Array<{ type: string; payload: unknown }> = [];
  const createShipment = vi.fn().mockResolvedValue({ carrier: 'GHTK', trackingNumber: 'TRK1', labelUrl: 'https://label' });
  let grantSeq = 0;
  const allocate = opts.allocate ?? (async () => ({ grantId: `grant_${++grantSeq}`, kind: 'LICENSE_CODE' as const }));
  const deps: FulfillmentDeps = {
    orders: {
      async getPaidLines() { return lines; },
      async getShippingAddress() { return opts.address === undefined ? ADDRESS : opts.address; },
    },
    logistics: { createShipment },
    assets: { allocateDigitalGrant: allocate },
    records,
    bus: { async publish(type, payload) { published.push({ type, payload }); } },
  };
  return { deps, records, published, createShipment };
}

describe('consumeOrderPaid', () => {
  it('fulfills a MIXED order: one shipment for physical + a grant per digital line', async () => {
    const { deps, records, published, createShipment } = build([phys('p1'), digi('d1'), phys('p2'), digi('d2')]);
    const res = await consumeOrderPaid({ eventId: 'evt1', orderId: 'o1' }, deps);

    // One shipment for both physical lines (batched parcels).
    expect(createShipment).toHaveBeenCalledTimes(1);
    expect(createShipment.mock.calls[0][0].parcels).toHaveLength(2);

    // Two physical AWAITING_PICKUP + two digital DIGITAL_READY records.
    expect(records.saved.filter((r) => r.stream === 'PHYSICAL' && r.status === 'AWAITING_PICKUP')).toHaveLength(2);
    expect(records.saved.filter((r) => r.stream === 'DIGITAL' && r.status === 'DIGITAL_READY')).toHaveLength(2);

    // Events: one physical pickup + two digital ready.
    expect(published.filter((e) => e.type === 'FULFILL.PHYSICAL.AWAITING_PICKUP')).toHaveLength(1);
    expect(published.filter((e) => e.type === 'FULFILL.DIGITAL.READY')).toHaveLength(2);
    expect(res.outcomes.every((o) => o.status !== 'FAILED')).toBe(true);
  });

  it('digital-only order creates NO shipment and needs no address', async () => {
    const { deps, records, createShipment } = build([digi('d1')], { address: null });
    const res = await consumeOrderPaid({ eventId: 'e', orderId: 'o' }, deps);
    expect(createShipment).not.toHaveBeenCalled();
    expect(records.saved.filter((r) => r.stream === 'DIGITAL' && r.status === 'DIGITAL_READY')).toHaveLength(1);
    expect(res.outcomes).toHaveLength(1);
  });

  it('is idempotent on redelivery: already-fulfilled lines are SKIPPED, no duplicate work', async () => {
    const { deps, records, published, createShipment } = build([phys('p1'), digi('d1')]);
    await consumeOrderPaid({ eventId: 'evt1', orderId: 'o1' }, deps);
    const before = records.saved.length;

    const res2 = await consumeOrderPaid({ eventId: 'evt1', orderId: 'o1' }, deps);
    expect(createShipment).toHaveBeenCalledTimes(1); // not called again
    expect(records.saved.length).toBe(before); // no new records
    expect(published.filter((e) => e.type === 'FULFILL.DIGITAL.READY')).toHaveLength(1); // not re-emitted
    expect(res2.outcomes.every((o) => o.status === 'SKIPPED')).toBe(true);
  });

  it('isolates a failed digital line (vault exhausted) and retries only it on redelivery', async () => {
    let attempts = 0;
    const allocate = async () => {
      attempts++;
      if (attempts === 1) throw new Error('VAULT_EXHAUSTED');
      return { grantId: 'grant_late', kind: 'LICENSE_CODE' as const };
    };
    const { deps, records } = build([phys('p1'), digi('d1')], { allocate });

    const first = await consumeOrderPaid({ eventId: 'evt1', orderId: 'o1' }, deps);
    // Physical succeeded; digital failed but did not abort the physical stream.
    expect(first.outcomes.find((o) => o.stream === 'PHYSICAL')?.status).toBe('AWAITING_PICKUP');
    expect(first.outcomes.find((o) => o.stream === 'DIGITAL')?.status).toBe('FAILED');

    // Retry: physical is SKIPPED (already done), digital now succeeds.
    const second = await consumeOrderPaid({ eventId: 'evt1', orderId: 'o1' }, deps);
    expect(second.outcomes.find((o) => o.stream === 'PHYSICAL')?.status).toBe('SKIPPED');
    expect(second.outcomes.find((o) => o.stream === 'DIGITAL')?.status).toBe('DIGITAL_READY');
    expect(records.saved.some((r) => r.stream === 'DIGITAL' && r.status === 'DIGITAL_READY')).toBe(true);
  });

  it('marks physical lines FAILED when a physical order has no shipping address', async () => {
    const { deps } = build([phys('p1')], { address: null });
    const res = await consumeOrderPaid({ eventId: 'e', orderId: 'o' }, deps);
    expect(res.outcomes[0]).toMatchObject({ stream: 'PHYSICAL', status: 'FAILED', error: 'MISSING_SHIPPING_ADDRESS' });
  });
});
