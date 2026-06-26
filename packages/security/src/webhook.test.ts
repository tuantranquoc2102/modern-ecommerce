import { createHmac } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { verifyHmacSignature } from './webhook';

const SECRET = 'whsec_test_0123456789';
const NOW = 1_700_000_000; // fixed clock

function sign(body: string, secret = SECRET): string {
  return createHmac('sha256', secret).update(body).digest('hex');
}

describe('verifyHmacSignature (HMAC-SHA256 webhook verification)', () => {
  it('accepts a correctly signed payload', () => {
    const body = JSON.stringify({ type: 'ORDER.PAID', orderId: 'o1' });
    const result = verifyHmacSignature({
      rawBody: body,
      signatureHeader: sign(body),
      secret: SECRET,
      timestamp: NOW,
      now: NOW,
    });
    expect(result).toEqual({ valid: true, reason: 'OK' });
  });

  it('rejects a tampered body (signature no longer matches)', () => {
    const body = JSON.stringify({ amountMinor: 1000 });
    const tampered = JSON.stringify({ amountMinor: 999999 });
    const result = verifyHmacSignature({
      rawBody: tampered,
      signatureHeader: sign(body),
      secret: SECRET,
      timestamp: NOW,
      now: NOW,
    });
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('INVALID_SIGNATURE');
  });

  it('rejects when signed with the wrong secret', () => {
    const body = '{"x":1}';
    const result = verifyHmacSignature({
      rawBody: body,
      signatureHeader: sign(body, 'attacker_secret'),
      secret: SECRET,
      timestamp: NOW,
      now: NOW,
    });
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('INVALID_SIGNATURE');
  });

  it('verifies identically whether rawBody is a string or a Buffer', () => {
    const body = '{"a":"b"}';
    const sig = sign(body);
    const asString = verifyHmacSignature({ rawBody: body, signatureHeader: sig, secret: SECRET, now: NOW, timestamp: NOW });
    const asBuffer = verifyHmacSignature({ rawBody: Buffer.from(body), signatureHeader: sig, secret: SECRET, now: NOW, timestamp: NOW });
    expect(asString.valid).toBe(true);
    expect(asBuffer.valid).toBe(true);
  });

  it('rejects a malformed (non-hex / wrong-length) signature WITHOUT throwing', () => {
    const body = '{}';
    const result = verifyHmacSignature({
      rawBody: body,
      signatureHeader: 'not-a-real-signature',
      secret: SECRET,
      timestamp: NOW,
      now: NOW,
    });
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('MALFORMED_SIGNATURE');
  });

  it('rejects when timestamp skew exceeds tolerance (replay protection)', () => {
    const body = '{"e":1}';
    const result = verifyHmacSignature({
      rawBody: body,
      signatureHeader: sign(body),
      secret: SECRET,
      timestamp: NOW - 3600, // 1h old
      toleranceSec: 300,
      now: NOW,
    });
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('TIMESTAMP_OUT_OF_TOLERANCE');
  });

  it('accepts when timestamp is within tolerance', () => {
    const body = '{"e":2}';
    const result = verifyHmacSignature({
      rawBody: body,
      signatureHeader: sign(body),
      secret: SECRET,
      timestamp: NOW - 120,
      toleranceSec: 300,
      now: NOW,
    });
    expect(result.valid).toBe(true);
  });

  it('flags missing required input', () => {
    const result = verifyHmacSignature({
      rawBody: '',
      signatureHeader: '',
      secret: SECRET,
      now: NOW,
    });
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('MISSING_INPUT');
  });
});
