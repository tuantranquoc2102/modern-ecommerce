// Production VaultRepository. Raw SQL ONLY for the two paths that need it —
// the SKIP LOCKED vault checkout (§1) and the atomic attempt claim (§4), with
// explicit ::uuid casts. Everything else uses Prisma's typed model API.
import type { VaultRepository, DeliveryConfig, GrantView, AccessRecord } from './asset-service';

// Typed slice + raw escape hatch.
interface VaultPrisma {
  variant: {
    findUnique(args: {
      where: { sku: string };
      select: { id: true; type: true; digitalDelivery: true; digitalAsset: { select: { id: true; storageKey: true; bucket: true } } };
    }): Promise<{ id: string; type: string; digitalDelivery: string | null; digitalAsset: { id: string; storageKey: string; bucket: string } | null } | null>;
  };
  order: { findUnique(args: { where: { id: string }; select: { customerId: true } }): Promise<{ customerId: string } | null> };
  downloadGrant: {
    create(args: { data: Record<string, unknown>; select: { id: true } }): Promise<{ id: string }>;
  };
  downloadAccess: {
    findMany(args: { where: { grantId: string; atTime: { gte: Date } }; select: { geo: true; atTime: true } }): Promise<Array<{ geo: string; atTime: Date }>>;
    create(args: { data: { grantId: string; geo: string; atTime: Date } }): Promise<unknown>;
  };
  $queryRawUnsafe<T>(sql: string, ...args: unknown[]): Promise<T>;
  $executeRawUnsafe(sql: string, ...args: unknown[]): Promise<number>;
}

export function createPrismaVault(prisma: VaultPrisma): VaultRepository {
  return {
    async getDeliveryConfig(sku: string): Promise<DeliveryConfig | null> {
      const v = await prisma.variant.findUnique({
        where: { sku },
        select: { id: true, type: true, digitalDelivery: true, digitalAsset: { select: { id: true, storageKey: true, bucket: true } } },
      });
      if (!v || v.type !== 'DIGITAL' || !v.digitalDelivery) return null;
      return {
        variantId: v.id,
        delivery: v.digitalDelivery as 'LICENSE_CODE' | 'SIGNED_FILE',
        digitalAsset: v.digitalAsset ?? undefined,
      };
    },

    async getCustomerIdForOrder(orderId: string): Promise<string | null> {
      const o = await prisma.order.findUnique({ where: { id: orderId }, select: { customerId: true } });
      return o?.customerId ?? null;
    },

    // §1 — atomic checkout under SKIP LOCKED. Raw SQL is required here.
    async claimLicenseCode(variantId: string, orderLineId: string) {
      const rows = await prisma.$queryRawUnsafe<Array<{ id: string }>>(
        `WITH picked AS (
           SELECT id FROM license_codes
           WHERE "variantId" = $1::uuid AND status = 'AVAILABLE'
           ORDER BY "createdAt"
           FOR UPDATE SKIP LOCKED
           LIMIT 1
         )
         UPDATE license_codes lc
         SET status = 'ASSIGNED', "orderLineId" = $2::uuid, "assignedAt" = now()
         FROM picked WHERE lc.id = picked.id
         RETURNING lc.id`,
        variantId,
        orderLineId,
      );
      return rows[0] ? { licenseCodeId: rows[0].id } : null;
    },

    async createGrant(input) {
      const { id } = await prisma.downloadGrant.create({
        data: {
          orderLineId: input.orderLineId,
          customerId: input.customerId,
          kind: input.kind,
          licenseCodeId: input.licenseCodeId ?? null,
          digitalAssetId: input.digitalAssetId ?? null,
          maxAttempts: input.maxAttempts,
          attempts: 0,
          expiresAt: new Date(input.expiresAtMs),
          status: 'ACTIVE',
        },
        select: { id: true },
      });
      return { grantId: id };
    },

    // §4 — atomic attempt claim. Raw SQL is required here.
    async claimAttempt(grantId: string): Promise<GrantView | null> {
      const rows = await prisma.$queryRawUnsafe<
        Array<{ id: string; kind: 'LICENSE_CODE' | 'SIGNED_FILE'; attempts: number; maxAttempts: number; expiresAt: Date; storageKey: string | null; bucket: string | null }>
      >(
        `WITH claimed AS (
           UPDATE download_grants g
           SET attempts = attempts + 1,
               status = CASE WHEN attempts + 1 >= g."maxAttempts" THEN 'EXHAUSTED'::"GrantStatus" ELSE status END
           WHERE g.id = $1::uuid AND g.status = 'ACTIVE' AND g."expiresAt" > now() AND g.attempts < g."maxAttempts"
           RETURNING g.id, g.kind, g.attempts, g."maxAttempts", g."expiresAt", g."digitalAssetId"
         )
         SELECT c.id, c.kind, c.attempts, c."maxAttempts", c."expiresAt", a."storageKey", a.bucket
         FROM claimed c LEFT JOIN digital_assets a ON a.id = c."digitalAssetId"`,
        grantId,
      );
      const r = rows[0];
      if (!r) return null;
      return {
        grantId: r.id,
        kind: r.kind,
        attemptsRemaining: r.maxAttempts - r.attempts,
        expiresAtMs: new Date(r.expiresAt).getTime(),
        digitalAsset: r.storageKey && r.bucket ? { storageKey: r.storageKey, bucket: r.bucket } : undefined,
      };
    },

    async recentAccess(grantId: string, sinceUnix: number): Promise<AccessRecord[]> {
      const rows = await prisma.downloadAccess.findMany({
        where: { grantId, atTime: { gte: new Date(sinceUnix * 1000) } },
        select: { geo: true, atTime: true },
      });
      return rows.map((r) => ({ geo: r.geo, atUnix: Math.floor(r.atTime.getTime() / 1000) }));
    },
    async recordAccess(grantId: string, hit: AccessRecord) {
      await prisma.downloadAccess.create({ data: { grantId, geo: hit.geo, atTime: new Date(hit.atUnix * 1000) } });
    },
    async lockGrant(grantId: string, reason: string) {
      await prisma.$executeRawUnsafe(
        `UPDATE download_grants SET status = 'LOCKED'::"GrantStatus", "lockedAt" = now(), "lockReason" = $2 WHERE id = $1::uuid`,
        grantId,
        reason,
      );
    },
  };
}
