// Prisma-backed idempotency store + transactional outbox publisher (P2 + P6).
//
// Exactly-once is enforced at TWO layers:
//   1. seen() short-circuits the common replay case cleanly.
//   2. the WebhookEvent @@unique([provider, providerEventId]) is the hard
//      backstop: under a concurrent double-delivery, both requests may pass
//      seen()=false, but the loser's mark() insert throws P2002 and the WHOLE
//      transaction rolls back — including the OutboxEvent it just wrote. So
//      ORDER.PAID lands in the outbox at most once.
//
// Depends on a narrow Prisma port (structurally satisfied by the real client),
// so the logic is unit-testable without a live database.
import {
  processNormalizedEvent,
  type EventPublisher,
  type IdempotencyStore,
  type NormalizedEvent,
  type OrderPaidEvent,
  type WebhookOutcome,
} from '../webhooks/handler';

// ── Prisma port ──────────────────────────────────────────────────────────────

export interface WebhookEventCreate {
  provider: string;
  providerEventId: string;
  eventType: string;
  signatureValid: boolean;
  payload: unknown;
  paymentId?: string | null;
}

export interface OutboxEventCreate {
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: unknown;
}

export interface PrismaTxClient {
  webhookEvent: {
    findUnique(args: {
      where: { provider_providerEventId: { provider: string; providerEventId: string } };
    }): Promise<{ id: string } | null>;
    create(args: { data: WebhookEventCreate }): Promise<{ id: string }>;
  };
  outboxEvent: {
    create(args: { data: OutboxEventCreate }): Promise<{ id: string }>;
  };
}

export interface PrismaClientLike extends PrismaTxClient {
  $transaction<T>(fn: (tx: PrismaTxClient) => Promise<T>): Promise<T>;
}

export function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002';
}

// ── Store + Publisher (per-request, bound to one transaction) ────────────────

interface EventContext {
  eventType: string;
  payload: unknown;
  signatureValid: boolean;
}

export class PrismaIdempotencyStore implements IdempotencyStore {
  constructor(private readonly tx: PrismaTxClient, private readonly ctx: EventContext) {}

  async seen(provider: string, providerEventId: string): Promise<boolean> {
    const row = await this.tx.webhookEvent.findUnique({
      where: { provider_providerEventId: { provider, providerEventId } },
    });
    return row !== null;
  }

  async mark(provider: string, providerEventId: string): Promise<void> {
    // Insert the full audit row. Unique violation here = a concurrent duplicate.
    // (The provider's own payment ref lives in `payload`; the paymentId FK is an
    // internal Payment uuid, resolved separately, so it is left null here.)
    await this.tx.webhookEvent.create({
      data: {
        provider,
        providerEventId,
        eventType: this.ctx.eventType,
        signatureValid: this.ctx.signatureValid,
        payload: this.ctx.payload as object,
      },
    });
  }
}

export class PrismaOutboxPublisher implements EventPublisher {
  constructor(private readonly tx: PrismaTxClient) {}

  async publish(event: OrderPaidEvent): Promise<void> {
    await this.tx.outboxEvent.create({
      data: {
        aggregateType: 'Order',
        aggregateId: event.orderId,
        eventType: event.type, // 'ORDER.PAID'
        payload: event,
      },
    });
  }
}

// ── Transactional entry point ────────────────────────────────────────────────

export interface PersistWebhookInput {
  provider: string;
  ev: NormalizedEvent;
  eventType: string; // native gateway event type, for the audit row
  payload: unknown; // raw payload retained for dispute/audit
  signatureValid: boolean;
  occurredAtIso: string;
}

/**
 * Verify-then-persist: runs dedupe + outbox emit + audit insert atomically.
 * The caller has already verified the signature and normalized the event.
 */
export async function persistWebhook(
  prisma: PrismaClientLike,
  input: PersistWebhookInput,
): Promise<WebhookOutcome> {
  try {
    return await prisma.$transaction(async (tx) => {
      const store = new PrismaIdempotencyStore(tx, {
        eventType: input.eventType,
        payload: input.payload,
        signatureValid: input.signatureValid,
      });
      const publisher = new PrismaOutboxPublisher(tx);
      return processNormalizedEvent(input.provider, input.ev, store, publisher, input.occurredAtIso);
    });
  } catch (err) {
    // Lost the concurrency race: another delivery committed first. The unique
    // constraint rolled this transaction back (outbox write included).
    if (isUniqueViolation(err)) return { status: 'DUPLICATE' };
    throw err;
  }
}
