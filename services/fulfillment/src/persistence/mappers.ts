// Pure mapping/decision logic for the fulfillment Prisma adapters. Kept separate
// from the raw SQL so the parts with real decisions are unit-testable.
import type {
  FulfillmentRecordInput,
  PaidLine,
  ShippingAddress,
  Stream,
} from '../consumers/order-paid';

/**
 * Statuses that mean a line is ALREADY fulfilled for a stream — so the consumer
 * skips it on redelivery. FAILED and PENDING are NOT terminal-success, so failed
 * lines are correctly retried.
 */
export const TERMINAL_SUCCESS = new Set([
  'AWAITING_PICKUP',
  'IN_TRANSIT',
  'DELIVERED',
  'DIGITAL_READY',
]);

export function isTerminalSuccess(status: string): boolean {
  return TERMINAL_SUCCESS.has(status);
}

/** Decide fulfilled-ness from the existing record's status (null = none yet). */
export function isFulfilledFromStatus(status: string | null | undefined): boolean {
  return status != null && isTerminalSuccess(status);
}

/** Map a raw order-line row → domain PaidLine, coercing SQL numerics. */
export function rowToPaidLine(row: {
  orderLineId: string;
  sku: string;
  productType: string;
  quantity: number | string | bigint;
}): PaidLine {
  if (row.productType !== 'PHYSICAL' && row.productType !== 'DIGITAL') {
    throw new Error(`unexpected productType: ${row.productType}`);
  }
  return {
    orderLineId: row.orderLineId,
    sku: row.sku,
    productType: row.productType,
    quantity: Number(row.quantity),
  };
}

const ADDRESS_FIELDS = ['name', 'line1', 'city', 'postalCode', 'phone'] as const;

/** Parse the orders.shipAddress JSON into a ShippingAddress, or null if absent/incomplete. */
export function jsonToShippingAddress(json: unknown): ShippingAddress | null {
  if (json == null || typeof json !== 'object') return null;
  const obj = json as Record<string, unknown>;
  for (const f of ADDRESS_FIELDS) {
    if (typeof obj[f] !== 'string' || (obj[f] as string).length === 0) return null;
  }
  return {
    name: obj.name as string,
    line1: obj.line1 as string,
    city: obj.city as string,
    postalCode: obj.postalCode as string,
    phone: obj.phone as string,
  };
}

/** Map a FulfillmentRecordInput → ordered column values for INSERT. */
export interface RecordColumns {
  orderId: string;
  orderLineId: string;
  stream: Stream;
  status: string;
  carrier: string | null;
  trackingNumber: string | null;
  labelUrl: string | null;
  grantId: string | null;
  failureReason: string | null;
}

export function recordToColumns(rec: FulfillmentRecordInput): RecordColumns {
  return {
    orderId: rec.orderId,
    orderLineId: rec.orderLineId,
    stream: rec.stream,
    status: rec.status,
    carrier: rec.carrier ?? null,
    trackingNumber: rec.trackingNumber ?? null,
    labelUrl: rec.labelUrl ?? null,
    grantId: rec.grantId ?? null,
    failureReason: rec.error ?? null,
  };
}
