import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { z, type ZodType } from 'zod';
import type { SqliteOutbox } from './sqlite-outbox.js';

const uuid = z.uuid();
const nonnegativeInteger = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const money = z.string().regex(/^\d{1,17}(\.\d{1,2})?$/);
const payment = z.union([
  z.strictObject({ method: z.enum(['cash', 'on_account']), amount: money }),
  z.strictObject({ method: z.enum(['card', 'bank_transfer']), amount: money, reference: z.string().max(64) }),
]);
const commandFields = z.strictObject({
  clientId: uuid, branchId: uuid, warehouseId: uuid, customerId: uuid.optional(), discount: money.optional(),
  taxRateBps: z.number().int().min(0).max(10_000).optional(),
  offline: z.strictObject({ leaseId: uuid, signedAt: z.iso.datetime(), signature: z.string().length(88) }).optional(),
  items: z.array(z.strictObject({
    productId: uuid, quantity: z.string().regex(/^\d{1,9}(\.\d{1,3})?$/), unitPrice: money,
  })).min(1).max(100),
});
const command = z.union([
  commandFields.extend({ payment }),
  commandFields.extend({ payments: z.array(payment).min(1).max(10) }),
]);
const receiptReference = z.strictObject({ id: uuid, number: z.string().min(1).max(256) });
const snapshot = z.strictObject({
  entries: z.array(z.strictObject({
    key: z.string(), scope: z.string(), command, createdAt: nonnegativeInteger, attempts: nonnegativeInteger,
    retryAfter: nonnegativeInteger, state: z.enum(['pending', 'review', 'resolved']),
    message: z.string().optional(), resolution: z.string().optional(), reviewAfter: nonnegativeInteger.optional(),
  })),
  receipts: z.array(receiptReference.extend({ acceptedAt: nonnegativeInteger })),
  lastAcceptedAt: nonnegativeInteger.optional(),
});
const outcome = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('accepted'), receipt: receiptReference }),
  z.strictObject({ kind: z.enum(['review', 'retry']), message: z.string() }),
]);
const scope = z.strictObject({
  api: z.url().refine((value) => {
    const url = new URL(value);
    return !url.username && !url.password && !url.hash && !url.search &&
      (url.protocol === 'https:' || url.protocol === 'http:');
  }),
  userId: uuid,
  businessId: uuid,
});

function checked<T>(schema: ZodType<T>, value: unknown): T {
  if (!schema.safeParse(value).success) throw new Error('Invalid desktop checkout request.');
  // Preserve the exact checkout payload and its property order when importing and retrying commands.
  return value as T;
}

export function registerOutboxIpc(open: () => SqliteOutbox, trusted: (event: IpcMainInvokeEvent) => boolean) {
  function handle<A extends unknown[], T>(channel: string, operation: (...args: A) => T) {
    ipcMain.handle(`pos:outbox:${channel}`, (event, ...args: A) => {
      if (!trusted(event)) throw new Error('Checkout storage is available from the POS Pro window.');
      return operation(...args);
    });
  }
  handle('has-imported', (requested) => open().hasImported(checked(scope, requested)));
  handle('import', (requested, data) => open().importSnapshot(checked(scope, requested), checked(snapshot, data)));
  handle('snapshot', (requested) => open().snapshot(checked(scope, requested)));
  handle('get', (requested, clientId) => open().get(checked(scope, requested), checked(uuid, clientId)));
  handle('enqueue', (requested, data) => open().enqueue(checked(scope, requested), checked(command, data)));
  handle('settle', (requested, clientId, data) => open().settle(checked(scope, requested), checked(uuid, clientId), checked(outcome, data)));
  handle('review', (requested, clientId, note) => open().recordReviewCheck(
    checked(scope, requested), checked(uuid, clientId), checked(z.string().nullish(), note),
  ));
}
