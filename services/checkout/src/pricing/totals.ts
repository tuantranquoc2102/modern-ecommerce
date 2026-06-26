// Order total computation — shape-aware (P4): DIGITAL carts never accrue shipping.
import { deriveCheckoutShape, requiresShipping, type CartLine } from '../domain/cart-shape';

export interface PricedLine extends CartLine {
  unitPriceMinor: number;
}

export interface OrderTotals {
  shape: 'DIGITAL' | 'PHYSICAL' | 'MIXED';
  subtotalMinor: number;
  taxMinor: number;
  shippingMinor: number;
  totalMinor: number;
}

export interface PricingOptions {
  taxRate?: number; // e.g. 0.08
  shippingMinor?: number; // flat carrier quote for physical/mixed
}

export function computeTotals(lines: PricedLine[], opts: PricingOptions = {}): OrderTotals {
  const shape = deriveCheckoutShape(lines);
  const active = lines.filter((l) => l.quantity > 0);

  const subtotalMinor = active.reduce((sum, l) => sum + l.unitPriceMinor * l.quantity, 0);
  const taxMinor = Math.round(subtotalMinor * (opts.taxRate ?? 0));
  // Shipping is structurally impossible for a digital-only cart.
  const shippingMinor = requiresShipping(shape) ? (opts.shippingMinor ?? 0) : 0;

  return {
    shape,
    subtotalMinor,
    taxMinor,
    shippingMinor,
    totalMinor: subtotalMinor + taxMinor + shippingMinor,
  };
}
