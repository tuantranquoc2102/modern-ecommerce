// Inbound payment webhook handler (P2 + P6).
// Verifies signature → enforces idempotency → emits ORDER.PAID exactly once.
import { verifyHmacSignature } from '../../../../packages/security/src/webhook';

export interface OrderPaidEvent {
  type: 'ORDER.PAID';
  eventId: string;
  occurredAt: string;
  orderId: string;
  paymentId: string;
  method: string;
}

/** Persistence seam: records processed events and detects replays. */
export interface IdempotencyStore {
  /** Returns true if (provider,eventId) was already processed. */
  seen(provider: string, eventId: string): Promise<boolean>;
  /** Marks (provider,eventId) processed. Must be called once per event. */
  mark(provider: string, eventId: string): Promise<void>;
}

/** Publishes domain events (in practice: write to OutboxEvent in the same txn). */
export interface EventPublisher {
  publish(event: OrderPaidEvent): Promise<void>;
}

export interface WebhookRequest {
  provider: string;
  secret: string;
  rawBody: Buffer | string;
  signatureHeader: string;
  timestamp?: number;
  now?: number;
}

export type WebhookOutcome =
  | { status: 'PROCESSED'; orderId: string }
  | { status: 'DUPLICATE' }
  | { status: 'REJECTED'; reason: string };

/**
 * Provider-agnostic, already-verified event. Each gateway's adapter normalizes
 * its native payload into this shape before reaching the shared core.
 */
export interface NormalizedEvent {
  providerEventId: string;
  orderId: string;
  paymentId: string;
  /** True only for terminal payment-success events that should trigger fulfillment. */
  isPaymentSuccess: boolean;
}

/**
 * Shared core (P2 + P6): dedupe on (provider, eventId), emit ORDER.PAID exactly
 * once for a success event, then mark processed. Signature MUST already be
 * verified by the caller. Reused by every provider adapter.
 */
export async function processNormalizedEvent(
  provider: string,
  ev: NormalizedEvent,
  store: IdempotencyStore,
  publisher: EventPublisher,
  occurredAtIso: string,
): Promise<WebhookOutcome> {
  if (await store.seen(provider, ev.providerEventId)) {
    return { status: 'DUPLICATE' };
  }

  if (ev.isPaymentSuccess) {
    await publisher.publish({
      type: 'ORDER.PAID',
      eventId: ev.providerEventId,
      occurredAt: occurredAtIso,
      orderId: ev.orderId,
      paymentId: ev.paymentId,
      method: provider,
    });
  }

  await store.mark(provider, ev.providerEventId);
  return { status: 'PROCESSED', orderId: ev.orderId };
}

/**
 * Generic webhook handler (used by simple providers whose payload already
 * matches the canonical shape and who sign the raw body with plain HMAC).
 */
export async function handlePaymentWebhook(
  req: WebhookRequest,
  store: IdempotencyStore,
  publisher: EventPublisher,
): Promise<WebhookOutcome> {
  const verdict = verifyHmacSignature({
    rawBody: req.rawBody,
    signatureHeader: req.signatureHeader,
    secret: req.secret,
    timestamp: req.timestamp,
    now: req.now,
  });
  if (!verdict.valid) {
    return { status: 'REJECTED', reason: verdict.reason };
  }

  let json: Record<string, unknown>;
  try {
    const body = typeof req.rawBody === 'string' ? req.rawBody : req.rawBody.toString('utf8');
    json = JSON.parse(body);
  } catch {
    return { status: 'REJECTED', reason: 'MALFORMED_PAYLOAD' };
  }
  if (!json.providerEventId || !json.orderId || !json.paymentId) {
    return { status: 'REJECTED', reason: 'MALFORMED_PAYLOAD' };
  }

  const occurredAt = new Date(req.now ? req.now * 1000 : Date.now()).toISOString();
  return processNormalizedEvent(
    req.provider,
    {
      providerEventId: String(json.providerEventId),
      orderId: String(json.orderId),
      paymentId: String(json.paymentId),
      isPaymentSuccess: json.eventType === 'payment.succeeded' || json.eventType === 'ORDER.PAID',
    },
    store,
    publisher,
    occurredAt,
  );
}
