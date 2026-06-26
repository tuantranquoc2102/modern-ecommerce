// Webhook signature verification (P6).
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface VerifyWebhookInput {
  /** Raw request bytes. Signature MUST be computed over raw body, pre-JSON-parse. */
  rawBody: Buffer | string;
  /** Hex-encoded HMAC-SHA256 from the provider header (e.g. X-Signature). */
  signatureHeader: string;
  /** Provider's shared secret. */
  secret: string;
  /** Unix seconds the provider stamped the request (replay protection). */
  timestamp?: number;
  /** Allowed clock skew. Default 300s. */
  toleranceSec?: number;
  /** Injectable clock (unix seconds) for deterministic tests. */
  now?: number;
}

export type VerifyReason =
  | 'OK'
  | 'INVALID_SIGNATURE'
  | 'MALFORMED_SIGNATURE'
  | 'TIMESTAMP_OUT_OF_TOLERANCE'
  | 'MISSING_INPUT';

export interface VerifyResult {
  valid: boolean;
  reason: VerifyReason;
}

/**
 * Verify an inbound payment webhook signature using HMAC-SHA256 with a
 * timing-safe comparison and (optional) timestamp skew enforcement.
 */
const HEX_SHA256 = /^[0-9a-f]{64}$/i;

export function verifyHmacSignature(input: VerifyWebhookInput): VerifyResult {
  const { rawBody, signatureHeader, secret, timestamp, toleranceSec = 300, now } = input;

  if (!signatureHeader || !secret || rawBody == null || rawBody.length === 0) {
    return { valid: false, reason: 'MISSING_INPUT' };
  }

  // Reject anything that isn't a hex SHA-256 digest before touching crypto,
  // so timingSafeEqual never sees mismatched buffer lengths.
  if (!HEX_SHA256.test(signatureHeader)) {
    return { valid: false, reason: 'MALFORMED_SIGNATURE' };
  }

  // Replay protection: enforce the timestamp window when provided.
  if (timestamp !== undefined) {
    const clock = now ?? Math.floor(Date.now() / 1000);
    if (Math.abs(clock - timestamp) > toleranceSec) {
      return { valid: false, reason: 'TIMESTAMP_OUT_OF_TOLERANCE' };
    }
  }

  const body = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  const expected = createHmac('sha256', secret).update(body).digest();
  const provided = Buffer.from(signatureHeader, 'hex');

  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
    return { valid: false, reason: 'INVALID_SIGNATURE' };
  }

  return { valid: true, reason: 'OK' };
}
