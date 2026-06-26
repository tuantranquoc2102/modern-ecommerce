import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import { describe, it, expect } from 'vitest';
import { registerSeedRoutes } from './seed-route';
import { VaultSeeder, type SeedRepository, type SeedRow } from '../vault/seeder';

const KEY = randomBytes(32);

function buildApp() {
  const rows = new Map<string, SeedRow>();
  const repo: SeedRepository = {
    async insertCodes(variantId, batch) {
      let inserted = 0;
      for (const r of batch) {
        const k = `${variantId}:${r.codeHash}`;
        if (!rows.has(k)) { rows.set(k, r); inserted++; }
      }
      return { inserted };
    },
  };
  const seeder = new VaultSeeder(repo, { encryptionKey: KEY, hmacKey: 'h' });
  const app = Fastify();
  registerSeedRoutes(app, { seeder, authorizeAdmin: (req) => req.headers['x-admin'] === 'yes' });
  return { app, rows };
}

describe('POST /admin/variants/:id/license-codes', () => {
  it('seeds codes and returns a count-only report (no codes echoed)', async () => {
    const { app, rows } = buildApp();
    const res = await app.inject({
      method: 'POST', url: '/admin/variants/v1/license-codes',
      headers: { 'x-admin': 'yes' }, payload: { codes: ['A', 'B', 'A'] },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({ received: 3, duplicatesInBatch: 1, inserted: 2 });
    expect(JSON.stringify(body)).not.toContain('"A"'); // plaintext never returned
    expect(rows.size).toBe(2);
    await app.close();
  });

  it('403 without admin authorization', async () => {
    const { app } = buildApp();
    const res = await app.inject({ method: 'POST', url: '/admin/variants/v1/license-codes', payload: { codes: ['A'] } });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it('400 when codes is not an array of strings', async () => {
    const { app } = buildApp();
    const res = await app.inject({
      method: 'POST', url: '/admin/variants/v1/license-codes',
      headers: { 'x-admin': 'yes' }, payload: { codes: [1, 2] },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });
});
