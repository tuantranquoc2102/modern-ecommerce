// VietQR provider — implements PaymentProvider. No remote API: the dynamic QR
// is generated locally and returned as a QR action. Confirmation arrives later
// via the bank credit notification (see reconcile.ts).
import type { CreatePaymentIntent, PaymentIntentResult, PaymentProvider } from '../types';
import { buildVietQrPayload } from './payload';

export interface VietQrConfig {
  bankBin: string;
  accountNumber: string;
  serviceCode?: string;
  merchantName?: string;
  merchantCity?: string;
  qrTtlSec?: number; // QR validity hint, default 900s
}

export class VietQrProvider implements PaymentProvider {
  readonly method = 'VIETQR' as const;
  constructor(
    private readonly config: VietQrConfig,
    private readonly nowMs: () => number = () => Date.now(),
  ) {}

  async createIntent(input: CreatePaymentIntent): Promise<PaymentIntentResult> {
    if (input.currency !== 'VND') throw new Error('VietQR supports VND only');

    const payload = buildVietQrPayload({
      bankBin: this.config.bankBin,
      accountNumber: this.config.accountNumber,
      amountMinor: input.amountMinor,
      reference: input.orderId, // embedded so the bank credit can be matched back
      serviceCode: this.config.serviceCode,
      merchantName: this.config.merchantName,
      merchantCity: this.config.merchantCity,
    });

    const expiresAt = new Date(this.nowMs() + (this.config.qrTtlSec ?? 900) * 1000).toISOString();
    return {
      paymentId: input.orderId,
      method: 'VIETQR',
      action: { kind: 'QR', payload, expiresAt },
    };
  }
}
