// Fastify wiring for MoMo: intent creation + IPN receiver.
// MoMo signs reconstructed fields (not raw bytes), so standard JSON parsing is
// fine — no raw-body parser needed (unlike Stripe).
import type { FastifyInstance } from 'fastify';
import { MomoProvider } from './provider';
import { handleMomoWebhook, handleMomoWebhookPersisted } from './webhook';
import type { MomoIpnFields } from './signature';
import type { EventPublisher, IdempotencyStore, WebhookOutcome } from '../../webhooks/handler';
import type { PrismaClientLike } from '../../persistence/prisma-webhook';

export interface MomoRouteDeps {
  provider: MomoProvider;
  accessKey: string;
  secretKey: string;
  prisma?: PrismaClientLike;
  store?: IdempotencyStore;
  publisher?: EventPublisher;
}

export async function registerMomoRoutes(app: FastifyInstance, deps: MomoRouteDeps) {
  app.post('/payments/momo/intents', async (req, reply) => {
    const body = req.body as {
      orderId: string;
      amountMinor: number;
      currency: 'VND';
      customer: { email: string; phone?: string };
      returnUrl: string;
      channel?: 'APP' | 'QR' | 'WEB';
    };
    const result = await deps.provider.createIntent(body);
    return reply.code(201).send(result);
  });

  app.post('/payments/momo/ipn', async (req, reply) => {
    const payload = req.body as MomoIpnFields & { signature?: string };
    const webReq = { payload, accessKey: deps.accessKey, secretKey: deps.secretKey };

    let outcome: WebhookOutcome;
    if (deps.prisma) {
      outcome = await handleMomoWebhookPersisted(webReq, deps.prisma);
    } else if (deps.store && deps.publisher) {
      outcome = await handleMomoWebhook(webReq, deps.store, deps.publisher);
    } else {
      return reply.code(500).send({ error: 'no webhook sink configured' });
    }

    // MoMo expects 204 No Content to acknowledge; a bad signature gets 400.
    if (outcome.status === 'REJECTED') return reply.code(400).send({ error: outcome.reason });
    return reply.code(204).send();
  });
}
