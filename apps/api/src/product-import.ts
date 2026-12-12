import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { Identity } from './auth.js';
import { amount, id, label, quantity } from './contracts.js';
import { insertCatalogProduct } from './products.js';
import { asQuantity, payloadHash, postOpeningStockReceipt } from './stock.js';
import { assertLocation, audit, decimalToInteger, WorkspaceService } from './workspace.js';

// Bulk product import (Retail v1 Phase A). The web screen parses the CSV and
// sends raw cell strings; the server is the validation source of truth for
// both preview (no writes) and confirm (one transaction: catalog entries,
// products and opening-stock receipts together, so quantities never silently
// stay zero). Duplicate SKUs are skipped and reported, never overwritten.

export const IMPORT_ROW_LIMIT = 1000;

const cell = z.string().max(500);
export const productImportRow = z.strictObject({
  name: cell, sku: cell, barcode: cell, retailPrice: cell, cost: cell,
  openingStock: cell, category: cell, brand: cell, unit: cell, status: cell,
});
export const productImportPreview = z.strictObject({
  warehouseId: id,
  rows: z.array(productImportRow).min(1).max(IMPORT_ROW_LIMIT),
});
export const productImportConfirm = productImportPreview.extend({ clientId: id });

export type ImportRowInput = z.output<typeof productImportRow>;
export type ImportRowStatus = 'ready' | 'skip' | 'error';
export type ImportRowResult = {
  line: number; sku: string; name: string; status: ImportRowStatus; errors: string[];
};

type ValidRow = {
  line: number; name: string; sku: string; barcode: string | null;
  price: string; cost: string; openingStock: string;
  category: string | null; brand: string | null; unit: string | null;
  status: 'active' | 'archived';
};

export type ImportValidation = { results: ImportRowResult[]; valid: ValidRow[] };

const blank = (value: string) => value.trim() === '';

export function validateImportRows(
  rows: ImportRowInput[],
  existing: { skus: ReadonlySet<string>; barcodes: ReadonlySet<string> },
  permissions: { canSetCost: boolean; canReceiveStock: boolean },
): ImportValidation {
  const results: ImportRowResult[] = [];
  const valid: ValidRow[] = [];
  const fileSkus = new Set<string>();
  const fileBarcodes = new Set<string>();

  rows.forEach((raw, index) => {
    const line = index + 2; // CSV line number, after the header row
    const name = raw.name.trim();
    const sku = raw.sku.trim();
    const barcode = blank(raw.barcode) ? null : raw.barcode.trim();
    const retailPrice = raw.retailPrice.trim();
    const cost = blank(raw.cost) ? '0' : raw.cost.trim();
    const openingStock = blank(raw.openingStock) ? '0' : raw.openingStock.trim();
    const category = blank(raw.category) ? null : raw.category.trim();
    const brand = blank(raw.brand) ? null : raw.brand.trim();
    const unit = blank(raw.unit) ? null : raw.unit.trim();
    const statusText = raw.status.trim().toLowerCase();
    const errors: string[] = [];

    if (!label.safeParse(name).success) errors.push('Name is required (up to 120 characters).');
    if (sku === '' || sku.length > 64) errors.push('SKU is required (up to 64 characters).');
    if (barcode !== null && barcode.length > 80) errors.push('Barcode must be up to 80 characters.');
    if (!amount.safeParse(retailPrice).success) errors.push('Retail price must be an amount like 500 or 500.50.');
    if (!amount.safeParse(cost).success) errors.push('Cost must be an amount like 350 or 350.50.');
    if (!quantity.safeParse(openingStock).success) errors.push('Opening stock must be a quantity like 10 or 2.5.');
    for (const [field, value] of [['Category', category], ['Brand', brand], ['Unit', unit]] as const) {
      if (value !== null && !label.safeParse(value).success) errors.push(`${field} must be up to 120 characters.`);
    }
    if (statusText !== '' && statusText !== 'active' && statusText !== 'archived') {
      errors.push('Status must be active or archived.');
    }
    const status = statusText === 'archived' ? 'archived' : 'active';
    if (status === 'archived' && quantity.safeParse(openingStock).success && decimalToInteger(openingStock, 3) > 0n) {
      errors.push('Archived products cannot receive opening stock.');
    }
    if (!permissions.canSetCost && amount.safeParse(cost).success && decimalToInteger(cost, 2) > 0n) {
      errors.push('Your role does not allow setting product cost.');
    }
    if (!permissions.canReceiveStock && quantity.safeParse(openingStock).success && decimalToInteger(openingStock, 3) > 0n) {
      errors.push('Your role does not allow receiving opening stock.');
    }
    if (barcode !== null) {
      if (fileBarcodes.has(barcode)) errors.push('Barcode is duplicated in this file.');
      else if (existing.barcodes.has(barcode)) errors.push('Barcode already belongs to another product.');
    }

    const skuKey = sku.toLowerCase();
    let rowStatus: ImportRowStatus = 'ready';
    if (errors.length > 0) rowStatus = 'error';
    else if (fileSkus.has(skuKey)) {
      rowStatus = 'skip';
      errors.push('Duplicate SKU in this file; skipped.');
    } else if (existing.skus.has(skuKey)) {
      rowStatus = 'skip';
      errors.push('SKU already exists in the catalog; skipped, not overwritten.');
    }

    if (sku !== '') fileSkus.add(skuKey);
    if (barcode !== null && rowStatus === 'ready') fileBarcodes.add(barcode);
    results.push({ line, sku, name, status: rowStatus, errors });
    if (rowStatus === 'ready') {
      valid.push({
        line, name, sku, barcode, price: retailPrice, cost, openingStock,
        category, brand, unit, status,
      });
    }
  });

  return { results, valid };
}

function summarize(results: ImportRowResult[]) {
  return {
    total: results.length,
    ready: results.filter(({ status }) => status === 'ready').length,
    skipped: results.filter(({ status }) => status === 'skip').length,
    errors: results.filter(({ status }) => status === 'error').length,
  };
}

// Deterministic movement client ID per batch + SKU, so a retried confirm
// cannot double-post opening stock (the retry also skips existing SKUs).
export function importMovementClientId(batchClientId: string, sku: string): string {
  const hash = createHash('sha256').update(`pos-import:${batchClientId.toLowerCase()}:${sku.toLowerCase()}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

async function existingKeys(client: PoolClient, businessId: string) {
  const { rows } = await client.query<{ sku: string; barcode: string | null }>(
    'SELECT lower(sku) AS sku, barcode FROM products WHERE business_id = $1', [businessId]);
  return {
    skus: new Set(rows.map(({ sku }) => sku)),
    barcodes: new Set(rows.flatMap(({ barcode }) => barcode === null ? [] : [barcode])),
  };
}

async function resolveCatalogEntry(
  client: PoolClient, businessId: string, actorId: string,
  kind: 'categories' | 'brands' | 'units', name: string,
  cache: Map<string, string>,
): Promise<string> {
  const key = `${kind}:${name.toLowerCase()}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const match = kind === 'units'
    ? 'lower(name) = lower($2) OR lower(abbreviation) = lower($2)'
    : 'lower(name) = lower($2)';
  const { rows: [found] } = await client.query<{ id: string }>(
    `SELECT id FROM ${kind} WHERE business_id = $1 AND (${match}) ORDER BY created_at, id LIMIT 1`,
    [businessId, name]);
  if (found) {
    cache.set(key, found.id);
    return found.id;
  }
  let created: { id: string } | undefined;
  if (kind === 'units') {
    // Units need a unique abbreviation; derive it from the name and suffix on
    // collision with a different unit.
    for (let attempt = 0; attempt < 20 && !created; attempt += 1) {
      const abbreviation = attempt === 0 ? name.slice(0, 16) : `${name.slice(0, 13)}-${attempt + 1}`;
      const { rows } = await client.query<{ id: string }>(`
        INSERT INTO units (business_id, name, abbreviation, created_by) VALUES ($1, $2, $3, $4)
        ON CONFLICT DO NOTHING RETURNING id
      `, [businessId, name, abbreviation, actorId]);
      created = rows[0];
      if (!created) {
        const { rows: [again] } = await client.query<{ id: string }>(
          `SELECT id FROM units WHERE business_id = $1 AND (${match}) ORDER BY created_at, id LIMIT 1`,
          [businessId, name]);
        if (again) created = again;
      }
    }
  } else {
    const { rows } = await client.query<{ id: string }>(`
      INSERT INTO ${kind} (business_id, name, created_by) VALUES ($1, $2, $3)
      ON CONFLICT (business_id, name) DO NOTHING RETURNING id
    `, [businessId, name, actorId]);
    created = rows[0];
    if (!created) {
      const { rows: [again] } = await client.query<{ id: string }>(
        `SELECT id FROM ${kind} WHERE business_id = $1 AND lower(name) = lower($2) LIMIT 1`, [businessId, name]);
      created = again;
    }
  }
  if (!created) throw new Error(`Could not create ${kind} entry "${name}".`);
  await audit(client, { businessId, actorId, action: 'create', entityType: kind, entityId: created.id });
  cache.set(key, created.id);
  return created.id;
}

@Injectable()
export class ProductImportService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  preview(identity: Identity, businessId: string, input: z.output<typeof productImportPreview>) {
    return this.workspace.inBusiness(identity, businessId, 'products.write', async (client, membership) => {
      await assertLocation(client, businessId, 'warehouses', input.warehouseId.toLowerCase());
      const { results } = validateImportRows(input.rows, await existingKeys(client, businessId), {
        canSetCost: membership.permissions.includes('products.cost'),
        canReceiveStock: membership.permissions.includes('inventory.write'),
      });
      return { summary: summarize(results), rows: results };
    });
  }

  confirm(identity: Identity, businessId: string, input: z.output<typeof productImportConfirm>) {
    const warehouseId = input.warehouseId.toLowerCase();
    return this.workspace.inBusiness(identity, businessId, 'products.write', async (client, membership) => {
      await assertLocation(client, businessId, 'warehouses', warehouseId);
      const canSetCost = membership.permissions.includes('products.cost');
      const { results, valid } = validateImportRows(input.rows, await existingKeys(client, businessId), {
        canSetCost,
        canReceiveStock: membership.permissions.includes('inventory.write'),
      });
      const cache = new Map<string, string>();
      let imported = 0;
      let stockReceipts = 0;
      for (const row of valid) {
        const categoryId = row.category
          ? await resolveCatalogEntry(client, businessId, identity.id, 'categories', row.category, cache) : null;
        const brandId = row.brand
          ? await resolveCatalogEntry(client, businessId, identity.id, 'brands', row.brand, cache) : null;
        const unitId = row.unit
          ? await resolveCatalogEntry(client, businessId, identity.id, 'units', row.unit, cache) : null;
        const productId = await insertCatalogProduct(client, businessId, identity.id, {
          name: row.name, sku: row.sku, barcode: row.barcode,
          categoryId, brandId, unitId,
          price: row.price, cost: row.cost, reorderLevel: '0',
        }, canSetCost);
        if (row.status === 'archived') {
          await client.query(
            `UPDATE products SET status = 'archived', archived_at = now(), updated_at = now()
             WHERE business_id = $1 AND id = $2`, [businessId, productId]);
        }
        imported += 1;
        if (decimalToInteger(row.openingStock, 3) > 0n) {
          const quantityText = asQuantity(decimalToInteger(row.openingStock, 3));
          await postOpeningStockReceipt(client, {
            businessId, actorId: identity.id, warehouseId, productId,
            quantity: quantityText,
            clientId: importMovementClientId(input.clientId, row.sku),
            hash: payloadHash({ warehouseId, productId, quantity: quantityText }),
          });
          stockReceipts += 1;
        }
      }
      await audit(client, {
        businessId, actorId: identity.id, action: 'import', entityType: 'product_import', entityId: input.clientId,
        details: { clientId: input.clientId, imported, stockReceipts, ...summarize(results) },
      });
      return { summary: { ...summarize(results), imported, stockReceipts }, rows: results };
    });
  }
}
