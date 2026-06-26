// Production FulfillmentRepository — typed Prisma. The fulfilled-status set is
// the tested TERMINAL_SUCCESS; recordToColumns maps the domain record to fields.
// Isolated runtime wiring; covered by the live DB suite.
import type { FulfillmentRepository, FulfillmentRecordInput, Stream } from '../consumers/order-paid';
import { isFulfilledFromStatus, recordToColumns, TERMINAL_SUCCESS } from './mappers';

interface FulfillmentRepoPrisma {
  fulfillmentRecord: {
    findFirst(args: {
      where: { orderLineId: string; stream: string; status: { in: string[] } };
      select: { status: true };
    }): Promise<{ status: string } | null>;
    create(args: { data: Record<string, unknown> }): Promise<unknown>;
  };
}

const SUCCESS = [...TERMINAL_SUCCESS];

export function createPrismaFulfillmentRepo(prisma: FulfillmentRepoPrisma): FulfillmentRepository {
  return {
    async isFulfilled(orderLineId: string, stream: Stream): Promise<boolean> {
      const r = await prisma.fulfillmentRecord.findFirst({
        where: { orderLineId, stream, status: { in: SUCCESS } },
        select: { status: true },
      });
      return isFulfilledFromStatus(r?.status ?? null);
    },

    async save(rec: FulfillmentRecordInput): Promise<void> {
      // recordToColumns yields camelCase fields matching the Prisma model; the
      // client supplies the uuid id, so no raw-SQL id/cast pitfalls.
      await prisma.fulfillmentRecord.create({ data: recordToColumns(rec) });
    },
  };
}
