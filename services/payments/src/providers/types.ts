// Payment provider contract (architecture §5.1). Every gateway implements this.

export type Currency = 'VND' | 'USD';

export interface CreatePaymentIntent {
  orderId: string; // idempotency anchor
  amountMinor: number; // integer minor units
  currency: Currency;
  customer: { email: string; phone?: string };
  returnUrl: string;
  /** Wallet sub-flow selector (MoMo: App-to-App / QR / Web). Defaults to WEB. */
  channel?: 'APP' | 'QR' | 'WEB';
}

export type PaymentAction =
  | { kind: 'REDIRECT'; url: string }
  | { kind: 'QR'; payload: string; expiresAt: string }
  | { kind: 'CLIENT_SECRET'; clientSecret: string }
  | { kind: 'APPROVE'; approveUrl: string };

export interface PaymentIntentResult {
  paymentId: string;
  method: 'MOMO' | 'VIETQR' | 'STRIPE' | 'PAYPAL';
  action: PaymentAction;
}

export interface PaymentProvider {
  readonly method: PaymentIntentResult['method'];
  createIntent(input: CreatePaymentIntent): Promise<PaymentIntentResult>;
}
