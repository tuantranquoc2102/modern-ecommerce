// Build a dynamic VietQR (NAPAS) payload string with embedded amount + invoice
// reference, per the EMVCo merchant-presented QR spec.
import { tlv, withCrc } from './emv';

export interface VietQrParams {
  bankBin: string; // NAPAS acquirer BIN, e.g. '970415' (VietinBank)
  accountNumber: string; // beneficiary account
  amountMinor: number; // VND (no minor unit)
  reference: string; // invoice / order id → field 62-08 (purpose)
  serviceCode?: string; // 'QRIBFTTA' (to account) | 'QRIBFTTC' (to card)
  merchantName?: string;
  merchantCity?: string;
}

const NAPAS_GUID = 'A000000727';

export function buildVietQrPayload(p: VietQrParams): string {
  if (!Number.isInteger(p.amountMinor) || p.amountMinor <= 0) {
    throw new Error('VietQR amount must be a positive integer (VND)');
  }

  // Field 38 — Merchant Account Information (NAPAS), nested TLV.
  const beneficiary = tlv('00', p.bankBin) + tlv('01', p.accountNumber);
  const merchantAccount =
    tlv('00', NAPAS_GUID) + tlv('01', beneficiary) + tlv('02', p.serviceCode ?? 'QRIBFTTA');

  let body =
    tlv('00', '01') + // payload format indicator
    tlv('01', '12') + // dynamic (one-time) — amount is fixed
    tlv('38', merchantAccount) +
    tlv('53', '704') + // currency = VND (ISO 4217)
    tlv('54', String(p.amountMinor)) +
    tlv('58', 'VN'); // country

  if (p.merchantName) body += tlv('59', p.merchantName);
  if (p.merchantCity) body += tlv('60', p.merchantCity);

  // Field 62 — Additional Data; 08 = purpose/reference (carries the order id).
  body += tlv('62', tlv('08', p.reference));

  return withCrc(body);
}
