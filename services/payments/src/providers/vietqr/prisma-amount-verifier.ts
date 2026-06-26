// Production AmountVerifier — looks up the order's expected total so a bank
// credit must match it exactly. Isolated runtime wiring.
import type { AmountVerifier } from './reconcile';

interface AmountPrisma {
  order: { findUnique(args: { where: { id: string }; select: { totalMinor: true } }): Promise<{ totalMinor: number } | null> };
}

export function createPrismaAmountVerifier(prisma: AmountPrisma): AmountVerifier {
  return {
    async getExpectedAmountMinor(orderId: string) {
      const o = await prisma.order.findUnique({ where: { id: orderId }, select: { totalMinor: true } });
      return o?.totalMinor ?? null;
    },
  };
}
