// The bus side of fulfillment: turns a relayed ORDER.PAID into actual work.
// On ORDER.PAID it marks the order paid, runs the fulfillment consumer, then
// reflects the result back onto the order status. FULFILL.* events go to a
// notify sink (the notification service in a fuller build).
import { relayOutboxBatch, type BusSender, type OutboxRelayPort } from '../../../payments/src/persistence/outbox-relay';
import type { OrderPaidEvent } from '../../../payments/src/webhooks/handler';
import type { FulfillmentResult, OrderPaidMessage } from './order-paid';

/** Order state transitions driven by payment + fulfillment outcomes. */
export interface OrderStatusPort {
  markPaid(orderId: string): Promise<void>;
  markFulfillment(orderId: string, allSucceeded: boolean): Promise<void>;
}

export interface FulfillmentBusOptions {
  orders: OrderStatusPort;
  fulfill: (msg: OrderPaidMessage) => Promise<FulfillmentResult>;
  notify?: (eventType: string, payload: unknown) => Promise<void>;
}

export function createFulfillmentBus(opts: FulfillmentBusOptions): BusSender {
  return {
    async send(eventType, payload) {
      if (eventType === 'ORDER.PAID') {
        const ev = payload as OrderPaidEvent;
        await opts.orders.markPaid(ev.orderId);
        const result = await opts.fulfill({ eventId: ev.eventId, orderId: ev.orderId });
        // FULFILLED only if every line reached a terminal success; a FAILED line
        // (e.g. vault exhausted) leaves the order PARTIALLY_FULFILLED for retry.
        const allSucceeded = result.outcomes.length > 0 && result.outcomes.every((o) => o.status !== 'FAILED');
        await opts.orders.markFulfillment(ev.orderId, allSucceeded);
        return;
      }
      if (eventType.startsWith('FULFILL.')) {
        await opts.notify?.(eventType, payload);
        return;
      }
      // Unknown event types are ignored (and left for other consumers).
    },
  };
}

/** Drain the outbox completely: relay batches until none remain. Returns total relayed. */
export async function drainOutbox(
  relayPort: OutboxRelayPort,
  bus: BusSender,
  batchSize = 100,
  maxBatches = 1000,
): Promise<number> {
  let total = 0;
  for (let i = 0; i < maxBatches; i++) {
    const n = await relayOutboxBatch(relayPort, bus, batchSize);
    if (n === 0) break;
    total += n;
  }
  return total;
}

/** Prisma-backed order status updater. */
interface OrderStatusPrisma {
  order: { update(args: { where: { id: string }; data: { status: string } }): Promise<unknown> };
}
export function createPrismaOrderStatus(prisma: OrderStatusPrisma): OrderStatusPort {
  return {
    async markPaid(orderId) {
      await prisma.order.update({ where: { id: orderId }, data: { status: 'PAID' } });
    },
    async markFulfillment(orderId, allSucceeded) {
      await prisma.order.update({ where: { id: orderId }, data: { status: allSucceeded ? 'FULFILLED' : 'PARTIALLY_FULFILLED' } });
    },
  };
}
