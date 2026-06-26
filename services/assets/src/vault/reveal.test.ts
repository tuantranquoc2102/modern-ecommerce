import { randomBytes } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import { RevealService, type RevealRepository, type LicenseForReveal } from './reveal';
import { encryptCode } from '../../../../packages/security/src/crypto';

const KEY = randomBytes(32);
const OWNER = 'cust_owner';
const CODE = 'OFFICE-2026-ABCD-EFGH';

function repoWith(lic: LicenseForReveal | null, logReveal = vi.fn()): RevealRepository {
  return { getLicenseForGrant: async () => lic, logReveal };
}

const activeLicense = (over: Partial<LicenseForReveal> = {}): LicenseForReveal => ({
  customerId: OWNER,
  kind: 'LICENSE_CODE',
  status: 'ACTIVE',
  codeCipher: encryptCode(CODE, KEY),
  ...over,
});

describe('RevealService.reveal', () => {
  it('decrypts and returns the code for the owning customer', async () => {
    const log = vi.fn();
    const svc = new RevealService(repoWith(activeLicense(), log), KEY);
    const res = await svc.reveal('grant_1', OWNER);
    expect(res).toEqual({ ok: true, code: CODE });
    expect(log).toHaveBeenCalledWith('grant_1', OWNER); // audited
  });

  it('does NOT leak existence of another customer\'s grant (returns NOT_FOUND, not FORBIDDEN)', async () => {
    const svc = new RevealService(repoWith(activeLicense()), KEY);
    const res = await svc.reveal('grant_1', 'cust_attacker');
    expect(res).toEqual({ ok: false, reason: 'NOT_FOUND' });
  });

  it('returns NOT_FOUND for a missing grant', async () => {
    const svc = new RevealService(repoWith(null), KEY);
    expect(await svc.reveal('nope', OWNER)).toEqual({ ok: false, reason: 'NOT_FOUND' });
  });

  it('rejects a SIGNED_FILE grant (not a license)', async () => {
    const svc = new RevealService(repoWith(activeLicense({ kind: 'SIGNED_FILE', codeCipher: null })), KEY);
    expect(await svc.reveal('g', OWNER)).toEqual({ ok: false, reason: 'NOT_A_LICENSE' });
  });

  it('refuses to reveal a revoked license', async () => {
    const svc = new RevealService(repoWith(activeLicense({ status: 'REVOKED' })), KEY);
    expect(await svc.reveal('g', OWNER)).toEqual({ ok: false, reason: 'REVOKED' });
  });
});
