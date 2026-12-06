import { Dexie, liveQuery, type Table } from 'dexie';

export type OutboxCommand = { clientId: string };
export type OutboxScope = { api: string; userId: string; businessId: string };
export type SyncOutcome<T> =
  | { kind: 'accepted'; receipt: T }
  | { kind: 'retry' | 'review'; message: string };

export type OutboxEntry<C extends OutboxCommand> = {
  key: string;
  scope: string;
  command: C;
  createdAt: number;
  attempts: number;
  retryAfter: number;
  state: 'pending' | 'review';
  message?: string;
};

export class Outbox<C extends OutboxCommand> {
  private readonly db: Dexie;
  private readonly entries: Table<OutboxEntry<C>, string>;
  private readonly acknowledgements: Table<{ scope: string; acceptedAt: number }, string>;

  constructor(name = 'pos-pro-outbox') {
    this.db = new Dexie(name);
    this.db.version(1).stores({ commands: 'key, scope' });
    this.db.version(2).stores({ acknowledgements: 'scope' });
    this.entries = this.db.table('commands');
    this.acknowledgements = this.db.table('acknowledgements');
  }

  close() {
    this.db.close();
  }

  private scopeKey({ api, userId, businessId }: OutboxScope) {
    return JSON.stringify([api, userId, businessId]);
  }

  private key(scope: OutboxScope, clientId: string) {
    return JSON.stringify([this.scopeKey(scope), clientId]);
  }

  list(scope: OutboxScope) {
    return this.entries.where('scope').equals(this.scopeKey(scope)).sortBy('createdAt');
  }

  observe(scope: OutboxScope) {
    return liveQuery(async () => {
      const [entries, last] = await Promise.all([this.list(scope), this.acknowledgements.get(this.scopeKey(scope))]);
      return { entries, lastAcceptedAt: last?.acceptedAt };
    });
  }

  async enqueue(scope: OutboxScope, command: C) {
    const key = this.key(scope, command.clientId);
    await this.db.transaction('rw', this.entries, async () => {
      const existing = await this.entries.get(key);
      if (existing) {
        if (JSON.stringify(existing.command) !== JSON.stringify(command)) {
          throw new Error('The pending sale already has a different checkout payload.');
        }
        return;
      }
      await this.entries.add({
        key, scope: this.scopeKey(scope), command, createdAt: Date.now(),
        state: 'pending', attempts: 0, retryAfter: 0,
      });
    });
  }

  async deliver<R>(
    scope: OutboxScope,
    clientId: string,
    send: (command: C) => Promise<SyncOutcome<R>>,
    force = false,
  ): Promise<SyncOutcome<R> | undefined> {
    const key = this.key(scope, clientId);
    const deliver = async () => {
      const entry = await this.entries.get(key);
      if (!entry || entry.state !== 'pending' || (!force && entry.retryAfter > Date.now())) return;
      const outcome = await send(entry.command);
      await this.db.transaction('rw', this.entries, this.acknowledgements, async () => {
        const current = await this.entries.get(key);
        if (!current) return;
        if (outcome.kind === 'accepted') {
          await this.entries.delete(key);
          await this.acknowledgements.put({ scope: current.scope, acceptedAt: Date.now() });
        } else if (current.state === 'pending') {
          const attempts = current.attempts + 1;
          await this.entries.put({
            ...current,
            attempts,
            state: outcome.kind === 'review' ? 'review' : 'pending',
            message: outcome.message,
            retryAfter: Date.now() + Math.min(60_000, 2 ** Math.min(attempts, 6) * 1000),
          });
        }
      });
      return outcome;
    };
    // A lost response can still cause replay. The server's idempotency constraint remains authoritative.
    return globalThis.navigator?.locks?.request(`pos-pro-outbox:${key}`, deliver) ?? deliver();
  }
}
