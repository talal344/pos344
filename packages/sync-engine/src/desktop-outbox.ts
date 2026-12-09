import type { Outbox } from './index.js';
import { deliverWithLock, scopeKey, type CheckoutOutbox, type DesktopOutboxBridge, type OutboxCommand, type OutboxEntry,
  type OutboxScope, type OutboxSnapshot, type ReceiptReference, type SyncOutcome } from './outbox-model.js';

export class DesktopOutbox<C extends OutboxCommand> implements CheckoutOutbox<C> {
  private readonly initializing = new Map<string, Promise<void>>();
  private readonly changes = new EventTarget();

  constructor(private readonly bridge: DesktopOutboxBridge, private readonly prior: Outbox<C>) {}

  private ready(scope: OutboxScope) {
    const key = scopeKey(scope);
    const existing = this.initializing.get(key);
    if (existing) return existing;
    const load = (async () => {
      if (await this.bridge.hasImported(scope)) return;
      await this.bridge.importSnapshot(scope, await this.prior.snapshot(scope));
    })().catch((error: unknown) => {
      this.initializing.delete(key);
      throw error;
    });
    this.initializing.set(key, load);
    return load;
  }

  private async read(scope: OutboxScope): Promise<OutboxSnapshot<C>> {
    await this.ready(scope);
    return await this.bridge.snapshot(scope) as OutboxSnapshot<C>;
  }

  async list(scope: OutboxScope) { return (await this.read(scope)).entries; }

  async get(scope: OutboxScope, clientId: string) {
    await this.ready(scope);
    return await this.bridge.get(scope, clientId) as OutboxEntry<C> | undefined;
  }

  observe(scope: OutboxScope) {
    return {
      subscribe: (observer: { next: (value: OutboxSnapshot<C>) => void; error: (error: unknown) => void }) => {
        const key = scopeKey(scope);
        let currentRead = 0;
        let active = true;
        const refresh = () => {
          const request = ++currentRead;
          void this.read(scope).then(
            (value) => { if (active && request === currentRead) observer.next(value); },
            (error: unknown) => { if (active && request === currentRead) observer.error(error); },
          );
        };
        this.changes.addEventListener(key, refresh);
        refresh();
        return { unsubscribe: () => {
          active = false;
          this.changes.removeEventListener(key, refresh);
        } };
      },
    };
  }

  async enqueue(scope: OutboxScope, command: C) {
    await this.ready(scope);
    await this.bridge.enqueue(scope, command);
    this.changes.dispatchEvent(new Event(scopeKey(scope)));
  }

  async recordReviewCheck(scope: OutboxScope, clientId: string, resolution?: string | null) {
    await this.ready(scope);
    await this.bridge.recordReviewCheck(scope, clientId, resolution);
    this.changes.dispatchEvent(new Event(scopeKey(scope)));
  }

  deliver<R extends ReceiptReference>(scope: OutboxScope, clientId: string, send: (command: C) => Promise<SyncOutcome<R>>, force = false) {
    return deliverWithLock(scope, clientId, force, () => this.get(scope, clientId), send, async (outcome) => {
      const result = outcome.kind === 'accepted'
        ? { kind: 'accepted' as const, receipt: { id: outcome.receipt.id, number: outcome.receipt.number } }
        : outcome;
      await this.bridge.settle(scope, clientId, result);
      this.changes.dispatchEvent(new Event(scopeKey(scope)));
    });
  }
}
