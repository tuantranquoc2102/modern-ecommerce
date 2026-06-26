import { describe, it, expect } from 'vitest';
import {
  isTerminalSuccess,
  isFulfilledFromStatus,
  rowToPaidLine,
  jsonToShippingAddress,
  recordToColumns,
} from './mappers';

describe('isTerminalSuccess / isFulfilledFromStatus (idempotency decision)', () => {
  it('treats delivered/in-transit/awaiting/digital-ready as fulfilled', () => {
    for (const s of ['AWAITING_PICKUP', 'IN_TRANSIT', 'DELIVERED', 'DIGITAL_READY']) {
      expect(isTerminalSuccess(s)).toBe(true);
    }
  });

  it('does NOT treat FAILED or PENDING as fulfilled (so they get retried)', () => {
    expect(isTerminalSuccess('FAILED')).toBe(false);
    expect(isTerminalSuccess('PENDING')).toBe(false);
  });

  it('treats a missing record (null) as not fulfilled', () => {
    expect(isFulfilledFromStatus(null)).toBe(false);
    expect(isFulfilledFromStatus(undefined)).toBe(false);
    expect(isFulfilledFromStatus('FAILED')).toBe(false);
    expect(isFulfilledFromStatus('DIGITAL_READY')).toBe(true);
  });
});

describe('rowToPaidLine', () => {
  it('maps a row and coerces a bigint/string quantity to a number', () => {
    expect(rowToPaidLine({ orderLineId: 'l1', sku: 's', productType: 'PHYSICAL', quantity: 3n })).toEqual({
      orderLineId: 'l1', sku: 's', productType: 'PHYSICAL', quantity: 3,
    });
    expect(rowToPaidLine({ orderLineId: 'l1', sku: 's', productType: 'DIGITAL', quantity: '2' }).quantity).toBe(2);
  });

  it('throws on an unexpected product type', () => {
    expect(() => rowToPaidLine({ orderLineId: 'l', sku: 's', productType: 'WAT', quantity: 1 })).toThrow(/productType/);
  });
});

describe('jsonToShippingAddress', () => {
  const full = { name: 'Tran', line1: '1 Le Loi', city: 'HCMC', postalCode: '70000', phone: '0900' };

  it('parses a complete address', () => {
    expect(jsonToShippingAddress(full)).toEqual(full);
  });

  it('returns null for null/non-object (digital orders carry no address)', () => {
    expect(jsonToShippingAddress(null)).toBeNull();
    expect(jsonToShippingAddress('x')).toBeNull();
  });

  it('returns null when a required field is missing or empty', () => {
    expect(jsonToShippingAddress({ ...full, city: '' })).toBeNull();
    const { phone, ...noPhone } = full;
    expect(jsonToShippingAddress(noPhone)).toBeNull();
  });
});

describe('recordToColumns', () => {
  it('maps the success record, defaulting absent fields to null', () => {
    expect(recordToColumns({ orderId: 'o', orderLineId: 'l', stream: 'DIGITAL', status: 'DIGITAL_READY', grantId: 'g1' })).toEqual({
      orderId: 'o', orderLineId: 'l', stream: 'DIGITAL', status: 'DIGITAL_READY',
      carrier: null, trackingNumber: null, labelUrl: null, grantId: 'g1', failureReason: null,
    });
  });

  it('maps a failed record, routing error → failureReason', () => {
    const cols = recordToColumns({ orderId: 'o', orderLineId: 'l', stream: 'PHYSICAL', status: 'FAILED', error: 'MISSING_SHIPPING_ADDRESS' });
    expect(cols.failureReason).toBe('MISSING_SHIPPING_ADDRESS');
    expect(cols.status).toBe('FAILED');
  });
});
