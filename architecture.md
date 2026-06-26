# Hybrid E-Commerce Engine — System Architecture

> **Status:** Step 1 — C4 Context & Container architecture + interface contracts
> **Stack:** TypeScript · Node.js · React · TailwindCSS · PostgreSQL · Redis · S3 · Event Bus
> **Scope:** Unified core serving `PHYSICAL` and `DIGITAL` fulfillment from a single order pipeline.

---

## 1. Architecture Principles

| # | Principle | Consequence |
|---|-----------|-------------|
| P1 | **One order pipeline, two fulfillment streams** | A single `Order` aggregate fans out to physical *and* digital workers after payment. No parallel checkout codebases. |
| P2 | **Payment is the only source of truth for "paid"** | Fulfillment is triggered *exclusively* by a verified, idempotent `ORDER.PAID` event — never by a synchronous gateway response. |
| P3 | **Digital assets are never addressable directly** | S3 keys, license codes, and file paths are opaque internal references. Customers only ever receive short-lived, signed, revocable tokens. |
| P4 | **Checkout shape is derived, not configured** | The cart's product-type composition (`DIGITAL` / `PHYSICAL` / `MIXED`) deterministically drives which checkout steps render — there is no manual toggle. |
| P5 | **Concurrency-safe inventory** | License/code vault assignment and stock decrement use atomic DB primitives (`SELECT … FOR UPDATE SKIP LOCKED`) — no double-issue under load. |
| P6 | **Trust boundaries are explicit** | Every inbound webhook crosses a verification boundary (HMAC-SHA256 + idempotency key) before it can mutate state. |

---

## 2. C4 Level 1 — System Context

```mermaid
C4Context
  title System Context — Hybrid E-Commerce Engine

  Person(customer, "Customer", "Buys physical and/or digital products")
  Person(opsAdmin, "Operations / Catalog Admin", "Manages products, license vault, orders")

  System(ecom, "Hybrid E-Commerce Engine", "Unified core for physical + digital commerce")

  System_Ext(momo, "MoMo", "VN wallet: App-to-App, QR, Web")
  System_Ext(vietqr, "VietQR / NAPAS", "National interbank dynamic QR")
  System_Ext(stripe, "Stripe", "International cards / tokens")
  System_Ext(paypal, "PayPal", "International wallet / checkout")
  System_Ext(ghtkghn, "GHTK / GHN", "VN logistics & last-mile delivery")
  System_Ext(s3, "AWS S3", "Encrypted digital asset object store")
  System_Ext(email, "Email Provider", "Transactional delivery (SES/Postmark)")

  Rel(customer, ecom, "Browses, checks out, downloads assets", "HTTPS")
  Rel(opsAdmin, ecom, "Manages catalog & vault", "HTTPS")

  Rel(ecom, momo, "Create payment / receive webhook", "HTTPS + HMAC")
  Rel(ecom, vietqr, "Generate dynamic QR", "HTTPS")
  Rel(ecom, stripe, "PaymentIntent / webhook", "HTTPS + HMAC")
  Rel(ecom, paypal, "Order capture / webhook", "HTTPS + HMAC")
  Rel(ecom, ghtkghn, "Create shipment / track", "HTTPS + webhook")
  Rel(ecom, s3, "Store assets / mint signed URLs", "HTTPS + SigV4")
  Rel(ecom, email, "Dispatch keys & links", "HTTPS")

  UpdateLayoutConfig($c4ShapeInRow="3", $c4BoundaryInRow="2")
```

---

## 3. C4 Level 2 — Container Diagram

```mermaid
C4Container
  title Container Diagram — Hybrid E-Commerce Engine

  Person(customer, "Customer")
  Person(opsAdmin, "Ops / Catalog Admin")

  System_Boundary(ecom, "Hybrid E-Commerce Engine") {
    Container(web, "Storefront + Dashboard", "React 19 + Tailwind", "Adaptive checkout, dual-pane customer asset hub")
    Container(bff, "API Gateway / BFF", "Node.js (Fastify)", "AuthN/Z, request shaping, rate limiting")

    Container(catalog, "Catalog Service", "Node.js + TS", "Hybrid products, variants, stock, license vault")
    Container(checkout, "Cart & Checkout Orchestrator", "Node.js + TS", "Derives checkout shape, pricing, shipping rates")
    Container(payments, "Payment Service", "Node.js + TS", "MoMo, VietQR, Stripe, PayPal; webhook verification")
    Container(fulfillment, "Fulfillment Worker", "Node.js + TS", "Consumes ORDER.PAID; splits physical/digital streams")
    Container(assets, "Digital Asset & License Service", "Node.js + TS", "Signed URLs, code vault checkout, abuse guard")
    Container(notify, "Notification Service", "Node.js + TS", "Async email dispatch of keys & links")

    ContainerDb(db, "PostgreSQL", "Relational", "Products, orders, payments, vault, fulfillment ledger")
    ContainerDb(redis, "Redis", "In-memory", "Idempotency keys, distributed locks, signed-URL counters")
    ContainerQueue(bus, "Event Bus", "Kafka / SQS", "ORDER.PAID, FULFILL.* domain events")
  }

  System_Ext(gateways, "Payment Gateways", "MoMo / VietQR / Stripe / PayPal")
  System_Ext(logistics, "GHTK / GHN")
  System_Ext(s3, "AWS S3")
  System_Ext(email, "Email Provider")

  Rel(customer, web, "Uses", "HTTPS")
  Rel(opsAdmin, web, "Manages", "HTTPS")
  Rel(web, bff, "JSON/REST", "HTTPS")

  Rel(bff, catalog, "Product & cart reads", "REST")
  Rel(bff, checkout, "Cart ops, place order", "REST")
  Rel(bff, payments, "Create payment intent", "REST")
  Rel(bff, assets, "Request download token", "REST")

  Rel(checkout, catalog, "Validate stock / price", "REST")
  Rel(checkout, payments, "CreatePaymentIntent", "REST (sync contract)")

  Rel(gateways, payments, "Webhook callback", "HTTPS + HMAC-SHA256")
  Rel(payments, bus, "Publish ORDER.PAID", "async event")
  Rel(payments, db, "Persist payment log + idempotency", "SQL")
  Rel(payments, redis, "Idempotency key check", "RESP")

  Rel(bus, fulfillment, "Consume ORDER.PAID", "async event")
  Rel(fulfillment, logistics, "Create shipment / label", "REST")
  Rel(fulfillment, assets, "Allocate license / mint asset grant", "REST")
  Rel(fulfillment, bus, "Publish FULFILL.DIGITAL.READY", "async event")
  Rel(bus, notify, "Consume FULFILL.* ", "async event")

  Rel(assets, db, "Atomic code vault checkout", "SQL (FOR UPDATE SKIP LOCKED)")
  Rel(assets, redis, "Signed-URL attempt/geo counters", "RESP")
  Rel(assets, s3, "Mint SigV4 signed URL", "HTTPS")
  Rel(notify, email, "Send transactional email", "HTTPS")

  UpdateLayoutConfig($c4ShapeInRow="3", $c4BoundaryInRow="1")
```

---

## 4. C4 Level 3 (focus) — Checkout ⇄ Payments ⇄ Fulfillment

```mermaid
sequenceDiagram
    autonumber
    actor C as Customer
    participant CK as Checkout Orchestrator
    participant PAY as Payment Service
    participant GW as Gateway (MoMo/Stripe/…)
    participant BUS as Event Bus
    participant FUL as Fulfillment Worker
    participant ASSET as Asset/License Svc
    participant LOG as Logistics (GHTK/GHN)
    participant NOTI as Notification Svc

    C->>CK: POST /checkout (cart, contact, [address])
    CK->>CK: derive shape (DIGITAL|PHYSICAL|MIXED)
    CK->>PAY: CreatePaymentIntent {orderId, amount, methods}
    PAY-->>CK: {paymentId, redirect|qr|clientSecret}
    CK-->>C: render gateway handoff

    C->>GW: pay
    GW-->>PAY: webhook {event, signature}
    PAY->>PAY: verify HMAC-SHA256 + idempotency key
    PAY->>BUS: publish ORDER.PAID {orderId}

    BUS-->>FUL: ORDER.PAID
    par Stream 1 — Physical
        FUL->>LOG: create shipment, get tracking
        FUL->>BUS: FULFILL.PHYSICAL.AWAITING_PICKUP
    and Stream 2 — Digital
        FUL->>ASSET: allocate license / mint grant
        ASSET->>ASSET: atomic vault checkout (SKIP LOCKED)
        FUL->>BUS: FULFILL.DIGITAL.READY {grantId}
    end
    BUS-->>NOTI: FULFILL.* 
    NOTI->>C: email keys + signed links
```

---

## 5. Interface Contracts (the Step-1 deliverable)

These are the **stable seams** between the three core bounded contexts. Downstream steps (DB schema, TDD, implementation) build *against* these contracts.

### 5.1 Checkout → Payments (synchronous REST)

```http
POST /internal/payments/intents
Content-Type: application/json
Idempotency-Key: <orderId>          # safe retry
```

```typescript
// Request
interface CreatePaymentIntent {
  orderId: string;                  // UUID, idempotency anchor
  amountMinor: number;              // integer minor units (VND has no minor → *1)
  currency: 'VND' | 'USD';
  method: 'MOMO' | 'VIETQR' | 'STRIPE' | 'PAYPAL';
  channel?: 'APP' | 'QR' | 'WEB';   // MoMo sub-flow selector
  customer: { email: string; phone?: string };
  returnUrl: string;
}

// Response (shape varies by method — discriminated union)
type PaymentIntentResult =
  | { paymentId: string; method: 'MOMO';   action: { kind: 'REDIRECT'; url: string } }
  | { paymentId: string; method: 'VIETQR'; action: { kind: 'QR'; payload: string; expiresAt: string } }
  | { paymentId: string; method: 'STRIPE'; action: { kind: 'CLIENT_SECRET'; clientSecret: string } }
  | { paymentId: string; method: 'PAYPAL'; action: { kind: 'APPROVE'; approveUrl: string } };
```

### 5.2 Payments → World: the `ORDER.PAID` domain event (async, the ONLY fulfillment trigger)

```typescript
interface OrderPaidEvent {
  type: 'ORDER.PAID';
  eventId: string;                  // dedupe key for consumers
  occurredAt: string;               // ISO-8601
  orderId: string;
  paymentId: string;
  method: 'MOMO' | 'VIETQR' | 'STRIPE' | 'PAYPAL';
  amountMinor: number;
  currency: 'VND' | 'USD';
  lines: Array<{
    sku: string;
    productType: 'PHYSICAL' | 'DIGITAL';
    quantity: number;
  }>;
}
```

> **Idempotency guarantee:** Payments persists `(provider, providerEventId)` uniquely. A replayed webhook verifies but never re-publishes `ORDER.PAID`. Consumers additionally dedupe on `eventId`.

### 5.3 Webhook inbound security contract (Payments boundary)

```typescript
interface InboundWebhook {
  rawBody: Buffer;                  // verify signature over RAW bytes, pre-parse
  signatureHeader: string;         // e.g. X-Signature / Stripe-Signature
  // Verification: HMAC-SHA256(rawBody, providerSecret) === decode(signatureHeader)
  //               timingSafeEqual; reject if skew > 5 min; idempotency-key required
}
```

### 5.4 Fulfillment → Asset/License Service (digital stream)

```typescript
// Atomic allocation — never returns the same code twice
interface AllocateDigitalGrant {
  orderId: string;
  orderLineId: string;
  sku: string;
}
interface DigitalGrant {
  grantId: string;
  kind: 'LICENSE_CODE' | 'SIGNED_FILE';
  // For LICENSE_CODE: the code is stored, NOT returned here; surfaced via reveal endpoint.
  // For SIGNED_FILE: token minted on-demand at download time, never persisted as a URL.
  expiresAt: string;                // grant validity window
}

// On-demand signed URL (never stored; minted per click)
interface MintSignedUrl {
  grantId: string;
  customerId: string;
  requestGeo: string;               // for abuse guard
}
interface SignedUrl {
  url: string;
  expiresAt: string;                // ≤ 24h
  attemptsRemaining: number;        // ≤ 3
}
```

### 5.5 Fulfillment → Logistics (physical stream)

```typescript
interface CreateShipment {
  orderId: string;
  provider: 'GHTK' | 'GHN';
  toAddress: ShippingAddress;
  parcels: Array<{ sku: string; quantity: number; weightGram: number }>;
}
interface ShipmentResult {
  trackingNumber: string;
  labelUrl: string;
  status: 'AWAITING_PICKUP';
}
```

---

## 6. Adaptive Checkout Decision (derived shape — P4)

```mermaid
flowchart TD
    A[Cart finalized] --> B{Inspect line item types}
    B -->|all DIGITAL| D[DIGITAL shape]
    B -->|any PHYSICAL| P[PHYSICAL / MIXED shape]
    D --> D1[Require: email / phone only]
    D --> D2[Strip: address, ship method, ship cost]
    D --> D3[total = items + tax]
    P --> P1[Require: multi-step shipping address]
    P --> P2[Compute dynamic shipping rates]
    P --> P3[total = items + tax + shipping]
    D3 --> PAY[Hand off to Payment Service]
    P3 --> PAY
```

---

## 7. Key Domain Aggregates (preview for Step 2 — DB design)

| Aggregate | Responsibility | Concurrency primitive |
|-----------|----------------|-----------------------|
| `Product` (+ `Variant`) | `PHYSICAL`/`DIGITAL` flag, shared parent, independent stock counters | row-level stock decrement |
| `DigitalAsset` | opaque S3 key reference, encryption metadata | — |
| `LicenseVault` | ledger of unique unassigned codes | `SELECT … FOR UPDATE SKIP LOCKED` |
| `Order` (+ `OrderLine`) | unified order, derived shape, status machine | optimistic version |
| `PaymentLog` | per-attempt log, `(provider, providerEventId)` unique | unique constraint = idempotency |
| `FulfillmentRecord` | per-stream status (`AWAITING_PICKUP`, `DIGITAL_READY`) | per-line state |
| `DownloadGrant` | token attempts, expiry, geo-abuse counters | Redis atomic INCR |

---

## 8. Cross-Cutting Concerns

- **AuthN/Z** at BFF (JWT/session); internal service calls use mTLS or signed service tokens.
- **Secrets**: gateway HMAC secrets + S3 SigV4 keys in a vault, never in env-committed files.
- **Observability**: OpenTelemetry traces span checkout → payment → fulfillment via `orderId` correlation.
- **Idempotency** is a first-class architectural element, not an afterthought (P2/P6).
- **Abuse Guard (P3)**: signed-URL access locked when concurrent geo-distributed requests hit one grant.
