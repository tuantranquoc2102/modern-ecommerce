import { randomBytes } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { encryptCode, decryptCode, codeHash } from './crypto';

const KEY = randomBytes(32);
const HMAC_KEY = 'hmac_secret';

describe('encryptCode / decryptCode (AES-256-GCM)', () => {
  it('round-trips a license code', () => {
    const code = 'WIN10-PRO-7HJ2K-9QXZ4-MN3PL';
    expect(decryptCode(encryptCode(code, KEY), KEY)).toBe(code);
  });

  it('produces different ciphertext each time (random IV) for the same plaintext', () => {
    const code = 'ABC-123';
    expect(encryptCode(code, KEY)).not.toBe(encryptCode(code, KEY));
  });

  it('fails to decrypt with the wrong key', () => {
    const cipher = encryptCode('secret-code', KEY);
    expect(() => decryptCode(cipher, randomBytes(32))).toThrow();
  });

  it('detects tampering via the GCM auth tag', () => {
    const cipher = encryptCode('secret-code', KEY);
    const buf = Buffer.from(cipher, 'base64');
    buf[buf.length - 1] ^= 0xff; // flip a ciphertext byte
    expect(() => decryptCode(buf.toString('base64'), KEY)).toThrow();
  });

  it('rejects a key that is not 32 bytes', () => {
    expect(() => encryptCode('x', randomBytes(16))).toThrow(/32 bytes/);
  });
});

describe('codeHash', () => {
  it('is deterministic for the same input', () => {
    expect(codeHash('CODE-1', HMAC_KEY)).toBe(codeHash('CODE-1', HMAC_KEY));
  });
  it('differs for different inputs', () => {
    expect(codeHash('CODE-1', HMAC_KEY)).not.toBe(codeHash('CODE-2', HMAC_KEY));
  });
});
