// Outbox relay: drains unpublished OutboxEvent rows to the real event bus and
// marks them published. Runs as a background poller (mirrors 000_atomic.sql §3).
// At-least-once delivery to the bus; consumers dedupe on eventId (P6).

export interface OutboxRow {
  id: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: unknown;
}

export interface OutboxRelayPort {
  /** Claim a batch of unpublished rows (SELECT ... FOR UPDATE SKIP LOCKED). */
  claimUnpublished(limit: number): Promise<OutboxRow[]>;
  /** Mark rows published after a successful bus send. */
  markPublished(ids: string[]): Promise<void>;
}

export interface BusSender {
  send(eventType: string, payload: unknown): Promise<void>;
}

/** Drain one batch. Returns the number of events relayed. */
export async function relayOutboxBatch(
  store: OutboxRelayPort,
  bus: BusSender,
  limit = 100,
): Promise<number> {
  const rows = await store.claimUnpublished(limit);
  if (rows.length === 0) return 0;

  const delivered: string[] = [];
  for (const row of rows) {
    await bus.send(row.eventType, row.payload);
    delivered.push(row.id);
  }
  // Only mark what actually made it to the bus, so a mid-batch failure re-tries
  // the remainder on the next poll rather than dropping it.
  await store.markPublished(delivered);
  return delivered.length;
}
