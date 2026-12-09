import { Dexie, liveQuery, type Table } from 'dexie';
import { afterAttempt, afterReview, checkPayload, deliverWithLock, entryKey, newEntry, recentReceiptLimit, scopeKey,
  type CheckoutOutbox, type OutboxCommand, type OutboxEntry, type OutboxReceipt, type OutboxScope, type OutboxSnapshot,
  type ReceiptReference, type SyncOutcome } from './outbox-model.js';
export { OfflineStorage, offlineSalePayload, type BrowserDevice, type OfflineProof, type SignedGrant } from './offline.js';
export type { CheckoutOutbox, DesktopOutboxBridge, OutboxCommand, OutboxEntry, OutboxReceipt, OutboxScope,
  OutboxSnapshot, SyncOutcome } from './outbox-model.js';
export { DesktopOutbox } from './desktop-outbox.js';
export { SnapshotOutboxBridge, type SnapshotPersistence } from './snapshot-outbox.js';

export class Outbox<C extends OutboxCommand> implements CheckoutOutbox<C> {
  private readonly db: Dexie;
  private readonly entries: Table<OutboxEntry<C>, string>;
  private readonly acknowledgements: Table<{ scope: string; acceptedAt: number }, string>;
  private readonly receipts: Table<OutboxReceipt & { key: string; scope: string }, string>;

  constructor(name = 'pos-pro-outbox') {
    this.db = new Dexie(name);
    this.db.version(1).stores({ commands: 'key, scope' });
    this.db.version(2).stores({ acknowledgements: 'scope' });
    this.db.version(3).stores({ receipts: 'key, [scope+acceptedAt]' });
    this.entries = this.db.table('commands');
    this.acknowledgements = this.db.table('acknowledgements');
    this.receipts = this.db.table('receipts');
  }

  close() {
    this.db.close();
  }

  list(scope: OutboxScope) {
    return this.entries.where('scope').equals(scopeKey(scope)).sortBy('createdAt');
  }

  get(scope: OutboxScope, clientId: string) {
    return this.entries.get(entryKey(scope, clientId));
  }

  private receiptsFor(scope: string) {
    return this.receipts.where('[scope+acceptedAt]').between([scope, Dexie.minKey], [scope, Dexie.maxKey]).reverse();
  }

  snapshot(scope: OutboxScope): Promise<OutboxSnapshot<C>> {
    return this.db.transaction('r', this.entries, this.acknowledgements, this.receipts, async () => {
      const key = scopeKey(scope);
      const [entries, last, receipts] = await Promise.all([
        this.list(scope), this.acknowledgements.get(key), this.receiptsFor(key).limit(recentReceiptLimit).toArray(),
      ]);
      return {
        entries,
        lastAcceptedAt: last?.acceptedAt,
        receipts: receipts.map(({ id, number, acceptedAt }): OutboxReceipt => ({ id, number, acceptedAt })),
      };
    });
  }

  observe(scope: OutboxScope) {
    return liveQuery(() => this.snapshot(scope));
  }

  async enqueue(scope: OutboxScope, command: C) {
    await this.db.transaction('rw', this.entries, async () => {
      const existing = await this.get(scope, command.clientId);
      if (existing) {
        checkPayload(existing.command, command);
        return;
      }
      await this.entries.add(newEntry(scope, command));
    });
  }

  async recordReviewCheck(scope: OutboxScope, clientId: string, resolution?: string | null) {
    await this.db.transaction('rw', this.entries, async () => {
      const entry = await this.get(scope, clientId);
      if (entry?.state === 'review') {
        await this.entries.put(afterReview(entry, resolution));
      }
    });
  }

  async deliver<R extends ReceiptReference>(
    scope: OutboxScope,
    clientId: string,
    send: (command: C) => Promise<SyncOutcome<R>>,
    force = false,
  ): Promise<SyncOutcome<R> | undefined> {
    const key = entryKey(scope, clientId);
    return deliverWithLock(scope, clientId, force, () => this.get(scope, clientId), send, (outcome) =>
      this.db.transaction('rw', this.entries, this.acknowledgements, this.receipts, async () => {
        const current = await this.entries.get(key);
        if (!current) return;
        if (outcome.kind === 'accepted') {
          const { id, number } = outcome.receipt;
          const acceptedAt = Date.now();
          // Save the receipt reference atomically with removal of its command.
          await this.receipts.put({ key, scope: current.scope, id, number, acceptedAt });
          const expired = await this.receiptsFor(current.scope).offset(recentReceiptLimit).primaryKeys();
          await this.receipts.bulkDelete(expired);
          await this.entries.delete(key);
          await this.acknowledgements.put({ scope: current.scope, acceptedAt });
        } else if (current.state === 'pending') {
          await this.entries.put(afterAttempt(current, outcome));
        }
      }));
  }
}
