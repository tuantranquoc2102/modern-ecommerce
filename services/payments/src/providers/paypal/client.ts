// PayPal Orders v2 client: OAuth2 client-credentials token (cached) + create
// order. Transport is injectable so it's testable without network.
import type { CreatePaymentIntent } from '../types';

export interface HttpResponse {
  status: number;
  body: unknown;
}
export interface HttpTransport {
  post(url: string, opts: { headers: Record<string, string>; body: unknown }): Promise<HttpResponse>;
}

export interface PayPalConfig {
  clientId: string;
  clientSecret: string;
  baseUrl?: string; // default live; use sandbox in dev
}

export interface PayPalClient {
  createOrder(input: CreatePaymentIntent): Promise<{ id: string; approveUrl: string }>;
}

const DEFAULT_BASE = 'https://api-m.paypal.com';

interface OrderResponse {
  id?: string;
  links?: Array<{ rel: string; href: string }>;
}
interface TokenResponse {
  access_token?: string;
  expires_in?: number;
}

/** Cached OAuth2 client-credentials token provider — shared by the client and
 *  the webhook verifier so they don't each maintain a separate token. */
export function createPayPalTokenProvider(
  transport: HttpTransport,
  config: PayPalConfig,
  nowMs: () => number = () => Date.now(),
): () => Promise<string> {
  const base = config.baseUrl ?? DEFAULT_BASE;
  let cached: { token: string; expMs: number } | null = null;
  return async () => {
    if (cached && cached.expMs > nowMs()) return cached.token;
    const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64');
    const res = await transport.post(`${base}/v1/oauth2/token`, {
      headers: { Authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
    });
    const data = res.body as TokenResponse;
    if (res.status !== 200 || !data?.access_token) throw new Error('PayPal: failed to obtain access token');
    cached = { token: data.access_token, expMs: nowMs() + ((data.expires_in ?? 300) - 60) * 1000 };
    return cached.token;
  };
}

export function createPayPalClient(
  transport: HttpTransport,
  config: PayPalConfig,
  nowMs: () => number = () => Date.now(),
  tokenProvider?: () => Promise<string>,
): PayPalClient {
  const base = config.baseUrl ?? DEFAULT_BASE;
  const token = tokenProvider ?? createPayPalTokenProvider(transport, config, nowMs);

  return {
    async createOrder(input: CreatePaymentIntent) {
      if (input.currency !== 'USD') throw new Error('PayPal supports USD only');
      const accessToken = await token();
      const res = await transport.post(`${base}/v2/checkout/orders`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
          // Idempotent create: a retried order for the same orderId is deduped by PayPal.
          'PayPal-Request-Id': `order-${input.orderId}`,
        },
        body: {
          intent: 'CAPTURE',
          purchase_units: [
            {
              custom_id: input.orderId, // echoed back on the capture webhook for matching
              amount: { currency_code: 'USD', value: (input.amountMinor / 100).toFixed(2) },
            },
          ],
          application_context: { return_url: input.returnUrl, cancel_url: input.returnUrl },
        },
      });
      if (res.status < 200 || res.status >= 300) throw new Error(`PayPal create order failed: http ${res.status}`);
      const data = res.body as OrderResponse;
      const approve = data.links?.find((l) => l.rel === 'approve')?.href;
      if (!data.id || !approve) throw new Error('PayPal: no order id / approve link returned');
      return { id: data.id, approveUrl: approve };
    },
  };
}
