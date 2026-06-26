// Stripe webhook ingestion: verify (Stripe scheme) → normalize → shared core.
import {
  processNormalizedEvent,
  type EventPublisher,
  type IdempotencyStore,
  type NormalizedEvent,
  type WebhookOutcome,
} from '../../webhooks/handler';
import { persistWebhook, type PrismaClientLike } from '../../persistence/prisma-webhook';
import { verifyStripeSignature } from './verify';

const PROVIDER = 'STRIPE';

// Stripe event types we act on. payment_intent.succeeded is the canonical "paid".
const SUCCESS_TYPES = new Set(['payment_intent.succeeded', 'checkout.session.completed']);

export interface StripeWebhookRequest {
  rawBody: Buffer | string;
  signatureHeader: string; // Stripe-Signature header
  signingSecret: string;
  now?: number;
  toleranceSec?: number;
}

interface StripeEvent {
  id: string;
  type: string;
  data: { object: { id?: string; metadata?: Record<string, string> } };
}

type ParseResult =
  | { ok: true; ev: NormalizedEvent; eventType: string; payload: unknown; occurredAtIso: string }
  | { ok: false; outcome: WebhookOutcome };

/** Verify the Stripe signature and normalize the event. Shared by both paths. */
function verifyAndParse(req: StripeWebhookRequest): ParseResult {
  const verdict = verifyStripeSignature({
    rawBody: req.rawBody,
    signatureHeader: req.signatureHeader,
    signingSecret: req.signingSecret,
    now: req.now,
    toleranceSec: req.toleranceSec,
  });
  if (!verdict.valid) {
    return { ok: false, outcome: { status: 'REJECTED', reason: verdict.reason } };
  }

  let event: StripeEvent;
  let body: string;
  try {
    body = typeof req.rawBody === 'string' ? req.rawBody : req.rawBody.toString('utf8');
    event = JSON.parse(body);
  } catch {
    return { ok: false, outcome: { status: 'REJECTED', reason: 'MALFORMED_PAYLOAD' } };
  }

  const orderId = event.data?.object?.metadata?.orderId;
  const paymentId = event.data?.object?.id;
  if (!event.id || !event.type || !orderId || !paymentId) {
    return { ok: false, outcome: { status: 'REJECTED', reason: 'MALFORMED_PAYLOAD' } };
  }

  return {
    ok: true,
    eventType: event.type,
    payload: event,
    occurredAtIso: new Date(req.now ? req.now * 1000 : Date.now()).toISOString(),
    ev: {
      providerEventId: event.id, // Stripe's evt_… → idempotency key
      orderId,
      paymentId,
      isPaymentSuccess: SUCCESS_TYPES.has(event.type),
    },
  };
}

/** In-memory path (pluggable store/publisher) — used in unit tests. */
export async function handleStripeWebhook(
  req: StripeWebhookRequest,
  store: IdempotencyStore,
  publisher: EventPublisher,
): Promise<WebhookOutcome> {
  const parsed = verifyAndParse(req);
  if (!parsed.ok) return parsed.outcome;
  return processNormalizedEvent(PROVIDER, parsed.ev, store, publisher, parsed.occurredAtIso);
}

/** Persisted path: verify → atomic (dedupe + outbox emit + audit row) via Prisma. */
export async function handleStripeWebhookPersisted(
  req: StripeWebhookRequest,
  prisma: PrismaClientLike,
): Promise<WebhookOutcome> {
  const parsed = verifyAndParse(req);
  if (!parsed.ok) return parsed.outcome;
  return persistWebhook(prisma, {
    provider: PROVIDER,
    ev: parsed.ev,
    eventType: parsed.eventType,
    payload: parsed.payload,
    signatureValid: true,
    occurredAtIso: parsed.occurredAtIso,
  });
}
