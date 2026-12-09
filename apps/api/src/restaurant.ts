import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id, label, positiveQuantity } from './contracts.js';
import { conflict, missing, parse } from './errors.js';
import { warehouseSellableStock } from './products.js';
import { amountFromMinor, assertLocation, audit, WorkspaceService } from './workspace.js';

const branchQuery = z.strictObject({ branchId: id });
const warehouseQuery = z.strictObject({ warehouseId: id });
const tableFields = branchQuery.extend({
  name: label,
  area: label.max(80).nullable().optional(),
  column: z.number().int().min(1).max(8).nullable().optional(),
  row: z.number().int().min(1).max(30).nullable().optional(),
});
const completePosition = ({ column, row }: z.output<typeof tableFields>) => (column == null) === (row == null);
const tableCreate = tableFields.refine(completePosition, 'Enter both a column and row to place the table.');
const tableUpdate = tableFields.extend({ version: z.number().int().min(1).max(2_147_483_646) })
  .refine(completePosition, 'Enter both a column and row to place the table.');
const orderRevision = z.strictObject({ id, version: z.number().int().positive().max(2_147_483_647) });
const orderSave = z.strictObject({
  branchId: id, warehouseId: id, tableId: id, order: orderRevision.optional(),
  items: z.array(z.strictObject({ productId: id, quantity: positiveQuantity })).min(1).max(50),
}).refine(({ items }) => new Set(items.map(({ productId }) => productId.toLowerCase())).size === items.length,
  'Combine duplicate product lines.');
const readOrders = ['sales.read', 'sales.write'];

export async function assertRestaurant(client: PoolClient, business: string) {
  const { rows: [row] } = await client.query<{ enabled: boolean }>('SELECT is_restaurant_business($1) AS enabled', [business]);
  if (!row?.enabled) missing('Table orders are available for restaurant businesses.');
}

type OrderProduct = {
  id: string; name: string; sku: string; barcode: string | null; priceMinor: string; stock: string;
  status: 'active' | 'archived'; recipe: boolean;
};
type OrderRow = {
  id: string; tableId: string; tableName: string; version: number; status: 'open' | 'paid' | 'canceled'; saleId: string | null;
  kitchenTicket: { id: string; version: number; status: string; stationName: string } | null;
  items: { product: OrderProduct; quantity: string }[];
};

async function readOrder(client: PoolClient, business: string, warehouse: string, orderId: string) {
  const { rows: [order] } = await client.query<OrderRow>(`
    SELECT o.id, o.table_id AS "tableId", t.name AS "tableName", o.version, o.status, o.sale_id AS "saleId",
      (SELECT jsonb_build_object('id', k.id, 'version', k.order_version, 'status', k.status, 'stationName', st.name)
       FROM kitchen_tickets k JOIN kitchen_stations st ON (st.business_id, st.branch_id, st.id) = (k.business_id, k.branch_id, k.station_id)
       WHERE (k.business_id, k.order_id) = (o.business_id, o.id)
       ORDER BY k.order_version DESC LIMIT 1) AS "kitchenTicket",
      (SELECT jsonb_agg(jsonb_build_object('product', jsonb_build_object(
          'id', p.id, 'name', p.name, 'sku', p.sku, 'barcode', p.barcode, 'priceMinor', p.sale_price_minor::text,
          'stock', CASE WHEN p.status = 'active' THEN coalesce(stock.recipe_stock, ${warehouseSellableStock}) ELSE '0' END,
          'recipe', stock.recipe_stock IS NOT NULL, 'status', p.status),
          'quantity', i.quantity::text) ORDER BY p.name, p.id)
       FROM restaurant_order_items i JOIN products p ON (p.business_id, p.id) = (i.business_id, i.product_id)
       CROSS JOIN LATERAL (SELECT restaurant_recipe_stock(p.business_id, $2, p.id)::text AS recipe_stock) stock
       WHERE (i.business_id, i.order_id) = (o.business_id, o.id)) AS items
    FROM restaurant_orders o JOIN restaurant_tables t ON
      (t.business_id, t.branch_id, t.id) = (o.business_id, o.branch_id, o.table_id)
    WHERE (o.business_id, o.warehouse_id, o.id) = ($1,$2,$3)
  `, [business, warehouse, orderId]);
  if (!order) missing('Table order not found in this warehouse.');
  return { ...order, items: (order.items ?? []).map(({ product: { priceMinor, ...product }, quantity }) =>
    ({ product: { ...product, price: amountFromMinor(priceMinor) }, quantity })) };
}

@ApiTags('Restaurant')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/restaurant')
export class RestaurantController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get('tables')
  list(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Query() query: unknown) {
    const business = parse(id, target);
    const { branchId } = parse(branchQuery, query);
    return this.workspace.inBusiness(user, business, [...readOrders, 'settings.manage'], async (client) => {
      await assertRestaurant(client, business);
      await assertLocation(client, business, 'branches', branchId);
      const { rows } = await client.query(`
        SELECT t.id, t.name, t.area, t.layout_column AS "column", t.layout_row AS "row", t.version,
          opened.id AS "orderId", opened.warehouse_id AS "warehouseId", recent.sale_id AS "lastSaleId"
        FROM restaurant_tables t
        LEFT JOIN restaurant_orders opened ON (opened.business_id, opened.table_id) = (t.business_id, t.id) AND opened.status = 'open'
        LEFT JOIN LATERAL (
          SELECT sale_id FROM restaurant_orders
          WHERE (business_id, table_id) = (t.business_id, t.id) AND status = 'paid' ORDER BY updated_at DESC, id DESC LIMIT 1
        ) recent ON true
        WHERE (t.business_id, t.branch_id) = ($1,$2) ORDER BY lower(t.name), t.id
      `, [business, branchId]);
      return { data: { items: rows } };
    });
  }

  @Post('tables')
  create(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Body() body: unknown) {
    const business = parse(id, target);
    const { branchId, name, area, column, row } = parse(tableCreate, body);
    return this.workspace.inBusiness(user, business, 'settings.manage', async (client) => {
      await assertRestaurant(client, business);
      await assertLocation(client, business, 'branches', branchId);
      const { rows: [table] } = await client.query<{ id: string; name: string }>(
        `INSERT INTO restaurant_tables (business_id, branch_id, name, created_by, area, layout_column, layout_row)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, name, area, layout_column AS "column", layout_row AS "row", version`,
        [business, branchId, name, user.id, area ?? null, column ?? null, row ?? null]);
      if (!table) throw new Error('Table creation did not return an ID.');
      await audit(client, { businessId: business, actorId: user.id, action: 'create', entityType: 'restaurant_table', entityId: table.id });
      return { data: table };
    });
  }

  @Patch('tables/:tableId')
  updateTable(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Param('tableId') tableId: string, @Body() body: unknown) {
    const business = parse(id, target);
    const key = parse(id, tableId);
    const { branchId, version, name, area, column, row } = parse(tableUpdate, body);
    return this.workspace.inBusiness(user, business, 'settings.manage', async (client) => {
      await assertRestaurant(client, business);
      const { rows: [updated] } = await client.query(`
        UPDATE restaurant_tables SET name = $5, area = $6, layout_column = $7, layout_row = $8, version = version + 1
        WHERE (business_id,branch_id,id,version) = ($1,$2,$3,$4)
        RETURNING id, name, area, layout_column AS "column", layout_row AS "row", version
      `, [business, branchId, key, version, name, area ?? null, column ?? null, row ?? null]);
      if (!updated) {
        const exists = await client.query('SELECT id FROM restaurant_tables WHERE (business_id,branch_id,id) = ($1,$2,$3)', [business, branchId, key]);
        if (!exists.rowCount) missing('Table not found in this branch.');
        conflict('RESTAURANT_TABLE_CHANGED', 'The table changed. Reload before saving the layout.');
      }
      await audit(client, { businessId: business, actorId: user.id, action: 'update', entityType: 'restaurant_table', entityId: key });
      return { data: updated };
    });
  }

  @Get('orders/:orderId')
  get(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Param('orderId') orderId: string, @Query() query: unknown) {
    const business = parse(id, target);
    const { warehouseId } = parse(warehouseQuery, query);
    const key = parse(id, orderId);
    return this.workspace.inBusiness(user, business, readOrders, async (client) => {
      await assertRestaurant(client, business);
      return { data: await readOrder(client, business, warehouseId, key) };
    });
  }

  @Post('orders')
  @HttpCode(200)
  save(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Body() body: unknown) {
    const business = parse(id, target);
    const draft = parse(orderSave, body);
    return this.workspace.inBusiness(user, business, 'sales.write', async (client) => {
      await assertRestaurant(client, business);
      const { rows: [saved] } = await client.query<{ id: string }>('SELECT save_restaurant_order($1,$2,$3,$4,$5,$6,$7,$8) AS id',
        [business, draft.branchId, draft.warehouseId, draft.tableId, draft.order?.id ?? null, draft.order?.version ?? null,
          draft.items.map(({ productId }) => productId), draft.items.map(({ quantity }) => quantity)]);
      if (!saved) throw new Error('Table order could not be saved.');
      return { data: await readOrder(client, business, draft.warehouseId, saved.id) };
    });
  }

  @Post('orders/cancel')
  @HttpCode(200)
  cancel(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Body() body: unknown) {
    const business = parse(id, target);
    const order = parse(orderRevision, body);
    return this.workspace.inBusiness(user, business, 'sales.write', async (client) => {
      await assertRestaurant(client, business);
      await client.query('SELECT cancel_restaurant_order($1,$2,$3)', [business, order.id, order.version]);
      return { data: { id: order.id } };
    });
  }

  @Post('orders/transfer')
  @HttpCode(200)
  transfer(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Body() body: unknown) {
    const business = parse(id, target);
    const order = parse(orderRevision.extend({ tableId: id }), body);
    return this.workspace.inBusiness(user, business, 'sales.write', async (client) => {
      await client.query('SELECT transfer_restaurant_order($1,$2,$3,$4)', [business, order.id, order.version, order.tableId]);
      return { data: { id: order.id } };
    });
  }
}
