// Production RevealRepository — typed lookups. The grant carries a licenseCodeId
// scalar (no relation defined), so the cipher is fetched in a second typed read.
// Isolated runtime wiring; covered by the live DB suite.
import type { RevealRepository, LicenseForReveal } from './reveal';

interface RevealPrisma {
  downloadGrant: {
    findUnique(args: {
      where: { id: string };
      select: { customerId: true; kind: true; status: true; licenseCodeId: true };
    }): Promise<{ customerId: string; kind: string; status: string; licenseCodeId: string | null } | null>;
  };
  licenseCode: {
    findUnique(args: { where: { id: string }; select: { codeCipher: true } }): Promise<{ codeCipher: string } | null>;
  };
  downloadAccess: { create(args: { data: { grantId: string; geo: string } }): Promise<unknown> };
}

export function createPrismaRevealRepo(prisma: RevealPrisma): RevealRepository {
  return {
    async getLicenseForGrant(grantId: string): Promise<LicenseForReveal | null> {
      const g = await prisma.downloadGrant.findUnique({
        where: { id: grantId },
        select: { customerId: true, kind: true, status: true, licenseCodeId: true },
      });
      if (!g) return null;

      let codeCipher: string | null = null;
      if (g.licenseCodeId) {
        const lc = await prisma.licenseCode.findUnique({ where: { id: g.licenseCodeId }, select: { codeCipher: true } });
        codeCipher = lc?.codeCipher ?? null;
      }
      return {
        customerId: g.customerId,
        kind: g.kind as LicenseForReveal['kind'],
        status: g.status as LicenseForReveal['status'],
        codeCipher,
      };
    },
    async logReveal(grantId: string) {
      await prisma.downloadAccess.create({ data: { grantId, geo: 'reveal' } });
    },
  };
}
