# Multi-stage deep-slim build.
#   build   : full deps → generate Prisma client (native engine) → esbuild bundle
#   migrate : = build (keeps the Prisma CLI + schema) → runs migrations
#   runtime : minimal — ONLY the esbuild bundle + @prisma/client + generated
#             .prisma. No Prisma CLI, no @prisma/engines, no tsx, no TS source,
#             no fastify/stripe in node_modules (they're inlined in the bundle).
#   Validated locally: this runtime filesystem is ~96MB of node_modules (vs 249MB
#   --omit=dev, vs 375MB full) and serves real traffic.

# ===== build =====
FROM node:20-slim AS build
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npx prisma generate --schema packages/db/prisma/schema.prisma
RUN npm run bundle

# ===== migrate (one-shot; has the Prisma CLI) =====
FROM build AS migrate
ENV NODE_ENV=production
CMD ["npm", "run", "db:migrate"]

# ===== runtime (slim serving image) =====
FROM node:20-slim AS runtime
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
# The bundle inlines fastify/stripe/app code; only the Prisma client + its
# generated engine are resolved from node_modules at runtime.
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules/@prisma/client ./node_modules/@prisma/client
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
EXPOSE 3000
# Gateway by default; the relay-worker overrides `command` in compose.
CMD ["node", "dist/gateway.cjs"]
