import { describe, it, expect } from 'vitest';
import { loadConfig } from './config';

const HEX32 = 'a'.repeat(64);

const fullEnv = {
  DATABASE_URL: 'postgresql://x', LICENSE_ENC_KEY: HEX32, LICENSE_HMAC_KEY: 'h', ADMIN_API_TOKEN: 't',
  STRIPE_WEBHOOK_SECRET: 'whsec', STRIPE_SECRET_KEY: 'sk',
  MOMO_PARTNER_CODE: 'P', MOMO_ACCESS_KEY: 'a', MOMO_SECRET_KEY: 's', MOMO_IPN_URL: 'https://ipn',
  PAYPAL_CLIENT_ID: 'cid', PAYPAL_CLIENT_SECRET: 'cs', PAYPAL_WEBHOOK_ID: 'wh',
  VIETQR_BANK_BIN: '970415', VIETQR_ACCOUNT_NUMBER: '001', VIETQR_WEBHOOK_SECRET: 'k',
};

describe('loadConfig', () => {
  it('loads a fully-specified environment', () => {
    const cfg = loadConfig(fullEnv);
    expect(cfg.stripe.secretKey).toBe('sk');
    expect(cfg.vietqr.bankBin).toBe('970415');
    expect(cfg.port).toBe(3000);
  });

  it('fails fast listing ALL missing required vars', () => {
    expect(() => loadConfig({ DATABASE_URL: 'x' })).toThrow(/Missing required environment variables:/);
    try {
      loadConfig({ DATABASE_URL: 'x', LICENSE_ENC_KEY: HEX32 });
    } catch (e) {
      const msg = (e as Error).message;
      expect(msg).toContain('STRIPE_SECRET_KEY');
      expect(msg).toContain('PAYPAL_CLIENT_ID');
      expect(msg).not.toContain('DATABASE_URL'); // this one was provided
    }
  });

  it('rejects a malformed license encryption key', () => {
    expect(() => loadConfig({ ...fullEnv, LICENSE_ENC_KEY: 'too-short' })).toThrow(/64 hex chars/);
  });

  it('honors GATEWAY_PORT override', () => {
    expect(loadConfig({ ...fullEnv, GATEWAY_PORT: '8080' }).port).toBe(8080);
  });
});
