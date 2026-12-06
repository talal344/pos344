import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import type { Identity } from './auth.js';
import type { catalogKind, productCreate, productQuery, productUpdate } from './contracts.js';
import { ApiError, conflict, missing } from './errors.js';
import { lockTransactionKey } from './stock.js';
import { amountFromMinor, assertLocation, audit, decimalToInteger, WorkspaceService } from './workspace.js';

type ProductRow = {
  id: string; name: string; sku: string; barcode: string | null; description: string | null;
  categoryId: string | null; brandId: string | null; unitId: string | null; priceMinor: string; costMinor: string | null;
  stock: string; reorderLevel: string; status: 'active' | 'archived'; version: number; createdAt: Date; updatedAt: Date;
};

type ProductInput = z.output<typeof productCreate>;
type CatalogKind = z.output<typeof catalogKind>;
type CatalogWrite = { name: string } | { name: string; abbreviation: string };
type CatalogRow = { id: string; name: string; version: number; abbreviation?: string };
const productColumns = `p.id, p.name, p.sku, p.barcode, p.description, p.category_id AS "categoryId", p.brand_id AS "brandId",
  p.unit_id AS "unitId", p.sale_price_minor AS "priceMinor", CASE WHEN $3::boolean THEN p.cost_price_minor END AS "costMinor",
  COALESCE((SELECT sum(ib.quantity) FROM inventory_balances ib WHERE ib.business_id = p.business_id
            AND ib.product_id = p.id AND ($2::uuid IS NULL OR ib.warehouse_id = $2)), 0::numeric)::text AS stock,
  p.reorder_level::text AS "reorderLevel", p.status, p.version, p.created_at AS "createdAt", p.updated_at AS "updatedAt"`;

function asProduct({ priceMinor, costMinor, ...row }: ProductRow) {
  return { ...row, price: amountFromMinor(priceMinor), cost: costMinor === null ? null : amountFromMinor(costMinor) };
}

async function readProduct(client: PoolClient, businessId: string, productId: string, canReadCost: boolean) {
  const { rows: [row] } = await client.query<ProductRow>(`
    SELECT ${productColumns} FROM products p WHERE p.business_id = $1 AND p.id = $4
  `, [businessId, null, canReadCost, productId]);
  if (!row) missing('Product not found.');
  return asProduct(row);
}

const productWriteColumns = {
  name: 'name', sku: 'sku', barcode: 'barcode', description: 'description', categoryId: 'category_id',
  brandId: 'brand_id', unitId: 'unit_id', price: 'sale_price_minor', cost: 'cost_price_minor', reorderLevel: 'reorder_level',
} as const satisfies Record<keyof ProductInput, string>;

function productWriteValues(input: Partial<ProductInput>) {
  return (Object.keys(productWriteColumns) as Array<keyof ProductInput>).flatMap((key) => {
    const value = input[key];
    if (value === undefined) return [];
    const parameter = (key === 'price' || key === 'cost') && value !== null ? decimalToInteger(value, 2).toString() : value;
    return [{ column: productWriteColumns[key], value: parameter }];
  });
}

@Injectable()
export class ProductService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  catalog(identity: Identity, businessId: string) {
    return this.workspace.inBusiness(identity, businessId, 'products.read', async (client) => {
      const { rows: [catalog] } = await client.query<Record<CatalogKind, CatalogRow[]>>(`
        SELECT
          (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'version', version) ORDER BY name), '[]'::jsonb)
            FROM categories WHERE business_id = $1) AS categories,
          (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'version', version) ORDER BY name), '[]'::jsonb)
            FROM brands WHERE business_id = $1) AS brands,
          (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'version', version, 'abbreviation', abbreviation) ORDER BY name), '[]'::jsonb)
            FROM units WHERE business_id = $1) AS units
      `, [businessId]);
      if (!catalog) throw new Error('The product catalog could not be read.');
      return catalog;
    });
  }

  createCatalogEntry(identity: Identity, businessId: string, kind: CatalogKind, input: CatalogWrite) {
    return this.workspace.inBusiness(identity, businessId, 'products.write', async (client) => {
      const unit = kind === 'units';
      const values = [businessId, input.name, identity.id];
      if (unit && 'abbreviation' in input) values.push(input.abbreviation);
      const { rows: [row] } = await client.query<CatalogRow>(`
        INSERT INTO ${kind} (business_id, name, created_by${unit ? ', abbreviation' : ''})
        VALUES ($1, $2, $3${unit ? ', $4' : ''}) RETURNING id, name, version${unit ? ', abbreviation' : ''}
      `, values);
      if (!row) throw new Error('Catalog creation did not return a record.');
      await audit(client, { businessId, actorId: identity.id, action: 'create', entityType: kind, entityId: row.id });
      return row;
    });
  }

  updateCatalogEntry(identity: Identity, businessId: string, kind: CatalogKind, entryId: string, input: CatalogWrite & { version: number }) {
    return this.workspace.inBusiness(identity, businessId, 'products.write', async (client) => {
      const unit = kind === 'units';
      const values = [businessId, entryId, input.version, input.name];
      if (unit && 'abbreviation' in input) values.push(input.abbreviation);
      const { rows: [row] } = await client.query<CatalogRow>(`
        UPDATE ${kind} SET name = $4, version = version + 1, updated_at = now()${unit ? ', abbreviation = $5' : ''}
        WHERE business_id = $1 AND id = $2 AND version = $3
        RETURNING id, name, version${unit ? ', abbreviation' : ''}
      `, values);
      if (!row) {
        const existing = await client.query(`SELECT 1 FROM ${kind} WHERE business_id = $1 AND id = $2`, [businessId, entryId]);
        if (existing.rowCount) conflict('STALE_VERSION', 'This catalog entry changed. Reopen the editor before saving.');
        missing('Catalog entry not found.');
      }
      await audit(client, { businessId, actorId: identity.id, action: 'update', entityType: kind, entityId: row.id });
      return row;
    });
  }

  list(identity: Identity, businessId: string, query: z.output<typeof productQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'products.read', async (client, membership) => {
      if (query.warehouseId) await assertLocation(client, businessId, 'warehouses', query.warehouseId);
      const filter = `p.business_id = $1 AND ($2 = 'all' OR p.status = $2)
        AND ($3 = '' OR p.name ILIKE '%' || $3 || '%' OR p.sku ILIKE '%' || $3 || '%' OR p.barcode ILIKE '%' || $3 || '%')
        AND ($4::uuid IS NULL OR p.category_id = $4)`;
      const parameters = [businessId, query.status, query.q.replace(/[\\%_]/g, '\\$&'), query.categoryId ?? null];
      const { rows: [counts] } = await client.query<{ total: number }>(`SELECT count(*)::int AS total FROM products p WHERE ${filter}`, parameters);
      const listingFilter = `p.business_id = $1 AND ($4 = 'all' OR p.status = $4)
        AND ($5 = '' OR p.name ILIKE '%' || $5 || '%' OR p.sku ILIKE '%' || $5 || '%' OR p.barcode ILIKE '%' || $5 || '%')
        AND ($6::uuid IS NULL OR p.category_id = $6)`;
      const { rows } = await client.query<ProductRow>(`
        SELECT ${productColumns} FROM products p WHERE ${listingFilter}
        ORDER BY p.name, p.id LIMIT $7 OFFSET $8
      `, [businessId, query.warehouseId ?? null, membership.permissions.includes('products.cost'), ...parameters.slice(1),
        query.limit, (query.page - 1) * query.limit]);
      return { items: rows.map(asProduct), total: counts?.total ?? 0, page: query.page, limit: query.limit };
    });
  }

  get(identity: Identity, businessId: string, productId: string) {
    return this.workspace.inBusiness(identity, businessId, 'products.read', (client, membership) =>
      readProduct(client, businessId, productId, membership.permissions.includes('products.cost')));
  }

  create(identity: Identity, businessId: string, body: ProductInput) {
    return this.workspace.inBusiness(identity, businessId, 'products.write', async (client, membership) => {
      const canReadCost = membership.permissions.includes('products.cost');
      if (!canReadCost && decimalToInteger(body.cost, 2) > 0n) throw new ApiError(403, 'COST_PERMISSION_REQUIRED', 'Your role does not allow setting product cost.');
      const fields = productWriteValues(body);
      const { rows: [product] } = await client.query<{ id: string }>(`
        INSERT INTO products (business_id, created_by, ${fields.map(({ column }) => column).join(', ')})
        VALUES ($1, $2, ${fields.map((_, index) => `$${index + 3}`).join(', ')}) RETURNING id
      `, [businessId, identity.id, ...fields.map(({ value }) => value)]);
      if (!product) throw new Error('Product creation did not return an ID.');
      await audit(client, { businessId, actorId: identity.id, action: 'create', entityType: 'product', entityId: product.id });
      return readProduct(client, businessId, product.id, canReadCost);
    });
  }

  update(identity: Identity, businessId: string, productId: string, input: z.output<typeof productUpdate>) {
    const { version, ...fields } = input;
    return this.workspace.inBusiness(identity, businessId, 'products.write', async (client, membership) => {
      const canReadCost = membership.permissions.includes('products.cost');
      if (!canReadCost && fields.cost !== undefined) throw new ApiError(403, 'COST_PERMISSION_REQUIRED', 'Your role does not allow setting product cost.');
      await lockTransactionKey(client, businessId, 'product', productId);
      const values = productWriteValues(fields);
      const { rowCount } = await client.query(`
        UPDATE products SET ${values.map(({ column }, index) => `${column} = $${index + 4}`).join(', ')},
          version = version + 1, updated_at = now()
        WHERE business_id = $1 AND id = $2 AND version = $3 AND status = 'active'
      `, [businessId, productId, version, ...values.map(({ value }) => value)]);
      if (!rowCount) await this.rejectChange(client, businessId, productId);
      await audit(client, { businessId, actorId: identity.id, action: 'update', entityType: 'product', entityId: productId });
      return readProduct(client, businessId, productId, canReadCost);
    });
  }

  archive(identity: Identity, businessId: string, productId: string, version: number) {
    return this.workspace.inBusiness(identity, businessId, 'products.write', async (client, membership) => {
      await lockTransactionKey(client, businessId, 'product', productId);
      const { rows: [remaining] } = await client.query(`
        SELECT 1 FROM inventory_balances WHERE business_id = $1 AND product_id = $2 AND quantity > 0 LIMIT 1
      `, [businessId, productId]);
      if (remaining) conflict('STOCK_REMAINS', 'Sell or clear the remaining stock before archiving this product.');
      const { rowCount } = await client.query(`
        UPDATE products SET status = 'archived', archived_at = now(), updated_at = now(), version = version + 1
        WHERE business_id = $1 AND id = $2 AND version = $3 AND status = 'active'
      `, [businessId, productId, version]);
      if (!rowCount) await this.rejectChange(client, businessId, productId);
      await audit(client, { businessId, actorId: identity.id, action: 'archive', entityType: 'product', entityId: productId });
      return readProduct(client, businessId, productId, membership.permissions.includes('products.cost'));
    });
  }

  private async rejectChange(client: PoolClient, businessId: string, productId: string): Promise<never> {
    const { rows: [product] } = await client.query<{ status: string }>(
      `SELECT status FROM products WHERE business_id = $1 AND id = $2`, [businessId, productId]);
    if (!product) missing('Product not found.');
    if (product.status === 'archived') conflict('ARCHIVED_PRODUCT', 'Archived products are read-only.');
    return conflict('STALE_VERSION', 'The product changed. Refresh it before saving.');
  }
}
