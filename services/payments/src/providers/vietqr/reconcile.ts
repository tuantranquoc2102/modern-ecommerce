// VietQR reconciliation. There is no gateway callback; payment is confirmed by
// a bank CREDIT notification matched to the order via the embedded reference and
// the EXACT amount. The notification is HMAC-SHA256 signed (raw body) and is
// idempotent on the bank transaction id.
import {
  processNormalizedEvent,
  type EventPublisher,
  type IdempotencyStore,
  type NormalizedEvent,
  type WebhookOutcome,
} from '../../webhooks/handler';
import { persistWebhook, type PrismaClientLike } from '../../persistence/prisma-webhook';
import { verifyHmacSignature } from '../../../../../packages/security/src/webhook';

const PROVIDER = 'VIETQR';

/** Looks up what the order is supposed to cost, to reject mismatched credits. */
export interface AmountVerifier {
  getExpectedAmountMinor(orderId: string): Promise<number | null>;
}

export interface BankWebhookRequest {
  rawBody: Buffer | string;
  signatureHeader: string;
  secret: string;
  timestamp?: number;
  now?: number;
}

interface BankCredit {
  bankTxnId: string; // unique per bank transaction → idempotency key
  reference: string; // order id parsed from the transfer description
  amountMinor: number;
}

type ParseResult =
  | { ok: true; credit: BankCredit; rawPayload: unknown; occurredAtIso: string }
  | { ok: false; outcome: WebhookOutcome };

async function verifyParseAndMatch(req: BankWebhookRequest, verifier: AmountVerifier): Promise<ParseResult> {
  const verdict = verifyHmacSignature({
    rawBody: req.rawBody,
    signatureHeader: req.signatureHeader,
    secret: req.secret,
    timestamp: req.timestamp,
    now: req.now,
  });
  if (!verdict.valid) return { ok: false, outcome: { status: 'REJECTED', reason: verdict.reason } };

  let json: BankCredit;
  try {
    const body = typeof req.rawBody === 'string' ? req.rawBody : req.rawBody.toString('utf8');
    json = JSON.parse(body);
  } catch {
    return { ok: false, outcome: { status: 'REJECTED', reason: 'MALFORMED_PAYLOAD' } };
  }
  if (!json.bankTxnId || !json.reference || typeof json.amountMinor !== 'number') {
    return { ok: false, outcome: { status: 'REJECTED', reason: 'MALFORMED_PAYLOAD' } };
  }

  // The credit must match the order's expected amount EXACTLY — an arbitrary or
  // partial transfer with a guessed reference must never confirm an order.
  const expected = await verifier.getExpectedAmountMinor(json.reference);
  if (expected === null) return { ok: false, outcome: { status: 'REJECTED', reason: 'UNKNOWN_ORDER' } };
  if (expected !== json.amountMinor) return { ok: false, outcome: { status: 'REJECTED', reason: 'AMOUNT_MISMATCH' } };

  return {
    ok: true,
    credit: json,
    rawPayload: json,
    occurredAtIso: new Date(req.now ? req.now * 1000 : Date.now()).toISOString(),
  };
}

function toEvent(credit: BankCredit): NormalizedEvent {
  return {
    providerEventId: credit.bankTxnId, // dedupe on the bank txn id
    orderId: credit.reference,
    paymentId: credit.bankTxnId,
    isPaymentSuccess: true, // a credit notification IS the payment
  };
}

/** In-memory path (pluggable store/publisher) — used in unit tests. */
export async function handleVietQrBankWebhook(
  req: BankWebhookRequest,
  verifier: AmountVerifier,
  store: IdempotencyStore,
  publisher: EventPublisher,
): Promise<WebhookOutcome> {
  const parsed = await verifyParseAndMatch(req, verifier);
  if (!parsed.ok) return parsed.outcome;
  return processNormalizedEvent(PROVIDER, toEvent(parsed.credit), store, publisher, parsed.occurredAtIso);
}

/** Persisted path: verify+match → atomic (dedupe + outbox + audit) via Prisma. */
export async function handleVietQrBankWebhookPersisted(
  req: BankWebhookRequest,
  verifier: AmountVerifier,
  prisma: PrismaClientLike,
): Promise<WebhookOutcome> {
  const parsed = await verifyParseAndMatch(req, verifier);
  if (!parsed.ok) return parsed.outcome;
  return persistWebhook(prisma, {
    provider: PROVIDER,
    ev: toEvent(parsed.credit),
    eventType: 'bank.credit',
    payload: parsed.rawPayload,
    signatureValid: true,
    occurredAtIso: parsed.occurredAtIso,
  });
}
