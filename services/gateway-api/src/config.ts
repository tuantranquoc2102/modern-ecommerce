// Production config — loaded and VALIDATED from the environment at boot. Missing
// required vars fail fast with a single message listing everything that's absent,
// so a misconfigured deploy never silently starts with half-wired gateways.

export interface GatewayConfig {
  port: number;
  databaseUrl: string;
  license: { encKeyHex: string; hmacKey: string };
  admin: { token: string };
  stripe: { webhookSecret: string; secretKey: string };
  momo: { partnerCode: string; accessKey: string; secretKey: string; ipnUrl: string };
  paypal: { clientId: string; clientSecret: string; webhookId: string; baseUrl?: string };
  vietqr: { bankBin: string; accountNumber: string; merchantName?: string; webhookSecret: string };
}

type Env = Record<string, string | undefined>;

export function loadConfig(env: Env = process.env): GatewayConfig {
  const missing: string[] = [];
  const need = (key: string): string => {
    const v = env[key];
    if (!v) missing.push(key);
    return v ?? '';
  };

  const cfg: GatewayConfig = {
    port: Number(env.GATEWAY_PORT ?? 3000),
    databaseUrl: need('DATABASE_URL'),
    license: { encKeyHex: need('LICENSE_ENC_KEY'), hmacKey: need('LICENSE_HMAC_KEY') },
    admin: { token: need('ADMIN_API_TOKEN') },
    stripe: { webhookSecret: need('STRIPE_WEBHOOK_SECRET'), secretKey: need('STRIPE_SECRET_KEY') },
    momo: { partnerCode: need('MOMO_PARTNER_CODE'), accessKey: need('MOMO_ACCESS_KEY'), secretKey: need('MOMO_SECRET_KEY'), ipnUrl: need('MOMO_IPN_URL') },
    paypal: { clientId: need('PAYPAL_CLIENT_ID'), clientSecret: need('PAYPAL_CLIENT_SECRET'), webhookId: need('PAYPAL_WEBHOOK_ID'), baseUrl: env.PAYPAL_BASE_URL },
    vietqr: { bankBin: need('VIETQR_BANK_BIN'), accountNumber: need('VIETQR_ACCOUNT_NUMBER'), merchantName: env.VIETQR_MERCHANT_NAME, webhookSecret: need('VIETQR_WEBHOOK_SECRET') },
  };

  // The license encryption key must be a 32-byte (64 hex char) AES-256 key.
  if (cfg.license.encKeyHex && !/^[0-9a-f]{64}$/i.test(cfg.license.encKeyHex)) {
    throw new Error('LICENSE_ENC_KEY must be 64 hex chars (32 bytes for AES-256)');
  }
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
  return cfg;
}
