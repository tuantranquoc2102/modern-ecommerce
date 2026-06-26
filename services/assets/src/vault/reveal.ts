// License-code reveal — backs the dashboard blur/reveal component (Module E).
// Decrypts codeCipher on demand for the OWNING customer only. The plaintext is
// never stored, logged, or returned to anyone but the grant's owner.
import { decryptCode } from '../../../../packages/security/src/crypto';

export interface LicenseForReveal {
  customerId: string;
  kind: 'LICENSE_CODE' | 'SIGNED_FILE';
  status: 'ACTIVE' | 'EXHAUSTED' | 'EXPIRED' | 'LOCKED' | 'REVOKED';
  codeCipher: string | null;
}

export interface RevealRepository {
  /** Join download_grants → license_codes for the given grant. */
  getLicenseForGrant(grantId: string): Promise<LicenseForReveal | null>;
  /** Audit each reveal (optional). */
  logReveal?(grantId: string, customerId: string): Promise<void>;
}

export type RevealResult =
  | { ok: true; code: string }
  | { ok: false; reason: 'NOT_FOUND' | 'NOT_A_LICENSE' | 'REVOKED' };

export class RevealService {
  constructor(
    private readonly repo: RevealRepository,
    private readonly encryptionKey: Buffer | string,
  ) {}

  async reveal(grantId: string, requestingCustomerId: string): Promise<RevealResult> {
    const lic = await this.repo.getLicenseForGrant(grantId);

    // Collapse "missing" and "not yours" into the same answer so the endpoint
    // can't be used to enumerate other customers' grants.
    if (!lic || lic.customerId !== requestingCustomerId) {
      return { ok: false, reason: 'NOT_FOUND' };
    }
    if (lic.kind !== 'LICENSE_CODE' || !lic.codeCipher) {
      return { ok: false, reason: 'NOT_A_LICENSE' };
    }
    if (lic.status === 'REVOKED') {
      return { ok: false, reason: 'REVOKED' };
    }

    const code = decryptCode(lic.codeCipher, this.encryptionKey);
    await this.repo.logReveal?.(grantId, requestingCustomerId);
    return { ok: true, code };
  }
}
