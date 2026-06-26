// PayPal webhook ingestion. PayPal signs with a cert chain, NOT an HMAC — the
// canonical verification is to POST the transmission headers + raw event back to
// PayPal's verify-webhook-signature API. That is abstracted behind a verifier
// port (production impl below; tests inject a fake).
import {
  processNormalizedEvent,
  type EventPublisher,
  type IdempotencyStore,
  type NormalizedEvent,
  type WebhookOutcome,
} from '../../webhooks/handler';
import { persistWebhook, type PrismaClientLike } from '../../persistence/prisma-webhook';
import type { HttpTransport } from './client';

const PROVIDER = 'PAYPAL';
const SUCCESS_TYPES = new Set(['PAYMENT.CAPTURE.COMPLETED']);

export interface PayPalWebhookVerifier {
  /** True iff PayPal confirms the transmission is authentic. */
  verify(input: { headers: Record<string, string | undefined>; rawBody: string }): Promise<boolean>;
}

export interface PayPalWebhookRequest {
  headers: Record<string, string | undefined>;
  rawBody: Buffer | string;
  now?: number;
}

interface PayPalEvent {
  id?: string;
  event_type?: string;
  resource?: { id?: string; custom_id?: string };
}

type ParseResult =
  | { ok: true; ev: NormalizedEvent; eventType: string; payload: unknown; occurredAtIso: string }
  | { ok: false; outcome: WebhookOutcome };

async function verifyAndParse(req: PayPalWebhookRequest, verifier: PayPalWebhookVerifier): Promise<ParseResult> {
  const body = typeof req.rawBody === 'string' ? req.rawBody : req.rawBody.toString('utf8');

  const ok = await verifier.verify({ headers: req.headers, rawBody: body });
  if (!ok) return { ok: false, outcome: { status: 'REJECTED', reason: 'INVALID_SIGNATURE' } };

  let event: PayPalEvent;
  try {
    event = JSON.parse(body);
  } catch {
    return { ok: false, outcome: { status: 'REJECTED', reason: 'MALFORMED_PAYLOAD' } };
  }

  const isSuccess = !!event.event_type && SUCCESS_TYPES.has(event.event_type);
  const orderId = event.resource?.custom_id ?? '';
  const paymentId = event.resource?.id ?? '';
  if (!event.id || !event.event_type) return { ok: false, outcome: { status: 'REJECTED', reason: 'MALFORMED_PAYLOAD' } };
  if (isSuccess && (!orderId || !paymentId)) {
    return { ok: false, outcome: { status: 'REJECTED', reason: 'MALFORMED_PAYLOAD' } };
  }

  return {
    ok: true,
    eventType: event.event_type,
    payload: event,
    occurredAtIso: new Date(req.now ? req.now * 1000 : Date.now()).toISOString(),
    ev: { providerEventId: event.id, orderId, paymentId, isPaymentSuccess: isSuccess },
  };
}

export async function handlePayPalWebhook(
  req: PayPalWebhookRequest,
  verifier: PayPalWebhookVerifier,
  store: IdempotencyStore,
  publisher: EventPublisher,
): Promise<WebhookOutcome> {
  const parsed = await verifyAndParse(req, verifier);
  if (!parsed.ok) return parsed.outcome;
  return processNormalizedEvent(PROVIDER, parsed.ev, store, publisher, parsed.occurredAtIso);
}

export async function handlePayPalWebhookPersisted(
  req: PayPalWebhookRequest,
  verifier: PayPalWebhookVerifier,
  prisma: PrismaClientLike,
): Promise<WebhookOutcome> {
  const parsed = await verifyAndParse(req, verifier);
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

// ── Production verifier — calls PayPal's verify-webhook-signature API ─────────
export function createPayPalWebhookVerifier(
  transport: HttpTransport,
  opts: { accessTokenProvider: () => Promise<string>; webhookId: string; baseUrl?: string },
): PayPalWebhookVerifier {
  const base = opts.baseUrl ?? 'https://api-m.paypal.com';
  return {
    async verify({ headers, rawBody }) {
      const token = await opts.accessTokenProvider();
      const res = await transport.post(`${base}/v1/notifications/verify-webhook-signature`, {
        headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: {
          auth_algo: headers['paypal-auth-algo'],
          cert_url: headers['paypal-cert-url'],
          transmission_id: headers['paypal-transmission-id'],
          transmission_sig: headers['paypal-transmission-sig'],
          transmission_time: headers['paypal-transmission-time'],
          webhook_id: opts.webhookId,
          webhook_event: JSON.parse(rawBody),
        },
      });
      return (res.body as { verification_status?: string })?.verification_status === 'SUCCESS';
    },
  };
}
