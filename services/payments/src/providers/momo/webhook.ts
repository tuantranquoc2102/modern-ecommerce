// MoMo IPN ingestion: verify (reconstructed-field HMAC) → normalize → shared
// core. transId is the idempotency key; resultCode 0 means paid.
import {
  processNormalizedEvent,
  type EventPublisher,
  type IdempotencyStore,
  type NormalizedEvent,
  type WebhookOutcome,
} from '../../webhooks/handler';
import { persistWebhook, type PrismaClientLike } from '../../persistence/prisma-webhook';
import { verifyIpnSignature, type MomoIpnFields } from './signature';

const PROVIDER = 'MOMO';

export interface MomoWebhookRequest {
  payload: MomoIpnFields & { signature?: string }; // already JSON-parsed
  accessKey: string;
  secretKey: string;
  nowMs?: () => number;
}

type ParseResult =
  | { ok: true; ev: NormalizedEvent; eventType: string; payload: unknown; occurredAtIso: string }
  | { ok: false; outcome: WebhookOutcome };

function verifyAndParse(req: MomoWebhookRequest): ParseResult {
  const verdict = verifyIpnSignature(req.payload, req.accessKey, req.secretKey);
  if (!verdict.valid) return { ok: false, outcome: { status: 'REJECTED', reason: verdict.reason } };

  const { orderId, transId, resultCode } = req.payload;
  if (!orderId || transId === undefined || resultCode === undefined) {
    return { ok: false, outcome: { status: 'REJECTED', reason: 'MALFORMED_PAYLOAD' } };
  }

  const now = req.nowMs ? req.nowMs() : Date.now();
  return {
    ok: true,
    eventType: `momo.resultCode.${resultCode}`,
    payload: req.payload,
    occurredAtIso: new Date(now).toISOString(),
    ev: {
      providerEventId: String(transId), // MoMo transaction id → idempotency key
      orderId: String(orderId),
      paymentId: String(transId),
      isPaymentSuccess: Number(resultCode) === 0,
    },
  };
}

/** In-memory path (pluggable store/publisher) — used in unit tests. */
export async function handleMomoWebhook(
  req: MomoWebhookRequest,
  store: IdempotencyStore,
  publisher: EventPublisher,
): Promise<WebhookOutcome> {
  const parsed = verifyAndParse(req);
  if (!parsed.ok) return parsed.outcome;
  return processNormalizedEvent(PROVIDER, parsed.ev, store, publisher, parsed.occurredAtIso);
}

/** Persisted path: verify → atomic (dedupe + outbox emit + audit) via Prisma. */
export async function handleMomoWebhookPersisted(
  req: MomoWebhookRequest,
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
