// Production SeedRepository — typed bulk insert with skipDuplicates, which
// compiles to INSERT ... ON CONFLICT DO NOTHING on (variantId, codeHash).
// Isolated runtime wiring; not tested (covered by the live DB suite).
import type { SeedRepository, SeedRow } from './seeder';

interface SeederPrisma {
  licenseCode: {
    createMany(args: {
      data: Array<{ variantId: string; codeCipher: string; codeHash: string; status: 'AVAILABLE' }>;
      skipDuplicates: boolean;
    }): Promise<{ count: number }>;
  };
}

export function createPrismaSeeder(prisma: SeederPrisma): SeedRepository {
  return {
    async insertCodes(variantId: string, rows: SeedRow[]): Promise<{ inserted: number }> {
      if (rows.length === 0) return { inserted: 0 };
      const { count } = await prisma.licenseCode.createMany({
        data: rows.map((r) => ({ variantId, codeCipher: r.codeCipher, codeHash: r.codeHash, status: 'AVAILABLE' as const })),
        skipDuplicates: true, // ON CONFLICT DO NOTHING → count = rows actually inserted
      });
      return { inserted: count };
    },
  };
}
