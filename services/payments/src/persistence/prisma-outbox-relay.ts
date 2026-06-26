// Production OutboxRelayPort backed by Prisma raw SQL (SKIP LOCKED, §3).
// Isolated runtime wiring — not imported by tests.
import type { OutboxRelayPort, OutboxRow } from './outbox-relay';

interface RawCapablePrisma {
  $queryRawUnsafe<T>(sql: string, ...args: unknown[]): Promise<T>;
  $executeRawUnsafe(sql: string, ...args: unknown[]): Promise<number>;
}

// How long a claimed-but-unpublished row stays leased before another worker may
// re-claim it (covers a worker that crashed mid-batch).
const LEASE = "5 minutes";

export function createPrismaOutboxRelay(prisma: RawCapablePrisma): OutboxRelayPort {
  return {
    async claimUnpublished(limit: number): Promise<OutboxRow[]> {
      // ATOMIC claim: a single UPDATE leases rows by stamping claimedAt. The
      // SKIP LOCKED subquery makes concurrent workers select DISJOINT rows, and
      // the claimedAt lease keeps them claimed after the statement's row lock
      // releases — so two workers can never process the same row. at-least-once
      // is preserved because publishedAt is only set later, after processing.
      return prisma.$queryRawUnsafe<OutboxRow[]>(
        `UPDATE outbox_events o SET "claimedAt" = now()
         WHERE o.id IN (
           SELECT id FROM outbox_events
           WHERE "publishedAt" IS NULL
             AND ("claimedAt" IS NULL OR "claimedAt" < now() - interval '${LEASE}')
           ORDER BY "createdAt"
           FOR UPDATE SKIP LOCKED
           LIMIT $1
         )
         RETURNING o.id, o."aggregateType", o."aggregateId", o."eventType", o.payload`,
        limit,
      );
    },
    async markPublished(ids: string[]): Promise<void> {
      if (ids.length === 0) return;
      await prisma.$executeRawUnsafe(
        `UPDATE outbox_events SET "publishedAt" = now() WHERE id = ANY($1::uuid[])`,
        ids,
      );
    },
  };
}
