// Fulfillment stream router. On ORDER.PAID, order lines split into two
// independent streams: physical (logistics) and digital (signed delivery).

export interface PaidLine {
  orderLineId: string;
  sku: string;
  productType: 'PHYSICAL' | 'DIGITAL';
  quantity: number;
}

export interface FulfillmentPlan {
  physical: PaidLine[];
  digital: PaidLine[];
}

/** Partition paid lines into the two fulfillment streams. */
export function planFulfillment(lines: PaidLine[]): FulfillmentPlan {
  return {
    physical: lines.filter((l) => l.productType === 'PHYSICAL'),
    digital: lines.filter((l) => l.productType === 'DIGITAL'),
  };
}
