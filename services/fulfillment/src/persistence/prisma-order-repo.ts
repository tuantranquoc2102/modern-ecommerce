// Production OrderRepository — typed Prisma reads. Row→domain mapping uses the
// tested mappers. Isolated runtime wiring; covered by the live DB suite.
import type { OrderRepository, PaidLine, ShippingAddress } from '../consumers/order-paid';
import { rowToPaidLine, jsonToShippingAddress } from './mappers';

interface OrderRepoPrisma {
  orderLine: {
    findMany(args: {
      where: { orderId: string; order: { status: { in: string[] } } };
      select: { id: true; sku: true; productType: true; quantity: true };
    }): Promise<Array<{ id: string; sku: string; productType: string; quantity: number }>>;
  };
  order: {
    findUnique(args: { where: { id: string }; select: { shipAddress: true } }): Promise<{ shipAddress: unknown } | null>;
  };
}

// Fulfillment should only run for an order that is actually paid.
const PAID_STATUSES = ['PAID', 'PARTIALLY_FULFILLED', 'FULFILLED'];

export function createPrismaOrderRepo(prisma: OrderRepoPrisma): OrderRepository {
  return {
    async getPaidLines(orderId: string): Promise<PaidLine[]> {
      const rows = await prisma.orderLine.findMany({
        where: { orderId, order: { status: { in: PAID_STATUSES } } },
        select: { id: true, sku: true, productType: true, quantity: true },
      });
      return rows.map((r) => rowToPaidLine({ orderLineId: r.id, sku: r.sku, productType: r.productType, quantity: r.quantity }));
    },

    async getShippingAddress(orderId: string): Promise<ShippingAddress | null> {
      const o = await prisma.order.findUnique({ where: { id: orderId }, select: { shipAddress: true } });
      return jsonToShippingAddress(o?.shipAddress ?? null);
    },
  };
}
