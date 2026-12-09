import type { PoolClient } from 'pg';
import { ApiError, conflict } from './errors.js';
import { asQuantity } from './stock.js';
import { decimalToInteger } from './workspace.js';

type TraceSpec = { batch?: string; expiresOn?: string; serials?: string[] };
type Allocation = { tagId: string; units: bigint };
export type StockLocation = { businessId: string; warehouseId: string; productId: string };

export async function allocateRemoval(client: PoolClient, location: StockLocation, requested: bigint,
  available: bigint, forSale: boolean, tagId?: string): Promise<Allocation[]> {
  const { businessId, warehouseId, productId } = location;
  const { rows } = await client.query<{ tagId: string; quantity: string; kind: string; expired: boolean }>(`
    SELECT tag.id AS "tagId", stock.quantity::text, tag.kind,
        COALESCE(tag.expires_on < (now() AT TIME ZONE business.time_zone)::date, false) AS expired
    FROM stock_tag_balances AS stock
    JOIN stock_tags AS tag ON (tag.business_id, tag.product_id, tag.id) = (stock.business_id, stock.product_id, stock.tag_id)
    JOIN businesses AS business ON business.id = stock.business_id
    WHERE (stock.business_id, stock.warehouse_id, stock.product_id) = ($1, $2, $3) AND stock.quantity > 0
    ORDER BY tag.expires_on NULLS LAST, tag.created_at, tag.id
  `, [businessId, warehouseId, productId]);
  let remaining = requested;
  let untracked = available;
  const taken: Allocation[] = [];
  for (const row of rows) {
    const units = decimalToInteger(row.quantity, 3);
    untracked -= units;
    if (remaining === 0n || (tagId && tagId !== row.tagId) || (forSale && row.expired) ||
        (row.kind === 'serial' && remaining < 1000n)) continue;
    const take = units < remaining ? units : remaining;
    taken.push({ tagId: row.tagId, units: take });
    remaining -= take;
  }
  if (remaining > (tagId ? 0n : untracked)) {
    conflict('INSUFFICIENT_SELLABLE_STOCK', tagId ? 'The selected batch or serial lacks the requested quantity.' :
      'There is insufficient eligible stock. Check expired stock and whole-unit serial quantities.');
  }
  return taken;
}

export async function allocateIntake(client: PoolClient, location: StockLocation, units: bigint,
  spec: TraceSpec, fromPurchase: boolean): Promise<Allocation[]> {
  if (!spec.batch && !spec.serials) {
    if (spec.expiresOn) throw new ApiError(400, 'TRACE_REQUIRED', 'Enter a batch or serial number with an expiry date.');
    return [];
  }
  if (spec.serials && BigInt(spec.serials.length) * 1000n !== units) {
    throw new ApiError(400, 'SERIAL_QUANTITY_MISMATCH', 'Enter one distinct serial number for every whole unit received.');
  }
  const kind = spec.serials ? 'serial' : 'batch';
  const codes = spec.serials ?? (spec.batch ? [spec.batch] : []);
  const allocations: Allocation[] = [];
  for (const code of codes) {
    const metadata = [spec.serials ? spec.batch ?? null : null, spec.expiresOn ?? null];
    const values = [location.businessId, location.productId, kind, code];
    const { rows: [created] } = await client.query<{ id: string }>(`
      INSERT INTO stock_tags (business_id, product_id, kind, code, batch_code, expires_on)
      VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (business_id, product_id, kind, code) DO NOTHING RETURNING id
    `, [...values, ...metadata]);
    if (created) {
      allocations.push({ tagId: created.id, units: spec.serials ? 1000n : units });
      continue;
    }
    if (kind === 'serial' && fromPurchase) conflict('SERIAL_ALREADY_RECEIVED', `Serial ${code} has already been received.`);
    const { rows: [existing] } = await client.query<{ id: string; batch: string | null; expiry: string | null; onHand: string }>(`
      SELECT t.id, t.batch_code AS batch, t.expires_on::text AS expiry,
        COALESCE((SELECT sum(b.quantity) FROM stock_tag_balances b
          WHERE (b.business_id, b.product_id, b.tag_id) = (t.business_id, t.product_id, t.id)), 0)::text AS "onHand"
      FROM stock_tags t WHERE (t.business_id, t.product_id, t.kind, t.code) = ($1, $2, $3, $4)
    `, values);
    if (!existing || existing.batch !== metadata[0] || existing.expiry !== metadata[1]) {
      conflict('TRACE_METADATA_CHANGED', `Existing trace information for ${code} has a different batch or expiry date.`);
    }
    if (kind === 'serial' && decimalToInteger(existing.onHand, 3) > 0n) {
      conflict('SERIAL_ALREADY_IN_STOCK', `Serial ${code} is already in stock.`);
    }
    allocations.push({ tagId: existing.id, units: spec.serials ? 1000n : units });
  }
  return allocations;
}

export async function postAllocations(client: PoolClient, location: StockLocation, movementId: string,
  allocations: Allocation[], direction: 1n | -1n) {
  if (!allocations.length) return;
  await client.query(`
    INSERT INTO stock_tag_movements (business_id, movement_id, product_id, tag_id, quantity_delta)
    SELECT $1, $2, $3, tag_id, quantity FROM unnest($4::uuid[], $5::numeric[]) AS items(tag_id, quantity)
  `, [location.businessId, movementId, location.productId, allocations.map(({ tagId }) => tagId),
    allocations.map(({ units }) => asQuantity(units * direction))]);
}
