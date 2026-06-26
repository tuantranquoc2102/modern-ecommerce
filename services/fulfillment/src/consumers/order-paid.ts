// ORDER.PAID consumer — the payment→fulfillment seam.
//
// On a verified ORDER.PAID (relayed at-least-once from the outbox), split the
// order into its two streams and dispatch each:
//   Stream 1 (PHYSICAL): one shipment for all physical lines via GHTK/GHN →
//                        FulfillmentRecord(AWAITING_PICKUP) per line.
//   Stream 2 (DIGITAL):  per-line grant allocation via the Asset service →
//                        FulfillmentRecord(DIGITAL_READY) + FULFILL.DIGITAL.READY.
//
// Idempotency (P6): redelivery is safe because work is keyed per (orderLine,
// stream) — `isFulfilled` short-circuits lines already done, and FAILED lines
// are retried (they are NOT considered fulfilled).
import { planFulfillment, type PaidLine } from '../streams/split';

// ── Ports (DB / external services injected; unit-testable with fakes) ────────

export interface ShippingAddress {
  name: string;
  line1: string;
  city: string;
  postalCode: string;
  phone: string;
}

export interface OrderRepository {
  getPaidLines(orderId: string): Promise<PaidLine[]>;
  getShippingAddress(orderId: string): Promise<ShippingAddress | null>;
}

export interface LogisticsPort {
  createShipment(input: {
    orderId: string;
    toAddress: ShippingAddress;
    parcels: Array<{ sku: string; quantity: number }>;
  }): Promise<{ carrier: string; trackingNumber: string; labelUrl: string }>;
}

export interface AssetServicePort {
  allocateDigitalGrant(input: {
    orderId: string;
    orderLineId: string;
    sku: string;
  }): Promise<{ grantId: string; kind: 'LICENSE_CODE' | 'SIGNED_FILE' }>;
}

export type Stream = 'PHYSICAL' | 'DIGITAL';
export type RecordStatus = 'AWAITING_PICKUP' | 'DIGITAL_READY' | 'FAILED';

export interface FulfillmentRecordInput {
  orderId: string;
  orderLineId: string;
  stream: Stream;
  status: RecordStatus;
  carrier?: string;
  trackingNumber?: string;
  labelUrl?: string;
  grantId?: string;
  error?: string;
}

export interface FulfillmentRepository {
  /** True only when the line is already in a terminal SUCCESS state for the stream. */
  isFulfilled(orderLineId: string, stream: Stream): Promise<boolean>;
  save(rec: FulfillmentRecordInput): Promise<void>;
}

export interface FulfillmentBus {
  publish(eventType: string, payload: unknown): Promise<void>;
}

export interface FulfillmentDeps {
  orders: OrderRepository;
  logistics: LogisticsPort;
  assets: AssetServicePort;
  records: FulfillmentRepository;
  bus: FulfillmentBus;
}

export interface OrderPaidMessage {
  eventId: string;
  orderId: string;
}

// ── Result ───────────────────────────────────────────────────────────────────

export interface LineOutcome {
  orderLineId: string;
  stream: Stream;
  status: RecordStatus | 'SKIPPED';
  trackingNumber?: string;
  grantId?: string;
  error?: string;
}

export interface FulfillmentResult {
  orderId: string;
  outcomes: LineOutcome[];
}

// ── Consumer ──────────────────────────────────────────────────────────────────

export async function consumeOrderPaid(
  msg: OrderPaidMessage,
  deps: FulfillmentDeps,
): Promise<FulfillmentResult> {
  const lines = await deps.orders.getPaidLines(msg.orderId);
  const plan = planFulfillment(lines);
  const outcomes: LineOutcome[] = [];

  await dispatchPhysical(msg, plan.physical, deps, outcomes);
  await dispatchDigital(msg, plan.digital, deps, outcomes);

  return { orderId: msg.orderId, outcomes };
}

async function dispatchPhysical(
  msg: OrderPaidMessage,
  physical: PaidLine[],
  deps: FulfillmentDeps,
  outcomes: LineOutcome[],
): Promise<void> {
  // Only ship lines not already fulfilled (idempotent retry).
  const pending: PaidLine[] = [];
  for (const line of physical) {
    if (await deps.records.isFulfilled(line.orderLineId, 'PHYSICAL')) {
      outcomes.push({ orderLineId: line.orderLineId, stream: 'PHYSICAL', status: 'SKIPPED' });
    } else {
      pending.push(line);
    }
  }
  if (pending.length === 0) return;

  const address = await deps.orders.getShippingAddress(msg.orderId);
  if (!address) {
    for (const line of pending) {
      await deps.records.save({ orderId: msg.orderId, orderLineId: line.orderLineId, stream: 'PHYSICAL', status: 'FAILED', error: 'MISSING_SHIPPING_ADDRESS' });
      outcomes.push({ orderLineId: line.orderLineId, stream: 'PHYSICAL', status: 'FAILED', error: 'MISSING_SHIPPING_ADDRESS' });
    }
    return;
  }

  try {
    // One shipment covers all physical lines of the order.
    const shipment = await deps.logistics.createShipment({
      orderId: msg.orderId,
      toAddress: address,
      parcels: pending.map((l) => ({ sku: l.sku, quantity: l.quantity })),
    });
    for (const line of pending) {
      await deps.records.save({
        orderId: msg.orderId,
        orderLineId: line.orderLineId,
        stream: 'PHYSICAL',
        status: 'AWAITING_PICKUP',
        carrier: shipment.carrier,
        trackingNumber: shipment.trackingNumber,
        labelUrl: shipment.labelUrl,
      });
      outcomes.push({ orderLineId: line.orderLineId, stream: 'PHYSICAL', status: 'AWAITING_PICKUP', trackingNumber: shipment.trackingNumber });
    }
    await deps.bus.publish('FULFILL.PHYSICAL.AWAITING_PICKUP', {
      eventId: msg.eventId, orderId: msg.orderId, trackingNumber: shipment.trackingNumber,
    });
  } catch (err) {
    const error = err instanceof Error ? err.message : 'SHIPMENT_FAILED';
    for (const line of pending) {
      await deps.records.save({ orderId: msg.orderId, orderLineId: line.orderLineId, stream: 'PHYSICAL', status: 'FAILED', error });
      outcomes.push({ orderLineId: line.orderLineId, stream: 'PHYSICAL', status: 'FAILED', error });
    }
  }
}

async function dispatchDigital(
  msg: OrderPaidMessage,
  digital: PaidLine[],
  deps: FulfillmentDeps,
  outcomes: LineOutcome[],
): Promise<void> {
  for (const line of digital) {
    if (await deps.records.isFulfilled(line.orderLineId, 'DIGITAL')) {
      outcomes.push({ orderLineId: line.orderLineId, stream: 'DIGITAL', status: 'SKIPPED' });
      continue;
    }
    try {
      const grant = await deps.assets.allocateDigitalGrant({
        orderId: msg.orderId,
        orderLineId: line.orderLineId,
        sku: line.sku,
      });
      await deps.records.save({
        orderId: msg.orderId,
        orderLineId: line.orderLineId,
        stream: 'DIGITAL',
        status: 'DIGITAL_READY',
        grantId: grant.grantId,
      });
      // Triggers async email dispatch of keys/links (Notification service).
      await deps.bus.publish('FULFILL.DIGITAL.READY', {
        eventId: msg.eventId, orderId: msg.orderId, orderLineId: line.orderLineId, grantId: grant.grantId, kind: grant.kind,
      });
      outcomes.push({ orderLineId: line.orderLineId, stream: 'DIGITAL', status: 'DIGITAL_READY', grantId: grant.grantId });
    } catch (err) {
      // e.g. license vault exhausted — record FAILED so this line (and only this
      // line) is retried on the next redelivery; physical/other lines are intact.
      const error = err instanceof Error ? err.message : 'ALLOCATION_FAILED';
      await deps.records.save({ orderId: msg.orderId, orderLineId: line.orderLineId, stream: 'DIGITAL', status: 'FAILED', error });
      outcomes.push({ orderLineId: line.orderLineId, stream: 'DIGITAL', status: 'FAILED', error });
    }
  }
}
