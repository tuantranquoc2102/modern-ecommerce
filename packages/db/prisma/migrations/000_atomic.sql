-- Concurrency-critical primitives (P5). Apply AFTER `prisma migrate deploy`.
-- These express guarantees Prisma's query builder cannot: SKIP LOCKED queues,
-- oversell-proof decrements, and idempotent attempt counters.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. ATOMIC LICENSE/CODE VAULT CHECKOUT
--    Pull exactly one AVAILABLE code for a variant under high concurrency.
--    SKIP LOCKED makes concurrent workers grab DIFFERENT rows instead of
--    blocking on the same one — no duplicate key assignment, no contention.
--    Run inside the same transaction that creates the DownloadGrant.
-- ─────────────────────────────────────────────────────────────────────────────
-- :variantId, :orderLineId  bind params
WITH picked AS (
  SELECT id
  FROM license_codes
  WHERE "variantId" = :variantId
    AND status = 'AVAILABLE'
  ORDER BY "createdAt"
  FOR UPDATE SKIP LOCKED
  LIMIT 1
)
UPDATE license_codes lc
SET status        = 'ASSIGNED',
    "orderLineId" = :orderLineId,
    "assignedAt"  = now()
FROM picked
WHERE lc.id = picked.id
RETURNING lc.id, lc."codeCipher";
-- 0 rows returned ⇒ vault exhausted ⇒ caller raises OUT_OF_STOCK (no partial state).

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. OVERSELL-PROOF PHYSICAL STOCK RESERVATION
--    Decrement only if enough free stock exists; the WHERE clause is the guard.
-- ─────────────────────────────────────────────────────────────────────────────
-- :variantId, :qty
UPDATE variants
SET "stockReserved" = "stockReserved" + :qty
WHERE id = :variantId
  AND type = 'PHYSICAL'
  AND ("stockOnHand" - "stockReserved") >= :qty
RETURNING id;
-- 0 rows ⇒ insufficient stock ⇒ reject the line.

-- On ORDER.PAID, convert reservation to a real decrement:
-- UPDATE variants
-- SET "stockOnHand" = "stockOnHand" - :qty,
--     "stockReserved" = "stockReserved" - :qty
-- WHERE id = :variantId;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. TRANSACTIONAL OUTBOX POLLER
--    Relay unpublished events to the bus; SKIP LOCKED lets multiple relay
--    workers run safely in parallel.
-- ─────────────────────────────────────────────────────────────────────────────
SELECT id, "aggregateType", "aggregateId", "eventType", payload
FROM outbox_events
WHERE "publishedAt" IS NULL
ORDER BY "createdAt"
FOR UPDATE SKIP LOCKED
LIMIT 100;
-- after successful publish:
-- UPDATE outbox_events SET "publishedAt" = now() WHERE id = ANY(:ids);

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. ABUSE-GUARD: ATOMIC DOWNLOAD ATTEMPT CLAIM
--    Increments attempts and returns the asset only while the grant is valid.
--    A single statement = no TOCTOU race between "check" and "consume".
-- ─────────────────────────────────────────────────────────────────────────────
-- :grantId
UPDATE download_grants
SET attempts = attempts + 1,
    status   = CASE WHEN attempts + 1 >= "maxAttempts" THEN 'EXHAUSTED' ELSE status END
WHERE id = :grantId
  AND status = 'ACTIVE'
  AND "expiresAt" > now()
  AND attempts < "maxAttempts"
RETURNING id, kind, "digitalAssetId", "licenseCodeId", attempts, "maxAttempts";
-- 0 rows ⇒ expired / exhausted / locked ⇒ deny. Geo-velocity locking
-- (concurrent distinct-geo hits) is applied in Redis before this statement runs.

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. RESERVATION SWEEP (release stale RESERVED licenses from abandoned carts)
-- ─────────────────────────────────────────────────────────────────────────────
UPDATE license_codes
SET status = 'AVAILABLE', "orderLineId" = NULL, "reservedAt" = NULL
WHERE status = 'RESERVED'
  AND "reservedAt" < now() - interval '30 minutes';
