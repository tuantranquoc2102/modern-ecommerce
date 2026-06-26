import { createHmac } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { createHmacUrlSigner } from './url-signer';

const NOW_MS = 1_700_000_000_000;
const SECRET = 'edge_secret';

describe('createHmacUrlSigner', () => {
  const signer = createHmacUrlSigner({ baseUrl: 'https://cdn.shop', secret: SECRET, nowMs: () => NOW_MS });

  it('embeds an expiry and a verifiable HMAC signature, never the raw key alone', async () => {
    const url = await signer.sign({ storageKey: 'assets/ebook.pdf', bucket: 'b', expiresInSec: 3600 });
    const u = new URL(url);
    const exp = Number(u.searchParams.get('exp'));
    expect(exp).toBe(NOW_MS / 1000 + 3600);

    const expected = createHmac('sha256', SECRET).update(`assets/ebook.pdf.${exp}`).digest('hex');
    expect(u.searchParams.get('sig')).toBe(expected); // edge can re-verify
  });

  it('url-encodes each path segment but preserves the path structure', async () => {
    const url = await signer.sign({ storageKey: 'a b/c+d.zip', bucket: 'b', expiresInSec: 60 });
    expect(url).toContain('/a%20b/c%2Bd.zip?');
  });
});
