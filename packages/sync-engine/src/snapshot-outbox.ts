import { afterAttempt, afterReview, checkPayload, entryKey, newEntry, recentReceiptLimit, scopeKey,
  type DesktopOutboxBridge, type OutboxCommand, type OutboxEntry, type OutboxReceipt, type OutboxScope,
  type OutboxSnapshot, type ReceiptReference, type SyncOutcome } from './outbox-model.js';

type Snapshot = OutboxSnapshot<OutboxCommand>;
type RecordVersion = { revision: number; snapshot: Snapshot | null };

export type SnapshotPersistence = {
  read(key: string): Promise<RecordVersion>;
  write(key: string, expectedRevision: number, snapshot: Snapshot): Promise<boolean>;
};

function empty(): Snapshot { return { entries: [], receipts: [] }; }

function recent(receipts: OutboxReceipt[]) {
  return [...receipts].sort((left, right) => right.acceptedAt - left.acceptedAt || right.id.localeCompare(left.id)).slice(0, recentReceiptLimit);
}

export class SnapshotOutboxBridge implements DesktopOutboxBridge {
  constructor(private readonly persistence: SnapshotPersistence) {}

  private async mutate(scope: OutboxScope, update: (snapshot: Snapshot | null) => Snapshot | undefined) {
    const key = scopeKey(scope);
    for (let retry = 0; retry < 12; retry++) {
      const { revision, snapshot } = await this.persistence.read(key);
      const next = update(snapshot);
      if (!next || await this.persistence.write(key, revision, next)) return;
    }
    throw new Error('The checkout queue changed. Retry the operation.');
  }

  async hasImported(scope: OutboxScope) {
    return (await this.persistence.read(scopeKey(scope))).snapshot !== null;
  }

  importSnapshot(scope: OutboxScope, previous: Snapshot) {
    return this.mutate(scope, (current) => {
      if (current) return;
      const seen = new Set<string>();
      for (const entry of previous.entries) {
        if (entry.scope !== scopeKey(scope) || entry.key !== entryKey(scope, entry.command.clientId) || seen.has(entry.key)) {
          throw new Error('The previous checkout queue has an invalid entry for this workspace.');
        }
        seen.add(entry.key);
      }
      return { ...previous, receipts: recent(previous.receipts) };
    });
  }

  async snapshot(scope: OutboxScope) {
    const { snapshot } = await this.persistence.read(scopeKey(scope));
    return snapshot ?? empty();
  }

  async get(scope: OutboxScope, clientId: string) {
    return (await this.snapshot(scope)).entries.find((entry) => entry.command.clientId === clientId);
  }

  enqueue(scope: OutboxScope, command: OutboxCommand) {
    return this.mutate(scope, (snapshot) => {
      if (!snapshot) throw new Error('Open the checkout queue before recording a sale.');
      const prior = snapshot.entries.find((entry) => entry.command.clientId === command.clientId);
      if (prior) {
        checkPayload(prior.command, command);
        return;
      }
      return { ...snapshot, entries: [...snapshot.entries, newEntry(scope, command)] };
    });
  }

  settle(scope: OutboxScope, clientId: string, outcome: SyncOutcome<ReceiptReference>) {
    return this.mutate(scope, (snapshot) => {
      const current = snapshot?.entries.find((entry) => entry.command.clientId === clientId);
      if (!snapshot || !current) return;
      if (outcome.kind === 'accepted') {
        const acceptedAt = Date.now();
        return {
          entries: snapshot.entries.filter((entry) => entry !== current), lastAcceptedAt: acceptedAt,
          receipts: recent([{ ...outcome.receipt, acceptedAt }, ...snapshot.receipts.filter((entry) => entry.id !== outcome.receipt.id)]),
        };
      }
      if (current.state === 'pending') return replace(snapshot, current, afterAttempt(current, outcome));
    });
  }

  recordReviewCheck(scope: OutboxScope, clientId: string, resolution?: string | null) {
    return this.mutate(scope, (snapshot) => {
      const current = snapshot?.entries.find((entry) => entry.command.clientId === clientId);
      if (snapshot && current?.state === 'review') return replace(snapshot, current, afterReview(current, resolution));
    });
  }
}

function replace(snapshot: Snapshot, before: OutboxEntry<OutboxCommand>, after: OutboxEntry<OutboxCommand>): Snapshot {
  return { ...snapshot, entries: snapshot.entries.map((entry) => entry === before ? after : entry) };
}
