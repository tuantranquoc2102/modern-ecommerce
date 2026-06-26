// MoMo provider — implements PaymentProvider. One create call returns all three
// surfaces (payUrl / deeplink / qrCodeUrl); the requested channel selects which
// action the caller gets (Web redirect, App-to-App deeplink, or QR).
import type { CreatePaymentIntent, PaymentIntentResult, PaymentProvider } from '../types';
import { buildCreateSignature } from './signature';

export interface HttpResponse {
  status: number;
  body: unknown;
}
export interface HttpTransport {
  post(url: string, opts: { headers: Record<string, string>; body: unknown }): Promise<HttpResponse>;
}

export interface MomoConfig {
  partnerCode: string;
  accessKey: string;
  secretKey: string;
  ipnUrl: string; // where MoMo POSTs the IPN
  baseUrl?: string;
  requestType?: string; // default captureWallet
  qrTtlSec?: number; // QR validity hint, default 900s
}

interface MomoCreateResponse {
  resultCode?: number;
  message?: string;
  payUrl?: string;
  deeplink?: string;
  qrCodeUrl?: string;
  orderId?: string;
}

const DEFAULT_BASE = 'https://payment.momo.vn';

export class MomoProvider implements PaymentProvider {
  readonly method = 'MOMO' as const;
  constructor(
    private readonly transport: HttpTransport,
    private readonly config: MomoConfig,
    private readonly nowMs: () => number = () => Date.now(),
  ) {}

  async createIntent(input: CreatePaymentIntent): Promise<PaymentIntentResult> {
    if (input.currency !== 'VND') throw new Error('MoMo supports VND only');

    const base = this.config.baseUrl ?? DEFAULT_BASE;
    const requestType = this.config.requestType ?? 'captureWallet';
    const amount = String(input.amountMinor); // VND has no minor unit
    const orderInfo = `Thanh toan don hang ${input.orderId}`;
    const extraData = '';

    const signature = buildCreateSignature(
      {
        accessKey: this.config.accessKey,
        amount,
        extraData,
        ipnUrl: this.config.ipnUrl,
        orderId: input.orderId,
        orderInfo,
        partnerCode: this.config.partnerCode,
        redirectUrl: input.returnUrl,
        requestId: input.orderId, // orderId as requestId → idempotent retries
        requestType,
      },
      this.config.secretKey,
    );

    const res = await this.transport.post(`${base}/v2/gateway/api/create`, {
      headers: {},
      body: {
        partnerCode: this.config.partnerCode,
        requestId: input.orderId,
        amount,
        orderId: input.orderId,
        orderInfo,
        redirectUrl: input.returnUrl,
        ipnUrl: this.config.ipnUrl,
        requestType,
        extraData,
        lang: 'vi',
        signature,
      },
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`MoMo create failed: http ${res.status}`);
    }
    const data = res.body as MomoCreateResponse;
    if (data?.resultCode !== 0) {
      throw new Error(`MoMo create failed: ${data?.message ?? 'unknown'} (${data?.resultCode})`);
    }

    const paymentId = data.orderId ?? input.orderId;
    const channel = input.channel ?? 'WEB';

    if (channel === 'QR') {
      if (!data.qrCodeUrl) throw new Error('MoMo returned no qrCodeUrl');
      const expiresAt = new Date(this.nowMs() + (this.config.qrTtlSec ?? 900) * 1000).toISOString();
      return { paymentId, method: 'MOMO', action: { kind: 'QR', payload: data.qrCodeUrl, expiresAt } };
    }
    if (channel === 'APP') {
      if (!data.deeplink) throw new Error('MoMo returned no deeplink');
      return { paymentId, method: 'MOMO', action: { kind: 'REDIRECT', url: data.deeplink } };
    }
    if (!data.payUrl) throw new Error('MoMo returned no payUrl');
    return { paymentId, method: 'MOMO', action: { kind: 'REDIRECT', url: data.payUrl } };
  }
}
