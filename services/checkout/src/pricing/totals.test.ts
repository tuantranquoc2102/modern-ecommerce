import { describe, it, expect } from 'vitest';
import { computeTotals, type PricedLine } from './totals';

const dl = (price: number, qty = 1): PricedLine => ({ sku: 'd', productType: 'DIGITAL', quantity: qty, unitPriceMinor: price });
const pl = (price: number, qty = 1): PricedLine => ({ sku: 'p', productType: 'PHYSICAL', quantity: qty, unitPriceMinor: price });

describe('computeTotals', () => {
  it('forces shippingMinor to 0 for a digital-only cart even if a quote is passed', () => {
    const t = computeTotals([dl(10000, 2)], { shippingMinor: 30000, taxRate: 0.1 });
    expect(t.shape).toBe('DIGITAL');
    expect(t.subtotalMinor).toBe(20000);
    expect(t.taxMinor).toBe(2000);
    expect(t.shippingMinor).toBe(0);
    expect(t.totalMinor).toBe(22000);
  });

  it('applies shipping for a physical cart', () => {
    const t = computeTotals([pl(50000)], { shippingMinor: 30000 });
    expect(t.shape).toBe('PHYSICAL');
    expect(t.shippingMinor).toBe(30000);
    expect(t.totalMinor).toBe(80000);
  });

  it('applies shipping for a mixed cart', () => {
    const t = computeTotals([pl(50000), dl(10000)], { shippingMinor: 30000 });
    expect(t.shape).toBe('MIXED');
    expect(t.shippingMinor).toBe(30000);
    expect(t.subtotalMinor).toBe(60000);
  });
});
