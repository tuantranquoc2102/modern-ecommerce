// License-code encryption-at-rest (schema: codeCipher + codeHash).
//   codeCipher = AES-256-GCM(plaintext)  — reversible, authenticated.
//   codeHash   = HMAC-SHA256(plaintext)  — deterministic, for uniqueness
//                checks without ever decrypting.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

const ALGO = 'aes-256-gcm';
const IV_LEN = 12;
const TAG_LEN = 16;

function toKey(key: Buffer | string): Buffer {
  const k = typeof key === 'string' ? Buffer.from(key, 'hex') : key;
  if (k.length !== 32) throw new Error('encryption key must be 32 bytes (256-bit)');
  return k;
}

/** Encrypt a license code. Output: base64(iv ‖ authTag ‖ ciphertext). */
export function encryptCode(plaintext: string, key: Buffer | string): string {
  const k = toKey(key);
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv(ALGO, k, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}

/** Decrypt; throws if the key is wrong or the ciphertext was tampered (GCM tag). */
export function decryptCode(payloadB64: string, key: Buffer | string): string {
  const k = toKey(key);
  const buf = Buffer.from(payloadB64, 'base64');
  const iv = buf.subarray(0, IV_LEN);
  const tag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const enc = buf.subarray(IV_LEN + TAG_LEN);
  const decipher = createDecipheriv(ALGO, k, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

/** Deterministic keyed hash for the @@unique([variantId, codeHash]) dedupe. */
export function codeHash(plaintext: string, hmacKey: string): string {
  return createHmac('sha256', hmacKey).update(plaintext).digest('hex');
}
