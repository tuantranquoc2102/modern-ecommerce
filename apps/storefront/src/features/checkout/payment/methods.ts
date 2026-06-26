// Payment method catalog. A method is offered only for currencies it supports —
// Stripe/PayPal are international (USD), MoMo/VietQR are domestic VN (VND).
export type PaymentMethodId = 'STRIPE' | 'PAYPAL' | 'MOMO' | 'VIETQR';
export type Currency = 'USD' | 'VND';
export type MomoChannel = 'WEB' | 'QR' | 'APP';

export interface PaymentMethodMeta {
  id: PaymentMethodId;
  label: string;
  description: string;
  currencies: Currency[];
  endpoint: string; // create-intent endpoint
  channels?: MomoChannel[]; // present when the method has sub-flows (MoMo)
}

export const PAYMENT_METHODS: PaymentMethodMeta[] = [
  { id: 'STRIPE', label: 'Card', description: 'Visa, Mastercard, Amex', currencies: ['USD'], endpoint: '/payments/stripe/intents' },
  { id: 'PAYPAL', label: 'PayPal', description: 'Pay with your PayPal account', currencies: ['USD'], endpoint: '/payments/paypal/orders' },
  { id: 'MOMO', label: 'MoMo Wallet', description: 'App-to-App, QR, or web', currencies: ['VND'], endpoint: '/payments/momo/intents', channels: ['APP', 'QR', 'WEB'] },
  { id: 'VIETQR', label: 'VietQR', description: 'Scan with any Vietnamese bank app', currencies: ['VND'], endpoint: '/payments/vietqr/intents' },
];

/** Methods offered for a currency, in display order. */
export function availableMethods(currency: Currency): PaymentMethodMeta[] {
  return PAYMENT_METHODS.filter((m) => m.currencies.includes(currency));
}

export function methodById(id: PaymentMethodId): PaymentMethodMeta {
  const m = PAYMENT_METHODS.find((x) => x.id === id);
  if (!m) throw new Error(`unknown payment method: ${id}`);
  return m;
}
