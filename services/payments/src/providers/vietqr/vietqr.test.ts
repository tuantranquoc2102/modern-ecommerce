import { createHmac } from 'node:crypto';
import { describe, it, expect, beforeEach } from 'vitest';
import { tlv, crc16Ccitt, isCrcValid } from './emv';
import { buildVietQrPayload } from './payload';
import { VietQrProvider } from './provider';
import { handleVietQrBankWebhook, type AmountVerifier } from './reconcile';
import type { IdempotencyStore, EventPublisher, OrderPaidEvent } from '../../webhooks/handler';

// ── EMVCo primitives ─────────────────────────────────────────────────────────
describe('emv', () => {
  it('encodes TLV with a zero-padded length', () => {
    expect(tlv('00', '01')).toBe('000201');
    expect(tlv('54', '50000')).toBe('540550000');
  });

  it('CRC-16/CCITT-FALSE matches the canonical check vector (0x29B1 for "123456789")', () => {
    expect(crc16Ccitt('123456789')).toBe('29B1');
  });
});

// ── Payload ───────────────────────────────────────────────────────────────────
describe('buildVietQrPayload', () => {
  const params = { bankBin: '970415', accountNumber: '0011002345', amountMinor: 50000, reference: 'ORDER123' };

  it('embeds the amount (54) and the order reference (62-08), and is CRC-valid', () => {
    const qr = buildVietQrPayload(params);
    expect(qr.startsWith('000201')).toBe(true); // format indicator
    expect(qr).toContain('5405' + '50000'); // amount field
    expect(qr).toContain(tlv('08', 'ORDER123')); // reference inside field 62
    expect(qr).toContain('5303704'); // currency VND
    expect(isCrcValid(qr)).toBe(true); // recomputed CRC matches the trailing 4 chars
  });

  it('includes the NAPAS GUID and the beneficiary bank BIN + account', () => {
    const qr = buildVietQrPayload(params);
    expect(qr).toContain('A000000727'); // NAPAS GUID
    expect(qr).toContain('970415'); // bank BIN
    expect(qr).toContain('0011002345'); // account
  });

  it('rejects a non-positive amount', () => {
    expect(() => buildVietQrPayload({ ...params, amountMinor: 0 })).toThrow();
  });
});

// ── Provider ───────────────────────────────────────────────────────────────────
describe('VietQrProvider.createIntent', () => {
  const cfg = { bankBin: '970415', accountNumber: '0011002345', merchantName: 'SHOP', merchantCity: 'HCMC' };

  it('returns a QR action carrying a valid, order-referenced payload', async () => {
    const provider = new VietQrProvider(cfg, () => 1_700_000_000_000);
    const res = await provider.createIntent({ orderId: 'ORD-9', amountMinor: 120000, currency: 'VND', customer: { email: 'e' }, returnUrl: 'r' });
    expect(res.method).toBe('VIETQR');
    expect(res.action.kind).toBe('QR');
    if (res.action.kind === 'QR') {
      expect(isCrcValid(res.action.payload)).toBe(true);
      expect(res.action.payload).toContain(tlv('08', 'ORD-9'));
      expect(res.action.expiresAt).toBe(new Date(1_700_000_000_000 + 900_000).toISOString());
    }
  });

  it('rejects a non-VND currency', async () => {
    await expect(new VietQrProvider(cfg).createIntent({ orderId: 'o', amountMinor: 1, currency: 'USD', customer: { email: 'e' }, returnUrl: 'r' })).rejects.toThrow(/VND/);
  });
});

// ── Reconciliation (bank credit notification) ─────────────────────────────────
const SECRET = 'bank_secret';
const NOW = 1_700_000_000;
const sign = (b: string) => createHmac('sha256', SECRET).update(b).digest('hex');

class MemStore implements IdempotencyStore {
  keys = new Set<string>();
  async seen(p: string, e: string) { return this.keys.has(`${p}:${e}`); }
  async mark(p: string, e: string) { this.keys.add(`${p}:${e}`); }
}
class SpyPublisher implements EventPublisher {
  events: OrderPaidEvent[] = [];
  async publish(e: OrderPaidEvent) { this.events.push(e); }
}
const verifier = (amount: number | null): AmountVerifier => ({ async getExpectedAmountMinor() { return amount; } });

const credit = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ bankTxnId: 'FT2024001', reference: 'ORDER123', amountMinor: 50000, ...over });

describe('handleVietQrBankWebhook', () => {
  let store: MemStore; let pub: SpyPublisher;
  beforeEach(() => { store = new MemStore(); pub = new SpyPublisher(); });
  const req = (raw: string) => ({ rawBody: raw, signatureHeader: sign(raw), secret: SECRET, timestamp: NOW, now: NOW });

  it('confirms an exact-amount credit and emits ORDER.PAID once', async () => {
    const out = await handleVietQrBankWebhook(req(credit()), verifier(50000), store, pub);
    expect(out).toEqual({ status: 'PROCESSED', orderId: 'ORDER123' });
    expect(pub.events).toHaveLength(1);
    expect(pub.events[0]).toMatchObject({ method: 'VIETQR', orderId: 'ORDER123' });
  });

  it('rejects a credit whose amount does not match the order (no ORDER.PAID)', async () => {
    const out = await handleVietQrBankWebhook(req(credit({ amountMinor: 49000 })), verifier(50000), store, pub);
    expect(out).toMatchObject({ status: 'REJECTED', reason: 'AMOUNT_MISMATCH' });
    expect(pub.events).toHaveLength(0);
  });

  it('rejects a credit referencing an unknown order', async () => {
    const out = await handleVietQrBankWebhook(req(credit()), verifier(null), store, pub);
    expect(out).toMatchObject({ status: 'REJECTED', reason: 'UNKNOWN_ORDER' });
  });

  it('is idempotent on a replayed bank notification (same bankTxnId)', async () => {
    await handleVietQrBankWebhook(req(credit()), verifier(50000), store, pub);
    expect(await handleVietQrBankWebhook(req(credit()), verifier(50000), store, pub)).toEqual({ status: 'DUPLICATE' });
    expect(pub.events).toHaveLength(1);
  });

  it('rejects a forged signature without emitting', async () => {
    const raw = credit();
    const out = await handleVietQrBankWebhook({ rawBody: raw, signatureHeader: 'deadbeef'.repeat(8), secret: SECRET, timestamp: NOW, now: NOW }, verifier(50000), store, pub);
    expect(out.status).toBe('REJECTED');
    expect(pub.events).toHaveLength(0);
  });
});
