// Production wiring: real Stripe SDK → StripeProvider port.
import Stripe from 'stripe';
import { StripeProvider, type StripePaymentIntentsPort } from './provider';

export interface StripeConfig {
  secretKey: string; // sk_live_… / sk_test_…
}

/** Build a StripeProvider backed by the official SDK. */
export function createStripeProvider(config: StripeConfig): StripeProvider {
  const stripe = new Stripe(config.secretKey);
  const intents: StripePaymentIntentsPort = {
    create: (params, options) => stripe.paymentIntents.create(params, options),
  };
  return new StripeProvider(intents);
}
