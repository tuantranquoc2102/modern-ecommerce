import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  AssetService,
  VaultExhaustedError,
  type VaultRepository,
  type SignedUrlSigner,
  type DeliveryConfig,
  type GrantView,
  type AccessRecord,
} from './asset-service';

const NOW_MS = 1_700_000_000_000;
const NOW_S = NOW_MS / 1000;

/** Fake vault: a finite pool of codes per variant; each handed out at most once. */
class FakeVault implements VaultRepository {
  configs = new Map<string, DeliveryConfig>();
  pools = new Map<string, string[]>(); // variantId -> available code ids
  boundLines = new Set<string>(); // orderLineId already bound (unique backstop)
  grants = new Map<string, GrantView & { status: string }>();
  access = new Map<string, AccessRecord[]>();
  private seq = 0;

  async getDeliveryConfig(sku: string) { return this.configs.get(sku) ?? null; }
  async getCustomerIdForOrder() { return 'cust_1'; }

  async claimLicenseCode(variantId: string, orderLineId: string) {
    const pool = this.pools.get(variantId) ?? [];
    if (this.boundLines.has(orderLineId)) throw Object.assign(new Error('dup'), { code: 'P2002' });
    const licenseCodeId = pool.shift(); // atomic single-row claim
    if (!licenseCodeId) return null; // exhausted
    this.boundLines.add(orderLineId);
    return { licenseCodeId };
  }

  async createGrant(input: Parameters<VaultRepository['createGrant']>[0]) {
    const grantId = `grant_${++this.seq}`;
    this.grants.set(grantId, {
      grantId,
      kind: input.kind,
      attemptsRemaining: input.maxAttempts,
      expiresAtMs: input.expiresAtMs,
      digitalAsset: input.digitalAssetId ? { storageKey: 's3/key', bucket: 'assets' } : undefined,
      status: 'ACTIVE',
    });
    return { grantId };
  }

  async claimAttempt(grantId: string) {
    const g = this.grants.get(grantId);
    if (!g || g.status !== 'ACTIVE' || g.attemptsRemaining <= 0 || g.expiresAtMs <= NOW_MS - 1) {
      return null;
    }
    g.attemptsRemaining -= 1;
    if (g.attemptsRemaining === 0) g.status = 'EXHAUSTED';
    return { ...g };
  }

  async recentAccess(grantId: string, sinceUnix: number) {
    return (this.access.get(grantId) ?? []).filter((a) => a.atUnix >= sinceUnix);
  }
  async recordAccess(grantId: string, hit: AccessRecord) {
    const list = this.access.get(grantId) ?? [];
    list.push(hit);
    this.access.set(grantId, list);
  }
  async lockGrant(grantId: string, _reason: string) {
    const g = this.grants.get(grantId);
    if (g) g.status = 'LOCKED';
  }
}

const signer: SignedUrlSigner = { sign: vi.fn(async ({ storageKey }) => `https://cdn/${storageKey}?sig=abc`) };

describe('AssetService.allocateDigitalGrant — atomic vault checkout', () => {
  let vault: FakeVault;
  let svc: AssetService;
  beforeEach(() => {
    vault = new FakeVault();
    svc = new AssetService(vault, signer, () => NOW_MS);
  });

  it('claims a license code from the vault and creates a LICENSE_CODE grant', async () => {
    vault.configs.set('lic-sku', { variantId: 'v1', delivery: 'LICENSE_CODE' });
    vault.pools.set('v1', ['code_1', 'code_2']);

    const res = await svc.allocateDigitalGrant({ orderId: 'o1', orderLineId: 'l1', sku: 'lic-sku' });
    expect(res.kind).toBe('LICENSE_CODE');
    expect(res.grantId).toMatch(/^grant_/);
    expect(vault.pools.get('v1')).toEqual(['code_2']); // exactly one consumed
  });

  it('creates a SIGNED_FILE grant bound to the asset (no URL minted yet)', async () => {
    vault.configs.set('file-sku', { variantId: 'v2', delivery: 'SIGNED_FILE', digitalAsset: { id: 'a1', storageKey: 's3/x', bucket: 'assets' } });
    const res = await svc.allocateDigitalGrant({ orderId: 'o1', orderLineId: 'l1', sku: 'file-sku' });
    expect(res.kind).toBe('SIGNED_FILE');
    expect(signer.sign).not.toHaveBeenCalled(); // minted on download, not allocation
  });

  it('throws VaultExhaustedError when no codes remain (consumer marks line FAILED + retries)', async () => {
    vault.configs.set('lic-sku', { variantId: 'v1', delivery: 'LICENSE_CODE' });
    vault.pools.set('v1', []); // empty
    await expect(svc.allocateDigitalGrant({ orderId: 'o1', orderLineId: 'l1', sku: 'lic-sku' }))
      .rejects.toBeInstanceOf(VaultExhaustedError);
  });

  it('never double-issues a code under concurrency: N codes, M>N claimers → exactly N succeed', async () => {
    vault.configs.set('lic-sku', { variantId: 'v1', delivery: 'LICENSE_CODE' });
    vault.pools.set('v1', ['c1', 'c2', 'c3']); // 3 codes

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, (_, i) =>
        svc.allocateDigitalGrant({ orderId: 'o1', orderLineId: `line_${i}`, sku: 'lic-sku' }),
      ),
    );
    const ok = results.filter((r) => r.status === 'fulfilled');
    const exhausted = results.filter((r) => r.status === 'rejected');
    expect(ok).toHaveLength(3); // exactly the pool size
    expect(exhausted).toHaveLength(2);
    expect(vault.pools.get('v1')).toEqual([]); // pool fully drained, no reuse
  });
});

describe('AssetService.mintDownloadUrl — signed URL + abuse guard', () => {
  let vault: FakeVault;
  let svc: AssetService;
  beforeEach(() => {
    vault = new FakeVault();
    svc = new AssetService(vault, signer, () => NOW_MS, { windowSec: 300, maxDistinctGeos: 3 });
    vault.configs.set('file-sku', { variantId: 'v2', delivery: 'SIGNED_FILE', digitalAsset: { id: 'a1', storageKey: 's3/x', bucket: 'assets' } });
  });

  async function newGrant() {
    const { grantId } = await svc.allocateDigitalGrant({ orderId: 'o1', orderLineId: `l${Math.random()}`, sku: 'file-sku' });
    return grantId;
  }

  it('mints a signed URL and decrements remaining attempts', async () => {
    const grantId = await newGrant();
    const res = await svc.mintDownloadUrl(grantId, 'VN');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.url).toContain('https://cdn/');
      expect(res.attemptsRemaining).toBe(2); // 3 - 1
    }
  });

  it('denies once attempts are exhausted', async () => {
    const grantId = await newGrant();
    await svc.mintDownloadUrl(grantId, 'VN');
    await svc.mintDownloadUrl(grantId, 'VN');
    await svc.mintDownloadUrl(grantId, 'VN'); // 3rd uses the last attempt
    const fourth = await svc.mintDownloadUrl(grantId, 'VN');
    expect(fourth).toEqual({ ok: false, reason: 'DENIED' });
  });

  it('locks and denies when too many distinct geos hit one grant (leaked link)', async () => {
    const grantId = await newGrant();
    // Pre-seed recent access from 3 distinct geos within the window.
    for (const geo of ['US', 'DE', 'FR']) await vault.recordAccess(grantId, { geo, atUnix: NOW_S - 10 });
    const res = await svc.mintDownloadUrl(grantId, 'JP'); // 4th distinct geo > max 3
    expect(res).toEqual({ ok: false, reason: 'LOCKED' });
    // The grant stays locked while the abusive access pattern is in-window.
    expect(await svc.mintDownloadUrl(grantId, 'VN')).toEqual({ ok: false, reason: 'LOCKED' });
  });
});
