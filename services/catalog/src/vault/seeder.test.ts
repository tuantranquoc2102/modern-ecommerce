import { randomBytes } from 'node:crypto';
import { describe, it, expect, beforeEach } from 'vitest';
import { VaultSeeder, type SeedRepository, type SeedRow } from './seeder';
import { decryptCode, codeHash } from '../../../../packages/security/src/crypto';

const KEY = randomBytes(32);
const HMAC = 'hmac_key';

/** Fake vault enforcing the @@unique([variantId, codeHash]) constraint. */
class FakeSeedRepo implements SeedRepository {
  rows = new Map<string, SeedRow & { variantId: string }>(); // key: variantId:codeHash
  async insertCodes(variantId: string, rows: SeedRow[]) {
    let inserted = 0;
    for (const r of rows) {
      const key = `${variantId}:${r.codeHash}`;
      if (this.rows.has(key)) continue; // ON CONFLICT DO NOTHING
      this.rows.set(key, { ...r, variantId });
      inserted++;
    }
    return { inserted };
  }
}

describe('VaultSeeder.seed', () => {
  let repo: FakeSeedRepo;
  let seeder: VaultSeeder;
  beforeEach(() => {
    repo = new FakeSeedRepo();
    seeder = new VaultSeeder(repo, { encryptionKey: KEY, hmacKey: HMAC });
  });

  it('encrypts each code at rest and stores a matching codeHash', async () => {
    const report = await seeder.seed('v1', ['KEY-AAA', 'KEY-BBB']);
    expect(report.inserted).toBe(2);

    const stored = [...repo.rows.values()];
    // codeCipher decrypts back to the original plaintext...
    const plaintexts = stored.map((r) => decryptCode(r.codeCipher, KEY)).sort();
    expect(plaintexts).toEqual(['KEY-AAA', 'KEY-BBB']);
    // ...and codeHash matches the keyed hash of the plaintext.
    const aaa = stored.find((r) => decryptCode(r.codeCipher, KEY) === 'KEY-AAA')!;
    expect(aaa.codeHash).toBe(codeHash('KEY-AAA', HMAC));
  });

  it('drops duplicate codes within a single upload', async () => {
    const report = await seeder.seed('v1', ['DUP', 'DUP', 'UNIQUE']);
    expect(report).toMatchObject({ received: 3, duplicatesInBatch: 1, inserted: 2, alreadyPresent: 0 });
    expect(repo.rows.size).toBe(2);
  });

  it('is idempotent: re-seeding the same codes inserts nothing (alreadyPresent)', async () => {
    await seeder.seed('v1', ['K1', 'K2']);
    const second = await seeder.seed('v1', ['K1', 'K2', 'K3']);
    expect(second).toMatchObject({ inserted: 1, alreadyPresent: 2 }); // only K3 is new
    expect(repo.rows.size).toBe(3);
  });

  it('counts the same code under a DIFFERENT variant as new (dedup is per-variant)', async () => {
    await seeder.seed('v1', ['SHARED']);
    const other = await seeder.seed('v2', ['SHARED']);
    expect(other.inserted).toBe(1);
    expect(repo.rows.size).toBe(2);
  });

  it('rejects blank / whitespace-only codes as invalid', async () => {
    const report = await seeder.seed('v1', ['  ', '', 'REAL']);
    expect(report).toMatchObject({ received: 3, invalid: 2, inserted: 1 });
  });

  it('trims surrounding whitespace before hashing/encrypting', async () => {
    await seeder.seed('v1', ['  PADDED  ']);
    const stored = [...repo.rows.values()][0];
    expect(decryptCode(stored.codeCipher, KEY)).toBe('PADDED');
  });
});
