// Fastify wiring for PayPal: create order + webhook receiver.
// The webhook captures the RAW body because PayPal's verify-signature API must
// receive the exact transmitted event.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { PayPalProvider } from './provider';
import { handlePayPalWebhook, handlePayPalWebhookPersisted, type PayPalWebhookVerifier } from './webhook';
import type { EventPublisher, IdempotencyStore, WebhookOutcome } from '../../webhooks/handler';
import type { PrismaClientLike } from '../../persistence/prisma-webhook';

export interface PayPalRouteDeps {
  provider: PayPalProvider;
  verifier: PayPalWebhookVerifier;
  prisma?: PrismaClientLike;
  store?: IdempotencyStore;
  publisher?: EventPublisher;
}

export async function registerPayPalRoutes(app: FastifyInstance, deps: PayPalRouteDeps) {
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req: FastifyRequest, body: Buffer, done) => {
    (req as FastifyRequest & { rawBody?: Buffer }).rawBody = body;
    try {
      done(null, body.length ? JSON.parse(body.toString('utf8')) : {});
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  app.post('/payments/paypal/orders', async (req, reply) => {
    const result = await deps.provider.createIntent(req.body as Parameters<PayPalProvider['createIntent']>[0]);
    return reply.code(201).send(result);
  });

  app.post('/payments/paypal/webhook', async (req, reply) => {
    const rawBody = (req as FastifyRequest & { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0);
    const headers = req.headers as Record<string, string | undefined>;
    const webReq = { headers, rawBody };

    let outcome: WebhookOutcome;
    if (deps.prisma) {
      outcome = await handlePayPalWebhookPersisted(webReq, deps.verifier, deps.prisma);
    } else if (deps.store && deps.publisher) {
      outcome = await handlePayPalWebhook(webReq, deps.verifier, deps.store, deps.publisher);
    } else {
      return reply.code(500).send({ error: 'no webhook sink configured' });
    }

    if (outcome.status === 'REJECTED') return reply.code(400).send({ error: outcome.reason });
    return reply.code(200).send({ received: true });
  });
}
