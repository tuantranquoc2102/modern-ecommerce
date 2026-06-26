import { createHmac } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { verifyStripeSignature } from './verify';

const SECRET = 'whsec_stripe_test';
const NOW = 1_700_000_000;

/** Build a valid Stripe-Signature header for a body, per Stripe's scheme. */
function stripeHeader(body: string, t = NOW, secret = SECRET): string {
  const sig = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return `t=${t},v1=${sig}`;
}

describe('verifyStripeSignature', () => {
  const body = JSON.stringify({ id: 'evt_1', type: 'payment_intent.succeeded' });

  it('accepts a correctly signed Stripe payload', () => {
    expect(verifyStripeSignature({ rawBody: body, signatureHeader: stripeHeader(body), signingSecret: SECRET, now: NOW }))
      .toEqual({ valid: true, reason: 'OK' });
  });

  it('rejects a tampered body', () => {
    const header = stripeHeader(body);
    const res = verifyStripeSignature({ rawBody: body + ' ', signatureHeader: header, signingSecret: SECRET, now: NOW });
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('INVALID_SIGNATURE');
  });

  it('rejects the wrong signing secret', () => {
    const header = stripeHeader(body, NOW, 'whsec_attacker');
    const res = verifyStripeSignature({ rawBody: body, signatureHeader: header, signingSecret: SECRET, now: NOW });
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('INVALID_SIGNATURE');
  });

  it('rejects a stale timestamp beyond tolerance (replay)', () => {
    const header = stripeHeader(body, NOW - 3600);
    const res = verifyStripeSignature({ rawBody: body, signatureHeader: header, signingSecret: SECRET, toleranceSec: 300, now: NOW });
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('TIMESTAMP_OUT_OF_TOLERANCE');
  });

  it('rejects a malformed header', () => {
    const res = verifyStripeSignature({ rawBody: body, signatureHeader: 'garbage', signingSecret: SECRET, now: NOW });
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('MALFORMED_HEADER');
  });

  it('accepts when ANY v1 signature matches (secret rotation)', () => {
    const good = createHmac('sha256', SECRET).update(`${NOW}.${body}`).digest('hex');
    const header = `t=${NOW},v1=${'0'.repeat(64)},v1=${good}`;
    expect(verifyStripeSignature({ rawBody: body, signatureHeader: header, signingSecret: SECRET, now: NOW }).valid).toBe(true);
  });
});
