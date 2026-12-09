import { Body, Controller, Get, Inject, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id, label, page, productCreate } from './contracts.js';
import { describeBody } from './controllers.js';
import { conflict, missing, parse } from './errors.js';
import { insertCatalogProduct } from './products.js';
import { lockTransactionKey } from './stock.js';
import { amountFromMinor, assertLocation, audit, WorkspaceService } from './workspace.js';

const styleQuery = z.strictObject({ q: z.string().trim().max(120).default(''), page });
const variantQuery = z.strictObject({ warehouseId: id, page });
const styleInput = z.strictObject({ code: label.max(48), name: label.max(70) });
const styleUpdate = styleInput.extend({ version: z.number().int().min(1).max(2_147_483_646) });
const variantOptions = z.strictObject({
  size: label.max(20),
  color: label.max(24),
});
const variantInput = productCreate.pick({ sku: true, barcode: true, price: true, cost: true, reorderLevel: true }).extend(variantOptions.shape);
const bulkInput = z.strictObject({ items: z.array(variantInput).min(1).max(30) });
const linkInput = variantOptions.extend({ productId: id });
const pageSize = 20;
type Style = { id: string; code: string; name: string; version: number };

async function requireApparel(client: PoolClient, businessId: string) {
  const { rows: [row] } = await client.query<{ apparel: boolean }>('SELECT is_apparel_business($1) AS apparel', [businessId]);
  if (!row?.apparel) missing('Apparel catalog is available for clothing businesses.');
}

async function readStyle(client: PoolClient, businessId: string, styleId: string) {
  const { rows: [style] } = await client.query<Style>(
    'SELECT id, code, name, version FROM apparel_styles WHERE business_id = $1 AND id = $2', [businessId, styleId]);
  if (!style) missing('Apparel style not found.');
  return style;
}

async function linkVariant(client: PoolClient, businessId: string, actorId: string, styleId: string,
  productId: string, { size, color }: z.output<typeof variantOptions>, action: 'link' | 'create' = 'link') {
  const inserted = await client.query(`
    INSERT INTO apparel_variants (business_id, style_id, product_id, size, color) VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT DO NOTHING
  `, [businessId, styleId, productId, size, color]);
  if (!inserted.rowCount) {
    const linked = await client.query('SELECT product_id FROM apparel_variants WHERE (business_id, product_id) = ($1,$2)', [businessId, productId]);
    if (linked.rowCount) conflict('APPAREL_PRODUCT_LINKED', 'This SKU is already linked to a style.');
    conflict('APPAREL_VARIANT_EXISTS', 'A SKU already uses this size and color for the style.');
  }
  await audit(client, { businessId, actorId, action, entityType: 'apparel_variant', entityId: productId,
    details: { styleId, size, color } });
}

async function createVariant(client: PoolClient, businessId: string, actorId: string, style: Style,
  { size, color, ...product }: z.output<typeof variantInput>, canCost: boolean) {
  const productId = await insertCatalogProduct(client, businessId, actorId, { ...product, name: `${style.name} · ${size} · ${color}` }, canCost);
  await linkVariant(client, businessId, actorId, style.id, productId, { size, color }, 'create');
  return productId;
}

@ApiTags('Apparel')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/apparel/styles')
export class ApparelController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get()
  list(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Query() query: unknown) {
    const businessId = parse(id, target);
    const { q, page } = parse(styleQuery, query);
    return this.workspace.inBusiness(user, businessId, 'products.read', async (client) => {
      await requireApparel(client, businessId);
      const { rows } = await client.query(`
        SELECT s.id, s.code, s.name, s.version, (SELECT count(*)::int FROM apparel_variants v
          WHERE v.business_id = s.business_id AND v.style_id = s.id) AS "variantCount"
        FROM apparel_styles s WHERE s.business_id = $1
          AND ($2 = '' OR strpos(lower(s.name), lower($2)) > 0 OR strpos(lower(s.code), lower($2)) > 0)
        ORDER BY lower(s.name), s.id LIMIT $3 OFFSET $4`, [businessId, q, pageSize + 1, (page - 1) * pageSize]);
      return { data: { items: rows.slice(0, pageSize), hasMore: rows.length > pageSize } };
    });
  }

  @Post()
  @describeBody(styleInput)
  create(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Body() body: unknown) {
    const businessId = parse(id, target);
    const { code, name } = parse(styleInput, body);
    return this.workspace.inBusiness(user, businessId, 'products.write', async (client) => {
      await requireApparel(client, businessId);
      const { rows: [style] } = await client.query<Style>(`
        INSERT INTO apparel_styles (business_id, code, name, created_by) VALUES ($1, $2, $3, $4)
        ON CONFLICT (business_id, lower(code)) DO NOTHING RETURNING id, code, name, version`, [businessId, code, name, user.id]);
      if (!style) conflict('APPAREL_STYLE_CODE_USED', 'A style already uses this code.');
      await audit(client, { businessId, actorId: user.id, action: 'create', entityType: 'apparel_style', entityId: style.id });
      return { data: style };
    });
  }

  @Patch(':styleId')
  @describeBody(styleUpdate)
  update(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Param('styleId') style: string, @Body() body: unknown) {
    const businessId = parse(id, target);
    const styleId = parse(id, style);
    const { code, name, version } = parse(styleUpdate, body);
    return this.workspace.inBusiness(user, businessId, 'products.write', async (client) => {
      await requireApparel(client, businessId);
      const { rows: [saved] } = await client.query<Style>(`
        UPDATE apparel_styles SET name = $3, code = $4, version = version + 1
        WHERE (business_id,id,version) = ($1,$2,$5) RETURNING id, code, name, version
      `, [businessId, styleId, name, code, version]);
      if (!saved) {
        await readStyle(client, businessId, styleId);
        conflict('APPAREL_STYLE_CHANGED', 'This style changed. Reload it before saving.');
      }
      await audit(client, { businessId, actorId: user.id, action: 'update', entityType: 'apparel_style', entityId: saved.id });
      return { data: saved };
    });
  }

  @Get(':styleId/variants')
  variants(@CurrentIdentity() user: Identity, @Param('businessId') target: string,
    @Param('styleId') style: string, @Query() query: unknown) {
    const businessId = parse(id, target);
    const styleId = parse(id, style);
    const { warehouseId, page } = parse(variantQuery, query);
    return this.workspace.inBusiness(user, businessId, 'products.read', async (client) => {
      const style = await readStyle(client, businessId, styleId);
      await assertLocation(client, businessId, 'warehouses', warehouseId);
      const { rows } = await client.query<{
        productId: string; sku: string; barcode: string | null; status: string; size: string; color: string; priceMinor: string; stock: string;
      }>(`
        SELECT p.id AS "productId", p.sku, p.barcode, p.status, v.size, v.color, p.sale_price_minor AS "priceMinor",
          COALESCE(ib.quantity, 0)::text AS stock
        FROM apparel_variants v
        JOIN products p ON (p.business_id, p.id) = (v.business_id, v.product_id)
        LEFT JOIN inventory_balances ib ON (ib.business_id, ib.warehouse_id, ib.product_id) = (v.business_id, $3, v.product_id)
        WHERE (v.business_id, v.style_id) = ($1, $2)
        ORDER BY lower(v.color), lower(v.size), v.product_id LIMIT $4 OFFSET $5`,
      [businessId, styleId, warehouseId, pageSize + 1, (page - 1) * pageSize]);
      const items = rows.slice(0, pageSize).map(({ priceMinor, ...row }) => ({ ...row, price: amountFromMinor(priceMinor) }));
      return { data: { style, items, hasMore: rows.length > pageSize } };
    });
  }

  @Post(':styleId/variants')
  @describeBody(variantInput)
  addVariant(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Param('styleId') style: string, @Body() body: unknown) {
    const businessId = parse(id, target);
    const styleId = parse(id, style);
    const product = parse(variantInput, body);
    return this.workspace.inBusiness(user, businessId, 'products.write', async (client, membership) => {
      const style = await readStyle(client, businessId, styleId);
      const productId = await createVariant(client, businessId, user.id, style, product, membership.permissions.includes('products.cost'));
      return { data: { productId } };
    });
  }

  @Post(':styleId/variants/bulk')
  @describeBody(bulkInput)
  bulk(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Param('styleId') style: string, @Body() body: unknown) {
    const businessId = parse(id, target);
    const styleId = parse(id, style);
    const { items } = parse(bulkInput, body);
    return this.workspace.inBusiness(user, businessId, 'products.write', async (client, membership) => {
      const style = await readStyle(client, businessId, styleId);
      const canCost = membership.permissions.includes('products.cost');
      const productIds: string[] = [];
      for (const item of items) productIds.push(await createVariant(client, businessId, user.id, style, item, canCost));
      return { data: { productIds } };
    });
  }

  @Post(':styleId/variants/link')
  @describeBody(linkInput)
  link(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Param('styleId') style: string, @Body() body: unknown) {
    const businessId = parse(id, target);
    const styleId = parse(id, style);
    const { productId, ...options } = parse(linkInput, body);
    return this.workspace.inBusiness(user, businessId, 'products.write', async (client) => {
      await readStyle(client, businessId, styleId);
      await lockTransactionKey(client, businessId, 'product', productId.toLowerCase());
      const active = await client.query("SELECT id FROM products WHERE (business_id,id) = ($1,$2) AND status = 'active'", [businessId, productId]);
      if (!active.rowCount) missing('Active product not found.');
      await linkVariant(client, businessId, user.id, styleId, productId, options);
      return { data: { productId } };
    });
  }
}
