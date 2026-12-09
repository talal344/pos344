import { DatabaseSync } from 'node:sqlite';
import { afterAttempt, afterReview, checkPayload, entryKey, newEntry, recentReceiptLimit, scopeKey,
  type OutboxCommand, type OutboxEntry, type OutboxReceipt, type OutboxScope, type OutboxSnapshot,
  type ReceiptReference, type SyncOutcome } from '@pos-pro/sync-engine/outbox-model';

type Entry = OutboxEntry<OutboxCommand>;

export class SqliteOutbox {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path, { timeout: 5000 });
    try {
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL');
      this.transaction(() => {
        const row = this.db.prepare('PRAGMA user_version').get();
        if (row?.user_version === 1) return;
        if (row?.user_version !== 0) throw new Error('This desktop checkout database requires a newer POS Pro version.');
        this.db.exec(`
          CREATE TABLE checkout_commands (
            scope TEXT NOT NULL,
            client_id TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            entry TEXT NOT NULL CHECK (json_valid(entry)),
            PRIMARY KEY (scope, client_id)
          ) STRICT;
          CREATE INDEX checkout_commands_order ON checkout_commands (scope, created_at, client_id);
          CREATE TABLE checkout_receipts (
            scope TEXT NOT NULL,
            id TEXT NOT NULL,
            number TEXT NOT NULL,
            accepted_at INTEGER NOT NULL,
            PRIMARY KEY (scope, id)
          ) STRICT;
          CREATE INDEX checkout_receipts_order ON checkout_receipts (scope, accepted_at DESC, id DESC);
          CREATE TABLE checkout_scopes (
            scope TEXT PRIMARY KEY,
            last_accepted_at INTEGER
          ) STRICT;
          PRAGMA user_version = 1;
        `);
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close() { this.db.close(); }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  hasImported(scope: OutboxScope) {
    return !!this.db.prepare('SELECT 1 FROM checkout_scopes WHERE scope = ?').get(scopeKey(scope));
  }

  importSnapshot(scope: OutboxScope, snapshot: OutboxSnapshot<OutboxCommand>) {
    this.transaction(() => {
      if (this.hasImported(scope)) return;
      const key = scopeKey(scope);
      for (const entry of snapshot.entries) {
        if (entry.scope !== key || entry.key !== entryKey(scope, entry.command.clientId)) {
          throw new Error('The previous checkout queue contains a record outside this workspace.');
        }
        this.writeEntry(entry);
      }
      for (const receipt of snapshot.receipts) this.writeReceipt(key, receipt);
      this.trimReceipts(key);
      this.db.prepare('INSERT INTO checkout_scopes (scope, last_accepted_at) VALUES (?, ?)').run(key, snapshot.lastAcceptedAt ?? null);
    });
  }

  get(scope: OutboxScope, clientId: string) {
    const row = this.db.prepare('SELECT entry FROM checkout_commands WHERE scope = ? AND client_id = ?').get(scopeKey(scope), clientId);
    return typeof row?.entry === 'string' ? JSON.parse(row.entry) as Entry : undefined;
  }

  snapshot(scope: OutboxScope): OutboxSnapshot<OutboxCommand> {
    const key = scopeKey(scope);
    const entries = this.db.prepare('SELECT entry FROM checkout_commands WHERE scope = ? ORDER BY created_at, client_id')
      .all(key).map((row) => JSON.parse(String(row.entry)) as Entry);
    const receipts = this.db.prepare(`
      SELECT id, number, accepted_at AS acceptedAt FROM checkout_receipts WHERE scope = ?
      ORDER BY accepted_at DESC, id DESC LIMIT ?
    `).all(key, recentReceiptLimit) as OutboxReceipt[];
    const value = this.db.prepare('SELECT last_accepted_at AS lastAcceptedAt FROM checkout_scopes WHERE scope = ?').get(key);
    return { entries, receipts, lastAcceptedAt: typeof value?.lastAcceptedAt === 'number' ? value.lastAcceptedAt : undefined };
  }

  enqueue(scope: OutboxScope, command: OutboxCommand) {
    this.transaction(() => {
      if (!this.hasImported(scope)) throw new Error('Open the desktop checkout queue before recording a sale.');
      const current = this.get(scope, command.clientId);
      if (current) checkPayload(current.command, command);
      else this.writeEntry(newEntry(scope, command));
    });
  }

  settle(scope: OutboxScope, clientId: string, outcome: SyncOutcome<ReceiptReference>) {
    this.transaction(() => {
      const current = this.get(scope, clientId);
      if (!current) return;
      if (outcome.kind === 'accepted') {
        const acceptedAt = Date.now();
        this.writeReceipt(current.scope, { ...outcome.receipt, acceptedAt });
        this.trimReceipts(current.scope);
        this.db.prepare('DELETE FROM checkout_commands WHERE scope = ? AND client_id = ?').run(current.scope, clientId);
        this.db.prepare('UPDATE checkout_scopes SET last_accepted_at = ? WHERE scope = ?').run(acceptedAt, current.scope);
      } else if (current.state === 'pending') {
        this.writeEntry(afterAttempt(current, outcome));
      }
    });
  }

  recordReviewCheck(scope: OutboxScope, clientId: string, resolution?: string | null) {
    this.transaction(() => {
      const current = this.get(scope, clientId);
      if (current?.state === 'review') this.writeEntry(afterReview(current, resolution));
    });
  }

  private writeEntry(entry: Entry) {
    this.db.prepare(`
      INSERT INTO checkout_commands (scope, client_id, created_at, entry) VALUES (?, ?, ?, ?)
      ON CONFLICT (scope, client_id) DO UPDATE SET entry = excluded.entry
    `).run(entry.scope, entry.command.clientId, entry.createdAt, JSON.stringify(entry));
  }

  private writeReceipt(scope: string, receipt: OutboxReceipt) {
    this.db.prepare(`
      INSERT INTO checkout_receipts (scope, id, number, accepted_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (scope, id) DO UPDATE SET number = excluded.number, accepted_at = excluded.accepted_at
    `).run(scope, receipt.id, receipt.number, receipt.acceptedAt);
  }

  private trimReceipts(scope: string) {
    this.db.prepare(`
      DELETE FROM checkout_receipts WHERE scope = ? AND id IN (
        SELECT id FROM checkout_receipts WHERE scope = ? ORDER BY accepted_at DESC, id DESC LIMIT -1 OFFSET ?
      )
    `).run(scope, scope, recentReceiptLimit);
  }
}
