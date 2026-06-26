import { describe, it, expect } from 'vitest';
import { relayOutboxBatch, type OutboxRow, type OutboxRelayPort, type BusSender } from './outbox-relay';

class FakeOutbox implements OutboxRelayPort {
  constructor(public rows: OutboxRow[]) {}
  published: string[] = [];
  async claimUnpublished(limit: number) { return this.rows.slice(0, limit); }
  async markPublished(ids: string[]) { this.published.push(...ids); }
}

const row = (id: string): OutboxRow => ({ id, aggregateType: 'Order', aggregateId: 'o', eventType: 'ORDER.PAID', payload: { id } });

describe('relayOutboxBatch', () => {
  it('sends each unpublished row to the bus and marks them published', async () => {
    const store = new FakeOutbox([row('a'), row('b')]);
    const sent: string[] = [];
    const bus: BusSender = { async send(type) { sent.push(type); } };
    const n = await relayOutboxBatch(store, bus);
    expect(n).toBe(2);
    expect(sent).toEqual(['ORDER.PAID', 'ORDER.PAID']);
    expect(store.published).toEqual(['a', 'b']);
  });

  it('returns 0 and marks nothing when the outbox is empty', async () => {
    const store = new FakeOutbox([]);
    const bus: BusSender = { async send() {} };
    expect(await relayOutboxBatch(store, bus)).toBe(0);
    expect(store.published).toEqual([]);
  });

  it('does NOT mark rows that failed to send (re-tried next poll)', async () => {
    const store = new FakeOutbox([row('a'), row('b')]);
    const bus: BusSender = { async send(_t, p) { if ((p as { id: string }).id === 'b') throw new Error('bus down'); } };
    await expect(relayOutboxBatch(store, bus)).rejects.toThrow('bus down');
    expect(store.published).toEqual([]); // 'a' sent but markPublished never reached → safe re-send
  });
});
