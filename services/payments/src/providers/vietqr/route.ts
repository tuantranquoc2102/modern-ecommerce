// Fastify wiring for VietQR: QR creation + bank credit reconciliation webhook.
// The bank webhook is HMAC-signed over raw bytes, so it captures the raw body.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { VietQrProvider } from './provider';
import { handleVietQrBankWebhook, handleVietQrBankWebhookPersisted, type AmountVerifier } from './reconcile';
import type { EventPublisher, IdempotencyStore, WebhookOutcome } from '../../webhooks/handler';
import type { PrismaClientLike } from '../../persistence/prisma-webhook';

export interface VietQrRouteDeps {
  provider: VietQrProvider;
  verifier: AmountVerifier;
  webhookSecret: string; // HMAC secret for the bank notification
  prisma?: PrismaClientLike;
  store?: IdempotencyStore;
  publisher?: EventPublisher;
}

export async function registerVietQrRoutes(app: FastifyInstance, deps: VietQrRouteDeps) {
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req: FastifyRequest, body: Buffer, done) => {
    (req as FastifyRequest & { rawBody?: Buffer }).rawBody = body;
    try {
      done(null, body.length ? JSON.parse(body.toString('utf8')) : {});
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  app.post('/payments/vietqr/intents', async (req, reply) => {
    const result = await deps.provider.createIntent(req.body as Parameters<VietQrProvider['createIntent']>[0]);
    return reply.code(201).send(result);
  });

  app.post('/payments/vietqr/bank-webhook', async (req, reply) => {
    const rawBody = (req as FastifyRequest & { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0);
    const signatureHeader = req.headers['x-signature'];
    if (typeof signatureHeader !== 'string') return reply.code(400).send({ error: 'missing signature' });

    const webReq = { rawBody, signatureHeader, secret: deps.webhookSecret };
    let outcome: WebhookOutcome;
    if (deps.prisma) {
      outcome = await handleVietQrBankWebhookPersisted(webReq, deps.verifier, deps.prisma);
    } else if (deps.store && deps.publisher) {
      outcome = await handleVietQrBankWebhook(webReq, deps.verifier, deps.store, deps.publisher);
    } else {
      return reply.code(500).send({ error: 'no webhook sink configured' });
    }

    if (outcome.status === 'REJECTED') return reply.code(400).send({ error: outcome.reason });
    return reply.code(200).send({ received: true });
  });
}
