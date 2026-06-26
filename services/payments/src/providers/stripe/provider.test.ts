import { describe, it, expect, vi } from 'vitest';
import { StripeProvider, type StripePaymentIntentsPort } from './provider';

describe('StripeProvider.createIntent', () => {
  it('creates a PaymentIntent and returns a CLIENT_SECRET action', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'pi_123', client_secret: 'pi_123_secret_abc' });
    const provider = new StripeProvider({ create } as unknown as StripePaymentIntentsPort);

    const result = await provider.createIntent({
      orderId: 'order_42',
      amountMinor: 2500,
      currency: 'USD',
      customer: { email: 'a@b.com' },
      returnUrl: 'https://shop/return',
    });

    expect(result).toEqual({
      paymentId: 'pi_123',
      method: 'STRIPE',
      action: { kind: 'CLIENT_SECRET', clientSecret: 'pi_123_secret_abc' },
    });
  });

  it('passes amount in minor units, lowercases currency, and tags orderId metadata', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'pi_1', client_secret: 's' });
    const provider = new StripeProvider({ create } as unknown as StripePaymentIntentsPort);

    await provider.createIntent({
      orderId: 'order_9', amountMinor: 99000, currency: 'VND', customer: { email: 'x@y.z' }, returnUrl: 'r',
    });

    const [params, options] = create.mock.calls[0];
    expect(params.amount).toBe(99000);
    expect(params.currency).toBe('vnd');
    expect(params.metadata).toEqual({ orderId: 'order_9' });
    expect(options.idempotencyKey).toBe('pi_order_9'); // safe-retry anchor
  });

  it('throws if Stripe returns no client_secret', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'pi_x', client_secret: null });
    const provider = new StripeProvider({ create } as unknown as StripePaymentIntentsPort);
    await expect(
      provider.createIntent({ orderId: 'o', amountMinor: 1, currency: 'USD', customer: { email: 'e' }, returnUrl: 'r' }),
    ).rejects.toThrow(/client_secret/);
  });
});
