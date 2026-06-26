import { defineConfig } from 'vitest/config';

// DB smoke suite — opt-in. Requires the Postgres container + a migrated schema.
//   docker compose -f infra/docker/docker-compose.yml up -d
//   npx prisma migrate dev --schema packages/db/prisma/schema.prisma
//   npx vitest run -c vitest.db.config.ts
export default defineConfig({
  test: {
    include: ['**/*.dbtest.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
