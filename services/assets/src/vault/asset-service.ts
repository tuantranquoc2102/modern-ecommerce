// AssetService — implements the fulfillment AssetServicePort and the on-demand
// signed-URL path. Two responsibilities:
//   1. allocateDigitalGrant: atomic license-vault checkout (P5) + DownloadGrant.
//   2. mintDownloadUrl:       per-click signed URL with attempt + abuse limits (P3).
//
// File paths / license codes are NEVER returned here — only opaque grant ids and
// short-lived signed URLs minted on demand.
import { evaluateAccess, DEFAULT_GUARD, type GuardConfig } from '../abuse-guard/guard';

export const GRANT_TTL_SEC = 24 * 60 * 60; // ≤ 24h
export const MAX_ATTEMPTS = 3; // ≤ 3 downloads

// ── Ports ─────────────────────────────────────────────────────────────────────

export interface DeliveryConfig {
  variantId: string;
  delivery: 'LICENSE_CODE' | 'SIGNED_FILE';
  digitalAsset?: { id: string; storageKey: string; bucket: string };
}

export interface GrantView {
  grantId: string;
  kind: 'LICENSE_CODE' | 'SIGNED_FILE';
  attemptsRemaining: number; // after this claim
  expiresAtMs: number;
  digitalAsset?: { storageKey: string; bucket: string };
}

export interface AccessRecord {
  geo: string;
  atUnix: number;
}

export interface VaultRepository {
  getDeliveryConfig(sku: string): Promise<DeliveryConfig | null>;
  getCustomerIdForOrder(orderId: string): Promise<string | null>;
  /** §1 atomic checkout: claim one AVAILABLE code & bind to the line. null = exhausted. */
  claimLicenseCode(variantId: string, orderLineId: string): Promise<{ licenseCodeId: string } | null>;
  createGrant(input: {
    orderLineId: string;
    customerId: string;
    kind: 'LICENSE_CODE' | 'SIGNED_FILE';
    licenseCodeId?: string;
    digitalAssetId?: string;
    maxAttempts: number;
    expiresAtMs: number;
  }): Promise<{ grantId: string }>;
  /** §4 atomic attempt claim: increments attempts iff ACTIVE & unexpired & under cap. null = denied. */
  claimAttempt(grantId: string): Promise<GrantView | null>;
  recentAccess(grantId: string, sinceUnix: number): Promise<AccessRecord[]>;
  recordAccess(grantId: string, hit: AccessRecord): Promise<void>;
  lockGrant(grantId: string, reason: string): Promise<void>;
}

export interface SignedUrlSigner {
  sign(input: { storageKey: string; bucket: string; expiresInSec: number }): Promise<string>;
}

export type MintResult =
  | { ok: true; url: string; expiresAt: string; attemptsRemaining: number }
  | { ok: false; reason: 'DENIED' | 'LOCKED' | 'NOT_DOWNLOADABLE' };

export class VaultExhaustedError extends Error {
  constructor() {
    super('VAULT_EXHAUSTED');
    this.name = 'VaultExhaustedError';
  }
}

// ── Service ─────────────────────────────────────────────────────────────────

export class AssetService {
  constructor(
    private readonly repo: VaultRepository,
    private readonly signer: SignedUrlSigner,
    private readonly nowMs: () => number = () => Date.now(),
    private readonly guard: GuardConfig = DEFAULT_GUARD,
  ) {}

  /** Fulfillment AssetServicePort entry — called once per digital order line. */
  async allocateDigitalGrant(input: {
    orderId: string;
    orderLineId: string;
    sku: string;
  }): Promise<{ grantId: string; kind: 'LICENSE_CODE' | 'SIGNED_FILE' }> {
    const cfg = await this.repo.getDeliveryConfig(input.sku);
    if (!cfg) throw new Error('UNKNOWN_SKU');

    const customerId = await this.repo.getCustomerIdForOrder(input.orderId);
    if (!customerId) throw new Error('UNKNOWN_ORDER');

    const expiresAtMs = this.nowMs() + GRANT_TTL_SEC * 1000;

    if (cfg.delivery === 'LICENSE_CODE') {
      // Atomic vault checkout — guarantees a unique code under concurrency.
      const claimed = await this.repo.claimLicenseCode(cfg.variantId, input.orderLineId);
      if (!claimed) throw new VaultExhaustedError();
      const { grantId } = await this.repo.createGrant({
        orderLineId: input.orderLineId,
        customerId,
        kind: 'LICENSE_CODE',
        licenseCodeId: claimed.licenseCodeId,
        maxAttempts: MAX_ATTEMPTS,
        expiresAtMs,
      });
      return { grantId, kind: 'LICENSE_CODE' };
    }

    // SIGNED_FILE — bind the grant to the asset; URL is minted later, per click.
    if (!cfg.digitalAsset) throw new Error('MISSING_ASSET');
    const { grantId } = await this.repo.createGrant({
      orderLineId: input.orderLineId,
      customerId,
      kind: 'SIGNED_FILE',
      digitalAssetId: cfg.digitalAsset.id,
      maxAttempts: MAX_ATTEMPTS,
      expiresAtMs,
    });
    return { grantId, kind: 'SIGNED_FILE' };
  }

  /** Mint a short-lived signed URL for a download click (P3 abuse guard). */
  async mintDownloadUrl(grantId: string, requestGeo: string): Promise<MintResult> {
    const nowUnix = Math.floor(this.nowMs() / 1000);

    // Abuse guard FIRST — a leaked link tripping geo-velocity is locked without
    // consuming a legitimate attempt.
    const recent = await this.repo.recentAccess(grantId, nowUnix - this.guard.windowSec);
    const verdict = evaluateAccess(recent, { geo: requestGeo, atUnix: nowUnix }, this.guard);
    if (verdict.locked) {
      await this.repo.lockGrant(grantId, verdict.reason ?? 'ABUSE');
      return { ok: false, reason: 'LOCKED' };
    }

    // Atomically consume one attempt (rejects expired / exhausted / locked).
    const grant = await this.repo.claimAttempt(grantId);
    if (!grant) return { ok: false, reason: 'DENIED' };
    if (grant.kind !== 'SIGNED_FILE' || !grant.digitalAsset) {
      return { ok: false, reason: 'NOT_DOWNLOADABLE' };
    }

    await this.repo.recordAccess(grantId, { geo: requestGeo, atUnix: nowUnix });
    const url = await this.signer.sign({
      storageKey: grant.digitalAsset.storageKey,
      bucket: grant.digitalAsset.bucket,
      expiresInSec: Math.max(0, Math.floor((grant.expiresAtMs - this.nowMs()) / 1000)),
    });
    return {
      ok: true,
      url,
      expiresAt: new Date(grant.expiresAtMs).toISOString(),
      attemptsRemaining: grant.attemptsRemaining,
    };
  }
}
