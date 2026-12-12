import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import type { Identity } from './auth.js';
import type { stockReceipt } from './contracts.js';
import { conflict, missing } from './errors.js';
import { assertLocation, audit, decimalToInteger, WorkspaceService } from './workspace.js';

export function payloadHash(payload: object): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export async function lockTransactionKey(client: PoolClient, businessId: string, namespace: 'sale' | 'receipt' | 'product' | 'customer' | 'purchase-order' | 'supplier' | 'inventory-document', id: string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`pos:${businessId.toLowerCase()}:${namespace}:${id.toLowerCase()}`]);
}

export function roundPositiveQuotient(value: bigint, divisor: bigint): bigint {
  return (value + divisor / 2n) / divisor;
}

export function asQuantity(value: bigint): string {
  const magnitude = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}${magnitude / 1000n}.${String(magnitude % 1000n).padStart(3, '0')}`;
}

type Posting = { code: string; debit: bigint; credit: bigint };
export async function postJournal(client: PoolClient, source: {
  businessId: string; actorId: string; saleId?: string; movementId?: string; description: string;
}, postings: Posting[]): Promise<void> {
  const { rows: [entry] } = await client.query<{ id: string }>(`
    INSERT INTO journal_entries (business_id, source_sale_id, source_inventory_movement_id, description, created_by)
    VALUES ($1, $2, $3, $4, $5) RETURNING id
  `, [source.businessId, source.saleId ?? null, source.movementId ?? null, source.description, source.actorId]);
  if (!entry) throw new Error('Journal creation did not return an ID.');
  const { rowCount } = await client.query(`
    INSERT INTO journal_entry_lines (business_id, journal_entry_id, account_id, debit_minor, credit_minor)
    SELECT $1, $2, account.id, line.debit_minor, line.credit_minor
    FROM unnest($3::text[], $4::bigint[], $5::bigint[]) AS line(code, debit_minor, credit_minor)
    JOIN chart_of_accounts account ON account.business_id = $1 AND account.code = line.code
  `, [source.businessId, entry.id, postings.map(({ code }) => code), postings.map(({ debit }) => debit.toString()),
    postings.map(({ credit }) => credit.toString())]);
  if (rowCount !== postings.length) throw new Error('A journal account is missing.');
}

type ReceiptRow = { id: string; productId: string; warehouseId: string; quantity: string; stock: string; actorId: string; hash: string };

async function getReceipt(client: PoolClient, businessId: string, clientId: string) {
  const { rows: [row] } = await client.query<ReceiptRow>(`
    SELECT im.id, im.product_id AS "productId", im.warehouse_id AS "warehouseId", im.quantity_delta::text AS quantity,
           ib.quantity::text AS stock, im.created_by AS "actorId", im.payload_hash AS hash
    FROM inventory_movements im
    JOIN inventory_balances ib ON (ib.business_id, ib.warehouse_id, ib.product_id) = (im.business_id, im.warehouse_id, im.product_id)
    WHERE im.business_id = $1 AND im.client_id = $2 AND im.movement_type = 'receipt'
  `, [businessId, clientId]);
  return row;
}

// Posts one opening-stock receipt inside the caller's transaction: balance,
// movement, balanced journal (inventory asset against opening equity) and
// audit. Shared by the single-receipt endpoint and bulk product import so
// both value stock identically. The caller owns permission checks, product
// locking and idempotency.
export async function postOpeningStockReceipt(client: PoolClient, input: {
  businessId: string; actorId: string; warehouseId: string; productId: string;
  quantity: string; clientId: string; hash: string;
}): Promise<{ id: string; stock: string }> {
  const units = decimalToInteger(input.quantity, 3);
  const { rows: [product] } = await client.query<{ cost: string; status: string }>(`
    SELECT cost_price_minor AS cost, status FROM products WHERE business_id = $1 AND id = $2
  `, [input.businessId, input.productId]);
  if (!product) missing('Product not found.');
  if (product.status !== 'active') conflict('ARCHIVED_PRODUCT', 'Archived products cannot receive stock.');
  const value = roundPositiveQuotient(BigInt(product.cost) * units, 1000n);
  const { rows: [balance] } = await client.query<{ stock: string }>(`
    INSERT INTO inventory_balances (business_id, warehouse_id, product_id, quantity, value_minor)
    VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (business_id, warehouse_id, product_id) DO UPDATE SET quantity = inventory_balances.quantity + EXCLUDED.quantity,
      value_minor = inventory_balances.value_minor + EXCLUDED.value_minor, updated_at = now()
    RETURNING quantity::text AS stock
  `, [input.businessId, input.warehouseId, input.productId, input.quantity, value.toString()]);
  const { rows: [movement] } = await client.query<{ id: string }>(`
    INSERT INTO inventory_movements (business_id, warehouse_id, product_id, movement_type, quantity_delta, unit_cost_minor,
      value_delta_minor, client_id, payload_hash, created_by)
    VALUES ($1, $2, $3, 'receipt', $4, $5, $6, $7, $8, $9) RETURNING id
  `, [input.businessId, input.warehouseId, input.productId, input.quantity, product.cost, value.toString(),
    input.clientId, input.hash, input.actorId]);
  if (!movement || !balance) throw new Error('Receiving stock did not return a movement and balance.');
  if (value > 0n) await postJournal(client, { businessId: input.businessId, actorId: input.actorId, movementId: movement.id, description: 'Opening stock receipt' }, [
    { code: '1200', debit: value, credit: 0n }, { code: '3000', debit: 0n, credit: value },
  ]);
  await audit(client, { businessId: input.businessId, actorId: input.actorId, action: 'receive', entityType: 'inventory_movement', entityId: movement.id });
  return { id: movement.id, stock: balance.stock };
}

@Injectable()
export class InventoryService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  receive(identity: Identity, businessId: string, input: z.output<typeof stockReceipt>) {
    const warehouseId = input.warehouseId.toLowerCase();
    const productId = input.productId.toLowerCase();
    const units = decimalToInteger(input.quantity, 3);
    const quantity = asQuantity(units);
    const hash = payloadHash({ warehouseId, productId, quantity });
    return this.workspace.inBusiness(identity, businessId, 'inventory.write', async (client) => {
      await lockTransactionKey(client, businessId, 'receipt', input.clientId);
      const existing = await getReceipt(client, businessId, input.clientId);
      if (existing) {
        if (existing.hash !== hash || existing.actorId !== identity.id) conflict('IDEMPOTENCY_CONFLICT', 'This stock receipt ID already belongs to another command.');
        return { id: existing.id, productId: existing.productId, warehouseId: existing.warehouseId, quantity: existing.quantity, stock: existing.stock };
      }
      await assertLocation(client, businessId, 'warehouses', warehouseId);
      await lockTransactionKey(client, businessId, 'product', productId);
      const posted = await postOpeningStockReceipt(client, {
        businessId, actorId: identity.id, warehouseId, productId, quantity, clientId: input.clientId, hash,
      });
      return { id: posted.id, productId, warehouseId, quantity, stock: posted.stock };
    });
  }
}
