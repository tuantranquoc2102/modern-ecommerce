// MoMo v2 signature scheme. Unlike Stripe (HMAC over raw bytes), MoMo signs a
// query-string of SPECIFIC fields in a fixed alphabetical order. The same field
// order must be reproduced exactly or the signature won't match.
import { createHmac, timingSafeEqual } from 'node:crypto';

const HEX = /^[0-9a-f]+$/i;

// ── Create-request signature (client → MoMo) ─────────────────────────────────
export interface MomoCreateSignatureInput {
  accessKey: string;
  amount: string;
  extraData: string;
  ipnUrl: string;
  orderId: string;
  orderInfo: string;
  partnerCode: string;
  redirectUrl: string;
  requestId: string;
  requestType: string;
}

export function buildCreateSignature(p: MomoCreateSignatureInput, secretKey: string): string {
  const raw =
    `accessKey=${p.accessKey}&amount=${p.amount}&extraData=${p.extraData}` +
    `&ipnUrl=${p.ipnUrl}&orderId=${p.orderId}&orderInfo=${p.orderInfo}` +
    `&partnerCode=${p.partnerCode}&redirectUrl=${p.redirectUrl}` +
    `&requestId=${p.requestId}&requestType=${p.requestType}`;
  return createHmac('sha256', secretKey).update(raw).digest('hex');
}

// ── IPN signature (MoMo → us) ────────────────────────────────────────────────
export interface MomoIpnFields {
  partnerCode: string;
  orderId: string;
  requestId: string;
  amount: string | number;
  orderInfo: string;
  orderType: string;
  transId: string | number;
  resultCode: string | number;
  message: string;
  payType: string;
  responseTime: string | number;
  extraData: string;
}

export function buildIpnSignature(p: MomoIpnFields, accessKey: string, secretKey: string): string {
  // accessKey is NOT in the IPN payload — the server supplies its own.
  const raw =
    `accessKey=${accessKey}&amount=${p.amount}&extraData=${p.extraData}` +
    `&message=${p.message}&orderId=${p.orderId}&orderInfo=${p.orderInfo}` +
    `&orderType=${p.orderType}&partnerCode=${p.partnerCode}&payType=${p.payType}` +
    `&requestId=${p.requestId}&responseTime=${p.responseTime}` +
    `&resultCode=${p.resultCode}&transId=${p.transId}`;
  return createHmac('sha256', secretKey).update(raw).digest('hex');
}

export type MomoVerifyReason = 'OK' | 'MISSING_SIGNATURE' | 'INVALID_SIGNATURE';

export function verifyIpnSignature(
  payload: MomoIpnFields & { signature?: string },
  accessKey: string,
  secretKey: string,
): { valid: boolean; reason: MomoVerifyReason } {
  if (!payload.signature || !HEX.test(payload.signature)) {
    return { valid: false, reason: payload.signature ? 'INVALID_SIGNATURE' : 'MISSING_SIGNATURE' };
  }
  const expected = Buffer.from(buildIpnSignature(payload, accessKey, secretKey), 'hex');
  const provided = Buffer.from(payload.signature, 'hex');
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
    return { valid: false, reason: 'INVALID_SIGNATURE' };
  }
  return { valid: true, reason: 'OK' };
}
