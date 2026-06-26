import { describe, it, expect } from 'vitest';
import {
  deriveCheckoutShape,
  requiresShipping,
  requiredFields,
  type CartLine,
} from './cart-shape';

const digital = (sku: string, qty = 1): CartLine => ({ sku, productType: 'DIGITAL', quantity: qty });
const physical = (sku: string, qty = 1): CartLine => ({ sku, productType: 'PHYSICAL', quantity: qty });

describe('deriveCheckoutShape', () => {
  it('returns DIGITAL when every line is digital', () => {
    expect(deriveCheckoutShape([digital('ebook'), digital('license')])).toBe('DIGITAL');
  });

  it('returns PHYSICAL when every line is physical', () => {
    expect(deriveCheckoutShape([physical('book'), physical('mug')])).toBe('PHYSICAL');
  });

  it('returns MIXED when the cart contains both types', () => {
    expect(deriveCheckoutShape([physical('book'), digital('audiobook')])).toBe('MIXED');
  });

  it('ignores lines with quantity <= 0 when deriving shape', () => {
    // The physical line has qty 0, so this is effectively digital-only.
    expect(deriveCheckoutShape([digital('ebook'), { sku: 'book', productType: 'PHYSICAL', quantity: 0 }])).toBe('DIGITAL');
  });

  it('throws on an empty cart', () => {
    expect(() => deriveCheckoutShape([])).toThrow();
  });

  it('throws when all lines have zero quantity', () => {
    expect(() => deriveCheckoutShape([digital('ebook', 0)])).toThrow();
  });
});

describe('requiresShipping', () => {
  it('is false for a DIGITAL cart (shipping forms stripped)', () => {
    expect(requiresShipping('DIGITAL')).toBe(false);
  });

  it('is true for PHYSICAL and MIXED carts', () => {
    expect(requiresShipping('PHYSICAL')).toBe(true);
    expect(requiresShipping('MIXED')).toBe(true);
  });
});

describe('requiredFields', () => {
  it('DIGITAL collects only contact, no shipping', () => {
    expect(requiredFields('DIGITAL')).toEqual({
      email: true,
      phone: true,
      shippingAddress: false,
      shippingMethod: false,
    });
  });

  it('PHYSICAL enforces shipping address + method', () => {
    expect(requiredFields('PHYSICAL')).toEqual({
      email: true,
      phone: false,
      shippingAddress: true,
      shippingMethod: true,
    });
  });

  it('MIXED enforces shipping (driven by the physical portion)', () => {
    const f = requiredFields('MIXED');
    expect(f.shippingAddress).toBe(true);
    expect(f.shippingMethod).toBe(true);
  });
});
