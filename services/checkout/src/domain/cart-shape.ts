// Adaptive checkout shape derivation (P4).

export type ProductType = 'PHYSICAL' | 'DIGITAL';
export type CheckoutShape = 'DIGITAL' | 'PHYSICAL' | 'MIXED';

export interface CartLine {
  sku: string;
  productType: ProductType;
  quantity: number;
}

/**
 * Derive the checkout shape from cart composition. Lines with quantity <= 0 are
 * ignored. An empty/all-zero cart throws — there is nothing to check out.
 */
export function deriveCheckoutShape(lines: CartLine[]): CheckoutShape {
  const active = lines.filter((l) => l.quantity > 0);
  if (active.length === 0) {
    throw new Error('Cannot derive checkout shape from an empty cart');
  }
  const hasPhysical = active.some((l) => l.productType === 'PHYSICAL');
  const hasDigital = active.some((l) => l.productType === 'DIGITAL');
  if (hasPhysical && hasDigital) return 'MIXED';
  return hasPhysical ? 'PHYSICAL' : 'DIGITAL';
}

/** Whether the shape requires shipping address + rate calculation. */
export function requiresShipping(shape: CheckoutShape): boolean {
  return shape !== 'DIGITAL';
}

/** Fields the checkout UI must collect for a given shape. */
export interface RequiredFields {
  email: boolean;
  phone: boolean;
  shippingAddress: boolean;
  shippingMethod: boolean;
}

export function requiredFields(shape: CheckoutShape): RequiredFields {
  if (shape === 'DIGITAL') {
    return { email: true, phone: true, shippingAddress: false, shippingMethod: false };
  }
  return { email: true, phone: false, shippingAddress: true, shippingMethod: true };
}
