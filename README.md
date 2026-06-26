# Hybrid E-Commerce Platform

A modern commerce engine that natively handles **physical and digital products from a single unified order pipeline** — adaptive checkout, four payment gateways, idempotent webhooks, concurrent-safe fulfillment, atomic license-vault delivery, and a signed-download customer hub.

Built TypeScript-first (Node.js · React · TailwindCSS · Prisma/PostgreSQL) with tests at every seam: **172 unit tests + 11 live-Postgres tests**, a Vite storefront, and a Dockerized two-process backend on a ~330 MB slim image.

> Architecture deep-dive (C4 diagrams + interface contracts): [`architecture.md`](./architecture.md)

---

## Contents
- [What it does](#what-it-does)
- [Architecture at a glance](#architecture-at-a-glance)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Prerequisites](#prerequisites)
- [Quick start (Docker)](#quick-start-docker)
- [Local development](#local-development)
- [Testing](#testing)
- [Payment gateways](#payment-gateways)
- [Configuration](#configuration)
- [Production build](#production-build)

---

## What it does

### A. Catalog & License Vault
- Unified `Product` with per-`Variant` `PHYSICAL` / `DIGITAL` type — one parent can hold a physical book **and** a digital audiobook with independent stock.
- **License/code vault** with encryption-at-rest (AES-256-GCM `codeCipher` + keyed `codeHash` for duplicate detection without decryption).
- **Atomic checkout** under high concurrency via `SELECT … FOR UPDATE SKIP LOCKED` — no duplicate key assignment.
- Digital assets referenced by opaque S3 keys, never exposed as raw strings.

### B. Adaptive Checkout
- Checkout shape is **derived** from cart composition, not configured:
  - `DIGITAL`-only → shipping forms/costs stripped, contact only.
  - `PHYSICAL` / `MIXED` → multi-step address + dynamic shipping.
- Shape-aware pricing: a digital cart **structurally cannot** accrue shipping.

### C. Payments (four gateways, each with its real scheme)
| Gateway | Region | Mechanism |
|---|---|---|
| **Stripe** | International (USD) | PaymentIntent + `t=,v1=` HMAC over raw bytes |
| **PayPal** | International (USD) | OAuth2 + Orders v2 + cert-based webhook verify API |
| **MoMo** | Vietnam (VND) | Field-ordered HMAC; App-to-App / QR / Web channels |
| **VietQR** | Vietnam (VND) | EMVCo TLV + CRC-16 QR + bank-credit reconciliation |

All webhooks are **idempotent** (unique-constraint dedupe) and write `ORDER.PAID` to a **transactional outbox** in the same DB transaction — exactly-once.

### D. Multi-Stream Fulfillment
- On `ORDER.PAID`, the order splits into two independent streams:
  - **Physical** → GHTK/GHN shipment (with failover) → `AWAITING_PICKUP`.
  - **Digital** → atomic vault checkout → time-bound signed download → `DIGITAL_READY`.
- Idempotent per `(orderLine, stream)`; failures isolate and retry.
- A **lease-based, multi-worker-safe outbox relay** drains events (validated under concurrency).

### E. Customer Asset Hub
- Dual-pane dashboard: digital library (blur/reveal license keys, download triggers) + physical orders (tracking timeline).
- **Owner-only reveal** endpoint (decrypt on demand, no enumeration).
- **Geo-velocity abuse guard** locks signed URLs hit from too many regions.

---

## Architecture at a glance

```
Storefront (React/Vite)
      │  POST /payments/<gateway>/intents
      ▼
Gateway API (Fastify) ──► PaymentProvider ──► gateway (Stripe/PayPal/MoMo/VietQR)
      ▲  webhook/IPN                                   │
      └───────────── verify + idempotency ─────────────┘
                          │  persistWebhook  (TXN: WebhookEvent + OutboxEvent)
                          ▼
                  PostgreSQL  ◄── outbox ──┐
                                           │  lease-based SKIP LOCKED claim
                          ┌──── Relay Worker (drains ORDER.PAID) ────┐
                          ▼                                          ▼
                 Physical: GHTK/GHN                        Digital: vault checkout
                 → AWAITING_PICKUP                          → signed URL / license
                                                            → DIGITAL_READY
```

The gateway and relay worker are **two independently-deployable processes** joined by the transactional outbox, so the API stays responsive while fulfillment runs async.

---

## Tech stack

- **Language:** TypeScript (strict), Node.js 20
- **Backend:** Fastify, Prisma 6 + PostgreSQL
- **Frontend:** React 19 + Vite 5 + Tailwind CSS 4
- **Payments:** Stripe SDK, PayPal Orders v2, MoMo v2, VietQR (EMVCo)
- **Testing:** Vitest (unit + live-DB integration)
- **Build/deploy:** esbuild bundles, multi-stage Docker, docker-compose

---

## Project structure

```
modern-ecommerce/
├── architecture.md                 # C4 diagrams + interface contracts
├── apps/storefront/                # React + Tailwind storefront (Vite)
│   └── src/features/{checkout,dashboard}/
├── services/
│   ├── gateway-api/                # buildServer + dev/prod entries + relay worker
│   ├── catalog/                    # vault seeding (encrypt + dedupe)
│   ├── checkout/                   # cart-shape derivation + pricing
│   ├── payments/                   # providers/{stripe,paypal,momo,vietqr}, webhooks, outbox
│   ├── fulfillment/                # ORDER.PAID consumer, streams, logistics
│   └── assets/                     # license reveal, signed URLs, abuse guard
├── packages/
│   ├── db/prisma/                  # schema.prisma + migrations
│   └── security/                   # HMAC verify + AES-256-GCM crypto
├── infra/docker/                   # Dockerfile (multi-stage) + docker-compose.yml
└── e2e/                            # full-lifecycle live-Postgres test
```

---

## Prerequisites

- **Node.js 20+** and npm
- **Docker** + Docker Compose (for Postgres / the full stack)
- (optional) a local PostgreSQL if you prefer not to use Docker

```bash
npm install
```

---

## Quick start (Docker)

Brings up Postgres, applies migrations, and runs the gateway API + relay worker:

```bash
docker compose -f infra/docker/docker-compose.yml up -d --build

curl localhost:3000/health          # {"ok":true}
curl -X POST localhost:3000/payments/vietqr/intents \
  -H 'content-type: application/json' \
  -d '{"orderId":"o1","amountMinor":50000,"currency":"VND","customer":{"email":"a@b.c"},"returnUrl":"r"}'

docker compose -f infra/docker/docker-compose.yml down     # add -v to wipe data
```

The compose env uses **dev placeholders** — override with real secrets (`env_file` / secrets) for anything real.

---

## Local development

### 1. Start Postgres + apply the schema
```bash
docker compose -f infra/docker/docker-compose.yml up -d postgres
# .env points DATABASE_URL at localhost:5433 (see .env.example)
npx prisma migrate dev --schema packages/db/prisma/schema.prisma
```

### 2. Run the backend (dev gateway — fakes the gateways, no credentials needed)
```bash
npx vite-node services/gateway-api/src/dev-server.ts        # → :3000
```

### 3. Run the storefront (proxies /payments, /assets, /admin → :3000)
```bash
npm run dev --workspace @ecom/storefront                    # → :5173
```

Open http://localhost:5173 — toggle the cart (digital/physical/mixed) to see adaptive checkout, and the currency (USD/VND) to see the gateway selector filter methods.

---

## Testing

```bash
# Unit + component-logic tests (no database needed)
npx vitest run

# Live-Postgres integration tests (requires the DB up + migrated)
docker compose -f infra/docker/docker-compose.yml up -d postgres
npx prisma migrate dev --schema packages/db/prisma/schema.prisma
npx vitest run -c vitest.db.config.ts
```

The live suite covers the full order lifecycle (checkout → gateway → webhook → outbox → fulfillment → reveal), the atomic vault checkout under real concurrency, and the multi-worker outbox relay.

---

## Payment gateways

Each gateway exposes a create-intent endpoint and a webhook/IPN endpoint, normalized to one `PaymentProvider` contract:

| Method | Create endpoint | Webhook |
|---|---|---|
| Stripe | `POST /payments/stripe/intents` | `POST /payments/stripe/webhook` |
| PayPal | `POST /payments/paypal/orders` | `POST /payments/paypal/webhook` |
| MoMo | `POST /payments/momo/intents` | `POST /payments/momo/ipn` |
| VietQR | `POST /payments/vietqr/intents` | `POST /payments/vietqr/bank-webhook` |

The response is a discriminated `action`: `CLIENT_SECRET` (Stripe), `APPROVE` (PayPal), `REDIRECT` (MoMo web/app), or `QR` (VietQR / MoMo QR) — the storefront renders per `action.kind`.

---

## Configuration

Copy `.env.example` → `.env` and fill in. The production server **fails fast** if any required var is missing. Key groups:

- `DATABASE_URL`
- `LICENSE_ENC_KEY` (64 hex = AES-256) · `LICENSE_HMAC_KEY` · `ADMIN_API_TOKEN`
- `STRIPE_*`, `PAYPAL_*`, `MOMO_*`, `VIETQR_*`
- Relay worker: `RELAY_POLL_MS`, `SIGNED_URL_SECRET`, `SIGNED_URL_BASE_URL`, optional `GHN_*`

See [`.env.example`](./.env.example) for the full list.

---

## Production build

The Docker image is multi-stage: a `build` stage generates the Prisma client and esbuild-bundles the entrypoints; the `runtime` stage ships **only** the bundle + `@prisma/client` (~330 MB, no CLI/source/dev deps). Migrations run from the `migrate` stage.

```bash
# Bundle the entrypoints (used by the Docker build)
npm run bundle           # → dist/gateway.cjs, dist/worker.cjs

# Run directly (with real env set)
npm run db:migrate       # prisma migrate deploy
npm run start:gateway    # gateway API
npm run start:worker     # outbox relay worker
```

---

## License

Private / unpublished.
