// PayPal provider — implements PaymentProvider via the PayPalClient port.
// Returns an APPROVE action; capture is confirmed asynchronously by the webhook.
import type { CreatePaymentIntent, PaymentIntentResult, PaymentProvider } from '../types';
import type { PayPalClient } from './client';

export class PayPalProvider implements PaymentProvider {
  readonly method = 'PAYPAL' as const;
  constructor(private readonly client: PayPalClient) {}

  async createIntent(input: CreatePaymentIntent): Promise<PaymentIntentResult> {
    const order = await this.client.createOrder(input);
    return {
      paymentId: order.id,
      method: 'PAYPAL',
      action: { kind: 'APPROVE', approveUrl: order.approveUrl },
    };
  }
}
