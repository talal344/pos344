export type OutboxCommand = { clientId: string };
export type OutboxScope = { api: string; userId: string; businessId: string };
export type ReceiptReference = { id: string; number: string };
export type OutboxReceipt = ReceiptReference & { acceptedAt: number };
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
  state: 'pending' | 'review' | 'resolved';
  message?: string;
  resolution?: string;
  reviewAfter?: number;
};

export type OutboxSnapshot<C extends OutboxCommand> = {
  entries: OutboxEntry<C>[];
  receipts: OutboxReceipt[];
  lastAcceptedAt?: number;
};

export type CheckoutOutbox<C extends OutboxCommand> = {
  list(scope: OutboxScope): Promise<OutboxEntry<C>[]>;
  get(scope: OutboxScope, clientId: string): Promise<OutboxEntry<C> | undefined>;
  observe(scope: OutboxScope): {
    subscribe(observer: { next: (value: OutboxSnapshot<C>) => void; error: (error: unknown) => void }): { unsubscribe(): void };
  };
  enqueue(scope: OutboxScope, command: C): Promise<void>;
  recordReviewCheck(scope: OutboxScope, clientId: string, resolution?: string | null): Promise<void>;
  deliver<R extends ReceiptReference>(scope: OutboxScope, clientId: string,
    send: (command: C) => Promise<SyncOutcome<R>>, force?: boolean): Promise<SyncOutcome<R> | undefined>;
};

export type DesktopOutboxBridge = {
  hasImported(scope: OutboxScope): Promise<boolean>;
  importSnapshot(scope: OutboxScope, snapshot: OutboxSnapshot<OutboxCommand>): Promise<void>;
  snapshot(scope: OutboxScope): Promise<OutboxSnapshot<OutboxCommand>>;
  get(scope: OutboxScope, clientId: string): Promise<OutboxEntry<OutboxCommand> | undefined>;
  enqueue(scope: OutboxScope, command: OutboxCommand): Promise<void>;
  settle(scope: OutboxScope, clientId: string, outcome: SyncOutcome<ReceiptReference>): Promise<void>;
  recordReviewCheck(scope: OutboxScope, clientId: string, resolution?: string | null): Promise<void>;
};

export const recentReceiptLimit = 20;

export function scopeKey({ api, userId, businessId }: OutboxScope) {
  return JSON.stringify([api, userId, businessId]);
}

export function entryKey(scope: OutboxScope, clientId: string) {
  return JSON.stringify([scopeKey(scope), clientId]);
}

export function newEntry<C extends OutboxCommand>(scope: OutboxScope, command: C): OutboxEntry<C> {
  return { key: entryKey(scope, command.clientId), scope: scopeKey(scope), command, createdAt: Date.now(),
    state: 'pending', attempts: 0, retryAfter: 0 };
}

export function checkPayload(existing: OutboxCommand, command: OutboxCommand) {
  if (JSON.stringify(existing) !== JSON.stringify(command)) {
    throw new Error('The pending sale already has a different checkout payload.');
  }
}

export function afterAttempt<C extends OutboxCommand>(current: OutboxEntry<C>, outcome: Exclude<SyncOutcome<never>, { kind: 'accepted' }>): OutboxEntry<C> {
  const attempts = current.attempts + 1;
  return { ...current, attempts, state: outcome.kind === 'review' ? 'review' : 'pending', message: outcome.message,
    retryAfter: Date.now() + Math.min(60_000, 2 ** Math.min(attempts, 6) * 1000) };
}

export function afterReview<C extends OutboxCommand>(current: OutboxEntry<C>, resolution?: string | null): OutboxEntry<C> {
  return resolution ? { ...current, state: 'resolved', resolution } : { ...current, reviewAfter: Date.now() + 20_000 };
}

export async function deliverWithLock<C extends OutboxCommand, R extends ReceiptReference>(
  scope: OutboxScope, clientId: string, force: boolean,
  get: () => Promise<OutboxEntry<C> | undefined>, send: (command: C) => Promise<SyncOutcome<R>>,
  settle: (outcome: SyncOutcome<R>) => Promise<void>,
): Promise<SyncOutcome<R> | undefined> {
  const deliver = async () => {
    const entry = await get();
    if (!entry || entry.state !== 'pending' || (!force && entry.retryAfter > Date.now())) return;
    const outcome = await send(entry.command);
    await settle(outcome);
    return outcome;
  };
  // A lost response can cause replay. The server's idempotency constraint remains authoritative.
  return globalThis.navigator?.locks?.request(`pos-pro-outbox:${entryKey(scope, clientId)}`, deliver) ?? deliver();
}
