import { describe, it, expect, vi } from 'vitest';
import { availableMethods, methodById } from './methods';
import { createPaymentIntent, type CreateIntentBody } from './api';

describe('availableMethods (currency-gated)', () => {
  it('offers Stripe + PayPal for USD (international)', () => {
    expect(availableMethods('USD').map((m) => m.id)).toEqual(['STRIPE', 'PAYPAL']);
  });
  it('offers MoMo + VietQR for VND (domestic)', () => {
    expect(availableMethods('VND').map((m) => m.id)).toEqual(['MOMO', 'VIETQR']);
  });
  it('exposes MoMo sub-channels but not for the others', () => {
    expect(methodById('MOMO').channels).toEqual(['APP', 'QR', 'WEB']);
    expect(methodById('STRIPE').channels).toBeUndefined();
  });
});

describe('createPaymentIntent', () => {
  const body: CreateIntentBody = { orderId: 'o1', amountMinor: 1000, currency: 'USD', customer: { email: 'a@b.c' }, returnUrl: 'https://ret' };

  it('POSTs to the method-specific endpoint and returns the discriminated action', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ paymentId: 'pi', method: 'STRIPE', action: { kind: 'CLIENT_SECRET', clientSecret: 'cs' } }) });
    const result = await createPaymentIntent(methodById('STRIPE'), body, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledWith('/payments/stripe/intents', expect.objectContaining({ method: 'POST' }));
    expect(result.action).toEqual({ kind: 'CLIENT_SECRET', clientSecret: 'cs' });
  });

  it('forwards the MoMo channel in the body', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ paymentId: 'p', method: 'MOMO', action: { kind: 'QR', payload: 'q', expiresAt: 'x' } }) });
    await createPaymentIntent(methodById('MOMO'), { ...body, currency: 'VND', channel: 'QR' }, fetchImpl);
    const sentBody = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(sentBody.channel).toBe('QR');
    expect(fetchImpl.mock.calls[0][0]).toBe('/payments/momo/intents');
  });

  it('throws on a non-OK response', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 502, json: async () => ({}) });
    await expect(createPaymentIntent(methodById('PAYPAL'), body, fetchImpl)).rejects.toThrow(/502/);
  });
});
