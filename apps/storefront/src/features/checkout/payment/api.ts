// Create-intent client. Mirrors the backend PaymentProvider contract so the UI
// can dispatch on the discriminated action.kind regardless of which gateway
// produced it.
import type { Currency, MomoChannel, PaymentMethodMeta } from './methods';

export type PaymentAction =
  | { kind: 'REDIRECT'; url: string } // MoMo web/app, hosted pages
  | { kind: 'QR'; payload: string; expiresAt: string } // VietQR / MoMo QR
  | { kind: 'CLIENT_SECRET'; clientSecret: string } // Stripe Elements
  | { kind: 'APPROVE'; approveUrl: string }; // PayPal

export interface PaymentIntentResult {
  paymentId: string;
  method: string;
  action: PaymentAction;
}

export interface CreateIntentBody {
  orderId: string;
  amountMinor: number;
  currency: Currency;
  customer: { email: string; phone?: string };
  returnUrl: string;
  channel?: MomoChannel;
}

type FetchLike = (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export async function createPaymentIntent(
  method: PaymentMethodMeta,
  body: CreateIntentBody,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<PaymentIntentResult> {
  const res = await fetchImpl(method.endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'include',
  });
  if (!res.ok) throw new Error(`Payment creation failed (${res.status})`);
  return (await res.json()) as PaymentIntentResult;
}
