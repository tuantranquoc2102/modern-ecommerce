import { describe, it, expect } from 'vitest';
import { planFulfillment, type PaidLine } from './split';

const line = (id: string, type: 'PHYSICAL' | 'DIGITAL'): PaidLine => ({ orderLineId: id, sku: id, productType: type, quantity: 1 });

describe('planFulfillment', () => {
  it('routes a mixed order into both streams independently', () => {
    const plan = planFulfillment([line('a', 'PHYSICAL'), line('b', 'DIGITAL'), line('c', 'PHYSICAL')]);
    expect(plan.physical.map((l) => l.orderLineId)).toEqual(['a', 'c']);
    expect(plan.digital.map((l) => l.orderLineId)).toEqual(['b']);
  });

  it('produces an empty physical stream for a digital-only order', () => {
    const plan = planFulfillment([line('b', 'DIGITAL')]);
    expect(plan.physical).toHaveLength(0);
    expect(plan.digital).toHaveLength(1);
  });
});
