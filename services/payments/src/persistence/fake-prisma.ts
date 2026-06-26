// In-memory Prisma double for tests: enforces the WebhookEvent unique constraint
// and simulates interactive-transaction rollback (restore-on-throw), so the
// exactly-once guarantee can be tested without a live Postgres.
import type {
  PrismaClientLike,
  PrismaTxClient,
  WebhookEventCreate,
  OutboxEventCreate,
} from './prisma-webhook';

interface StoredWebhook extends WebhookEventCreate {
  id: string;
}
interface StoredOutbox extends OutboxEventCreate {
  id: string;
  publishedAt: string | null;
}

export class FakePrisma implements PrismaClientLike {
  webhookEvents = new Map<string, StoredWebhook>(); // key: provider:providerEventId
  outboxEvents: StoredOutbox[] = [];
  private seq = 0;

  /** Forces the next webhookEvent.create to throw P2002 (simulates a lost race). */
  forceCreateConflict = false;

  private key(provider: string, providerEventId: string) {
    return `${provider}:${providerEventId}`;
  }

  webhookEvent = {
    findUnique: async (args: {
      where: { provider_providerEventId: { provider: string; providerEventId: string } };
    }) => {
      const { provider, providerEventId } = args.where.provider_providerEventId;
      return this.webhookEvents.get(this.key(provider, providerEventId)) ?? null;
    },
    create: async (args: { data: WebhookEventCreate }) => {
      const k = this.key(args.data.provider, args.data.providerEventId);
      if (this.forceCreateConflict || this.webhookEvents.has(k)) {
        const err = new Error('Unique constraint failed') as Error & { code: string };
        err.code = 'P2002';
        throw err;
      }
      const row: StoredWebhook = { id: `wh_${++this.seq}`, ...args.data };
      this.webhookEvents.set(k, row);
      return { id: row.id };
    },
  };

  outboxEvent = {
    create: async (args: { data: OutboxEventCreate }) => {
      const row: StoredOutbox = { id: `ob_${++this.seq}`, publishedAt: null, ...args.data };
      this.outboxEvents.push(row);
      return { id: row.id };
    },
  };

  async $transaction<T>(fn: (tx: PrismaTxClient) => Promise<T>): Promise<T> {
    // Snapshot for rollback-on-throw.
    const snapWebhooks = new Map(this.webhookEvents);
    const snapOutbox = [...this.outboxEvents];
    try {
      return await fn(this);
    } catch (err) {
      this.webhookEvents = snapWebhooks;
      this.outboxEvents = snapOutbox;
      throw err;
    }
  }
}
