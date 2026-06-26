// Admin vault-seeding (closes the encryption loop). Loads plaintext license
// codes into the vault as AVAILABLE rows, encrypting each at rest (codeCipher)
// and storing a keyed codeHash so the @@unique([variantId, codeHash]) constraint
// rejects duplicates WITHOUT the DB ever seeing plaintext.
import { encryptCode, codeHash } from '../../../../packages/security/src/crypto';

export interface SeedRow {
  codeCipher: string;
  codeHash: string;
}

export interface SeedRepository {
  /**
   * Insert AVAILABLE codes for a variant. Dedup on (variantId, codeHash):
   * rows whose codeHash already exists are skipped (ON CONFLICT DO NOTHING).
   * Returns how many were actually inserted.
   */
  insertCodes(variantId: string, rows: SeedRow[]): Promise<{ inserted: number }>;
}

export interface VaultSeederConfig {
  encryptionKey: Buffer | string; // 32-byte AES key
  hmacKey: string; // codeHash HMAC key
}

export interface SeedReport {
  received: number;
  invalid: number; // blank / whitespace-only, dropped
  duplicatesInBatch: number; // same code appeared twice in the upload
  inserted: number; // new rows persisted
  alreadyPresent: number; // valid+unique in batch but already in the vault
}

export class VaultSeeder {
  constructor(
    private readonly repo: SeedRepository,
    private readonly config: VaultSeederConfig,
  ) {}

  async seed(variantId: string, plaintextCodes: string[]): Promise<SeedReport> {
    const received = plaintextCodes.length;
    let invalid = 0;

    // Normalize + drop blanks.
    const cleaned: string[] = [];
    for (const raw of plaintextCodes) {
      const code = (raw ?? '').trim();
      if (code.length === 0) invalid++;
      else cleaned.push(code);
    }

    // Dedup within the batch by codeHash (so one upload can't carry the same
    // code twice and waste a vault slot).
    const seen = new Set<string>();
    const rows: SeedRow[] = [];
    let duplicatesInBatch = 0;
    for (const code of cleaned) {
      const hash = codeHash(code, this.config.hmacKey);
      if (seen.has(hash)) {
        duplicatesInBatch++;
        continue;
      }
      seen.add(hash);
      rows.push({ codeCipher: encryptCode(code, this.config.encryptionKey), codeHash: hash });
    }

    const { inserted } = rows.length > 0 ? await this.repo.insertCodes(variantId, rows) : { inserted: 0 };

    return {
      received,
      invalid,
      duplicatesInBatch,
      inserted,
      alreadyPresent: rows.length - inserted, // unique-in-batch but already in DB
    };
  }
}
