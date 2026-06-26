// Stripe webhook signature verification — implements Stripe's actual scheme,
// which differs from a plain body HMAC:
//   Stripe-Signature: t=<unix>,v1=<hex>[,v1=<hex>...]
//   signed_payload   = `${t}.${rawBody}`
//   expected         = HMAC-SHA256(signed_payload, signing_secret)  (hex)
// Verified over RAW bytes, timing-safe, with a replay tolerance window.
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface StripeVerifyInput {
  rawBody: Buffer | string;
  signatureHeader: string; // value of the Stripe-Signature header
  signingSecret: string; // whsec_...
  toleranceSec?: number; // default 300
  now?: number; // injectable clock (unix seconds)
}

export type StripeVerifyReason =
  | 'OK'
  | 'MISSING_INPUT'
  | 'MALFORMED_HEADER'
  | 'TIMESTAMP_OUT_OF_TOLERANCE'
  | 'INVALID_SIGNATURE';

export interface StripeVerifyResult {
  valid: boolean;
  reason: StripeVerifyReason;
}

function parseHeader(header: string): { t?: string; v1: string[] } {
  const out: { t?: string; v1: string[] } = { v1: [] };
  for (const part of header.split(',')) {
    const [k, v] = part.split('=');
    if (k === 't') out.t = v;
    else if (k === 'v1' && v) out.v1.push(v);
  }
  return out;
}

export function verifyStripeSignature(input: StripeVerifyInput): StripeVerifyResult {
  const { rawBody, signatureHeader, signingSecret, toleranceSec = 300, now } = input;
  if (!rawBody || !signatureHeader || !signingSecret) {
    return { valid: false, reason: 'MISSING_INPUT' };
  }

  const { t, v1 } = parseHeader(signatureHeader);
  if (!t || v1.length === 0 || !/^\d+$/.test(t)) {
    return { valid: false, reason: 'MALFORMED_HEADER' };
  }

  const clock = now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(clock - Number(t)) > toleranceSec) {
    return { valid: false, reason: 'TIMESTAMP_OUT_OF_TOLERANCE' };
  }

  const body = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  const expected = createHmac('sha256', signingSecret).update(`${t}.${body}`).digest();

  // Stripe may send multiple v1 signatures during secret rotation; accept any match.
  const matched = v1.some((candidate) => {
    if (!/^[0-9a-f]+$/i.test(candidate)) return false;
    const buf = Buffer.from(candidate, 'hex');
    return buf.length === expected.length && timingSafeEqual(buf, expected);
  });

  return matched ? { valid: true, reason: 'OK' } : { valid: false, reason: 'INVALID_SIGNATURE' };
}
