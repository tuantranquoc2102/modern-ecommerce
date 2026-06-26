// HTTP wiring for the license-code reveal endpoint.
//   GET /assets/grants/:grantId/license
// Auth-gated: the caller's customer id is resolved by the injected authenticator
// (in prod, from the BFF session/JWT). Reasons map to status codes; NOT_FOUND is
// returned for both missing and not-owned grants (no enumeration).
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { RevealService } from '../vault/reveal';

export interface RevealRouteDeps {
  service: RevealService;
  /** Resolve the authenticated customer id, or null if unauthenticated. */
  authenticate: (req: FastifyRequest) => string | null;
}

export async function registerRevealRoutes(app: FastifyInstance, deps: RevealRouteDeps) {
  app.get<{ Params: { grantId: string } }>(
    '/assets/grants/:grantId/license',
    async (req, reply) => {
      const customerId = deps.authenticate(req);
      if (!customerId) return reply.code(401).send({ error: 'unauthenticated' });

      const result = await deps.service.reveal(req.params.grantId, customerId);
      if (result.ok) {
        // Discourage caching of a secret in shared proxies / browser history.
        reply.header('Cache-Control', 'no-store');
        return reply.code(200).send({ code: result.code });
      }
      switch (result.reason) {
        case 'NOT_FOUND':
          return reply.code(404).send({ error: 'not found' });
        case 'NOT_A_LICENSE':
          return reply.code(409).send({ error: 'grant is not a license code' });
        case 'REVOKED':
          return reply.code(410).send({ error: 'license revoked' });
      }
    },
  );
}
