import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import { describe, it, expect } from 'vitest';
import { registerRevealRoutes } from './reveal-route';
import { RevealService, type LicenseForReveal } from '../vault/reveal';
import { encryptCode } from '../../../../packages/security/src/crypto';

const KEY = randomBytes(32);
const OWNER = 'cust_owner';
const CODE = 'STEAM-KEY-12345-ABCDE';

function buildApp(lic: LicenseForReveal | null) {
  const service = new RevealService({ getLicenseForGrant: async () => lic }, KEY);
  const app = Fastify();
  // Stand-in auth: trust an X-Customer-Id header (BFF sets this in prod).
  registerRevealRoutes(app, {
    service,
    authenticate: (req) => (req.headers['x-customer-id'] as string) || null,
  });
  return app;
}

const license = (over: Partial<LicenseForReveal> = {}): LicenseForReveal => ({
  customerId: OWNER, kind: 'LICENSE_CODE', status: 'ACTIVE', codeCipher: encryptCode(CODE, KEY), ...over,
});

describe('GET /assets/grants/:grantId/license', () => {
  it('returns the decrypted code (200, no-store) for the owner', async () => {
    const app = buildApp(license());
    const res = await app.inject({ method: 'GET', url: '/assets/grants/g1/license', headers: { 'x-customer-id': OWNER } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ code: CODE });
    expect(res.headers['cache-control']).toBe('no-store');
    await app.close();
  });

  it('401 when unauthenticated', async () => {
    const app = buildApp(license());
    const res = await app.inject({ method: 'GET', url: '/assets/grants/g1/license' });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it('404 (not 403) when requested by a different customer — no enumeration', async () => {
    const app = buildApp(license());
    const res = await app.inject({ method: 'GET', url: '/assets/grants/g1/license', headers: { 'x-customer-id': 'attacker' } });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('410 for a revoked license', async () => {
    const app = buildApp(license({ status: 'REVOKED' }));
    const res = await app.inject({ method: 'GET', url: '/assets/grants/g1/license', headers: { 'x-customer-id': OWNER } });
    expect(res.statusCode).toBe(410);
    await app.close();
  });
});
