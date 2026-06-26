// StripeProvider — implements the PaymentProvider contract via a narrow port so
// it is unit-testable without network. The real SDK is wired in ./client.ts.
import type {
  CreatePaymentIntent,
  PaymentIntentResult,
  PaymentProvider,
} from '../types';

/** Minimal slice of the Stripe SDK this provider depends on. */
export interface StripePaymentIntentsPort {
  create(
    params: {
      amount: number;
      currency: string;
      receipt_email?: string;
      metadata: Record<string, string>;
      automatic_payment_methods: { enabled: true };
    },
    options: { idempotencyKey: string },
  ): Promise<{ id: string; client_secret: string | null }>;
}

export class StripeProvider implements PaymentProvider {
  readonly method = 'STRIPE' as const;
  constructor(private readonly intents: StripePaymentIntentsPort) {}

  async createIntent(input: CreatePaymentIntent): Promise<PaymentIntentResult> {
    // Stripe amounts are in the smallest currency unit — same as our minor units.
    const pi = await this.intents.create(
      {
        amount: input.amountMinor,
        currency: input.currency.toLowerCase(),
        receipt_email: input.customer.email,
        metadata: { orderId: input.orderId },
        automatic_payment_methods: { enabled: true },
      },
      // orderId as idempotency key: a retried createIntent never double-charges.
      { idempotencyKey: `pi_${input.orderId}` },
    );

    if (!pi.client_secret) {
      throw new Error('Stripe did not return a client_secret');
    }
    return {
      paymentId: pi.id,
      method: 'STRIPE',
      action: { kind: 'CLIENT_SECRET', clientSecret: pi.client_secret },
    };
  }
}
