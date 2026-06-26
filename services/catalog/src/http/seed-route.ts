// Admin endpoint to load license codes into a variant's vault.
//   POST /admin/variants/:variantId/license-codes   { codes: string[] }
// Admin-gated. Plaintext codes are accepted over TLS, encrypted server-side,
// and never persisted or echoed back — the response is a count-only report.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { VaultSeeder } from '../vault/seeder';

export interface SeedRouteDeps {
  seeder: VaultSeeder;
  /** Returns true if the request is an authorized catalog admin. */
  authorizeAdmin: (req: FastifyRequest) => boolean;
}

const MAX_BATCH = 10_000;

export async function registerSeedRoutes(app: FastifyInstance, deps: SeedRouteDeps) {
  app.post<{ Params: { variantId: string }; Body: { codes?: unknown } }>(
    '/admin/variants/:variantId/license-codes',
    async (req, reply) => {
      if (!deps.authorizeAdmin(req)) return reply.code(403).send({ error: 'forbidden' });

      const codes = req.body?.codes;
      if (!Array.isArray(codes) || codes.some((c) => typeof c !== 'string')) {
        return reply.code(400).send({ error: 'codes must be an array of strings' });
      }
      if (codes.length > MAX_BATCH) {
        return reply.code(413).send({ error: `batch exceeds ${MAX_BATCH}` });
      }

      const report = await deps.seeder.seed(req.params.variantId, codes as string[]);
      return reply.code(201).send(report); // counts only, no codes echoed
    },
  );
}
