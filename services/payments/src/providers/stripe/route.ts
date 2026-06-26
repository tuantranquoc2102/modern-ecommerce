// Fastify wiring for Stripe: intent creation + webhook receiver.
// CRITICAL: the webhook route captures the RAW body, because Stripe's signature
// is computed over exact bytes — any re-serialization breaks verification.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { StripeProvider } from './provider';
import { handleStripeWebhook, handleStripeWebhookPersisted } from './webhook';
import type { EventPublisher, IdempotencyStore, WebhookOutcome } from '../../webhooks/handler';
import type { PrismaClientLike } from '../../persistence/prisma-webhook';

export interface StripeRouteDeps {
  provider: StripeProvider;
  signingSecret: string; // whsec_…
  /** Production: persist atomically (dedupe + outbox + audit) via Prisma. */
  prisma?: PrismaClientLike;
  /** Tests/alternate: pluggable in-memory store + publisher. */
  store?: IdempotencyStore;
  publisher?: EventPublisher;
}

export async function registerStripeRoutes(app: FastifyInstance, deps: StripeRouteDeps) {
  // Capture raw body ONLY for the Stripe webhook path so signatures verify.
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer' },
    (req: FastifyRequest, body: Buffer, done) => {
      (req as FastifyRequest & { rawBody?: Buffer }).rawBody = body;
      try {
        done(null, body.length ? JSON.parse(body.toString('utf8')) : {});
      } catch (err) {
        done(err as Error, undefined);
      }
    },
  );

  // Create a PaymentIntent → returns client_secret for Stripe.js / Elements.
  app.post('/payments/stripe/intents', async (req, reply) => {
    const body = req.body as {
      orderId: string;
      amountMinor: number;
      currency: 'USD' | 'VND';
      customer: { email: string; phone?: string };
      returnUrl: string;
    };
    const result = await deps.provider.createIntent(body);
    return reply.code(201).send(result);
  });

  // Webhook receiver — verify + idempotent emit of ORDER.PAID.
  app.post('/payments/stripe/webhook', async (req, reply) => {
    const rawBody = (req as FastifyRequest & { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0);
    const signatureHeader = req.headers['stripe-signature'];
    if (typeof signatureHeader !== 'string') {
      return reply.code(400).send({ error: 'missing signature' });
    }

    const req2 = { rawBody, signatureHeader, signingSecret: deps.signingSecret };
    let outcome: WebhookOutcome;
    if (deps.prisma) {
      outcome = await handleStripeWebhookPersisted(req2, deps.prisma);
    } else if (deps.store && deps.publisher) {
      outcome = await handleStripeWebhook(req2, deps.store, deps.publisher);
    } else {
      return reply.code(500).send({ error: 'no webhook sink configured' });
    }

    switch (outcome.status) {
      case 'PROCESSED':
      case 'DUPLICATE':
        // 2xx so Stripe stops retrying; duplicates are a no-op by design.
        return reply.code(200).send({ received: true });
      case 'REJECTED':
        return reply.code(400).send({ error: outcome.reason });
    }
  });
}
