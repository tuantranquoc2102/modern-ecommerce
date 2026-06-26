import { describe, it, expect, vi } from 'vitest';
import { createFulfillmentBus, drainOutbox, type OrderStatusPort } from './fulfillment-bus';
import type { FulfillmentResult } from './order-paid';
import type { OutboxRelayPort, OutboxRow } from '../../../payments/src/persistence/outbox-relay';

const orderPaid = (orderId: string) => ({ type: 'ORDER.PAID', eventId: `ev-${orderId}`, occurredAt: 'now', orderId, paymentId: 'p', method: 'STRIPE' });
const result = (statuses: string[]): FulfillmentResult => ({ orderId: 'o', outcomes: statuses.map((s, i) => ({ orderLineId: `l${i}`, stream: 'DIGITAL', status: s as never })) });

function fakeOrders(): OrderStatusPort & { calls: string[] } {
  const calls: string[] = [];
  return { calls, async markPaid(id) { calls.push(`paid:${id}`); }, async markFulfillment(id, ok) { calls.push(`fulfill:${id}:${ok}`); } };
}

describe('createFulfillmentBus', () => {
  it('on ORDER.PAID: marks paid, fulfills, then marks FULFILLED when all succeed', async () => {
    const orders = fakeOrders();
    const fulfill = vi.fn().mockResolvedValue(result(['DIGITAL_READY', 'AWAITING_PICKUP']));
    const bus = createFulfillmentBus({ orders, fulfill });
    await bus.send('ORDER.PAID', orderPaid('o1'));
    expect(fulfill).toHaveBeenCalledWith({ eventId: 'ev-o1', orderId: 'o1' });
    expect(orders.calls).toEqual(['paid:o1', 'fulfill:o1:true']);
  });

  it('marks PARTIALLY_FULFILLED (allSucceeded=false) when a line FAILED', async () => {
    const orders = fakeOrders();
    const bus = createFulfillmentBus({ orders, fulfill: async () => result(['DIGITAL_READY', 'FAILED']) });
    await bus.send('ORDER.PAID', orderPaid('o2'));
    expect(orders.calls).toContain('fulfill:o2:false');
  });

  it('routes FULFILL.* events to notify, not to fulfillment', async () => {
    const orders = fakeOrders();
    const fulfill = vi.fn();
    const notify = vi.fn();
    const bus = createFulfillmentBus({ orders, fulfill, notify });
    await bus.send('FULFILL.DIGITAL.READY', { grantId: 'g' });
    expect(notify).toHaveBeenCalledWith('FULFILL.DIGITAL.READY', { grantId: 'g' });
    expect(fulfill).not.toHaveBeenCalled();
  });

  it('ignores unrelated event types', async () => {
    const orders = fakeOrders();
    const fulfill = vi.fn();
    await createFulfillmentBus({ orders, fulfill }).send('SOMETHING.ELSE', {});
    expect(fulfill).not.toHaveBeenCalled();
    expect(orders.calls).toEqual([]);
  });
});

describe('drainOutbox', () => {
  it('relays batches until the outbox is empty', async () => {
    const batches: OutboxRow[][] = [
      [row('a'), row('b')],
      [row('c')],
      [], // empty → stop
    ];
    const published: string[] = [];
    const port: OutboxRelayPort = {
      async claimUnpublished() { return batches.shift() ?? []; },
      async markPublished(ids) { published.push(...ids); },
    };
    const sent: string[] = [];
    const bus = { async send(type: string) { sent.push(type); } };

    const total = await drainOutbox(port, bus);
    expect(total).toBe(3);
    expect(published).toEqual(['a', 'b', 'c']);
    expect(sent).toHaveLength(3);
  });
});

function row(id: string): OutboxRow {
  return { id, aggregateType: 'Order', aggregateId: 'o', eventType: 'ORDER.PAID', payload: { eventId: id, orderId: 'o' } };
}
