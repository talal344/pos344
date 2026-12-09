import { Body, Controller, Get, Inject, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { completeProduction, id, limit, page, planProduction, recordProductionWastage, reverseProductionWastage } from './contracts.js';
import { describeBody } from './controllers.js';
import { conflict, missing, parse } from './errors.js';
import { InventoryOperations } from './inventory-operations.js';
import { assertRestaurant } from './restaurant.js';
import { amountFromMinor, assertLocation, WorkspaceService } from './workspace.js';

const filters = z.strictObject({ warehouseId: id, page, limit, status: z.enum(['planned', 'posted', 'canceled']).optional() });
const recipeSearch = z.strictObject({ q: z.string().trim().max(120).default('') });
const wastageFilters = z.strictObject({ warehouseId: id, orderId: id.optional(), page, limit });
type ProductionCostRow = { costMinor: string | null };

function withCost<T extends ProductionCostRow>({ costMinor, ...row }: T) {
  return { ...row, cost: costMinor === null ? null : amountFromMinor(costMinor) };
}

const orders = `
  SELECT o.id, o.warehouse_id AS "warehouseId", p.name, p.sku, o.recipe_version AS "recipeVersion",
    o.scheduled_date::text AS "scheduledDate", o.planned_quantity::text AS "plannedQuantity",
    o.actual_quantity::text AS "actualQuantity", o.status, o.created_at AS "createdAt", o.resolved_at AS "resolvedAt",
    CASE WHEN $2::boolean THEN m.value_delta_minor::text END AS "costMinor"
  FROM restaurant_production_orders o JOIN products p ON (p.business_id, p.id) = (o.business_id, o.product_id)
  LEFT JOIN restaurant_recipe_batches b ON (b.business_id, b.production_order_id) = (o.business_id, o.id)
  LEFT JOIN inventory_movements m ON (m.business_id, m.recipe_batch_id, m.product_id) = (b.business_id, b.id, o.product_id)`;

@ApiTags('Restaurant production')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/restaurant/production')
export class RestaurantProductionController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService,
    @Inject(InventoryOperations) private readonly inventory: InventoryOperations) {}

  @Get()
  list(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() input: unknown) {
    const scope = parse(id, business);
    const query = parse(filters, input);
    return this.workspace.inBusiness(user, scope, 'inventory.read', async (client, membership) => {
      await assertRestaurant(client, scope);
      await assertLocation(client, scope, 'warehouses', query.warehouseId);
      const { rows: [count] } = await client.query<{ total: number }>(`
        SELECT count(*)::int AS total FROM restaurant_production_orders
        WHERE (business_id, warehouse_id) = ($1, $2) AND ($3::text IS NULL OR status = $3)
      `, [scope, query.warehouseId, query.status ?? null]);
      const { rows } = await client.query<ProductionCostRow>(`
        ${orders}
        WHERE (o.business_id, o.warehouse_id) = ($1, $3) AND ($4::text IS NULL OR o.status = $4)
        ORDER BY o.scheduled_date DESC, o.id DESC LIMIT $5 OFFSET $6
      `, [scope, membership.permissions.includes('products.cost'), query.warehouseId, query.status ?? null,
        query.limit, (query.page - 1) * query.limit]);
      return { data: { items: rows.map(withCost), total: count?.total ?? 0, page: query.page, limit: query.limit } };
    });
  }

  @Get('recipes')
  recipes(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() input: unknown) {
    const scope = parse(id, business);
    const { q } = parse(recipeSearch, input);
    return this.workspace.inBusiness(user, scope, 'inventory.read', async (client) => {
      await assertRestaurant(client, scope);
      const { rows } = await client.query(`
        SELECT p.id AS "productId", p.name, p.sku, r.version AS "recipeVersion"
        FROM restaurant_recipes r JOIN products p ON (p.business_id, p.id) = (r.business_id, r.product_id)
        WHERE r.business_id = $1 AND r.active AND p.status = 'active'
          AND (p.name ILIKE $2 OR p.sku ILIKE $2)
        ORDER BY p.name, p.id LIMIT 15
      `, [scope, '%' + q.replace(/[\\%_]/g, '\\$&') + '%']);
      return { data: rows };
    });
  }

  @Get('wastage')
  wastage(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() input: unknown) {
    const scope = parse(id, business);
    const query = parse(wastageFilters, input);
    return this.workspace.inBusiness(user, scope, 'inventory.read', async (client, membership) => {
      await assertRestaurant(client, scope);
      await assertLocation(client, scope, 'warehouses', query.warehouseId);
      const filter = `WHERE (d.business_id, d.warehouse_id) = ($1,$2) AND d.production_order_id IS NOT NULL
        AND ($3::uuid IS NULL OR d.production_order_id = $3)`;
      const params = [scope, query.warehouseId, query.orderId ?? null];
      const { rows: [count] } = await client.query<{ total: number }>(`
        SELECT count(*)::int AS total FROM inventory_documents d ${filter}
      `, params);
      const { rows } = await client.query<ProductionCostRow>(`
        SELECT d.id, d.number, d.production_order_id AS "orderId", d.reverses_document_id AS "reversesId",
          reversal.id AS "reversedById", d.created_at AS "createdAt", d.note AS reason, p.name, p.sku,
          abs(l.quantity_delta)::text AS quantity, CASE WHEN $4::boolean THEN abs(l.value_delta_minor)::text END AS "costMinor"
        FROM inventory_documents d
        JOIN inventory_document_lines l ON (l.business_id, l.document_id) = (d.business_id, d.id)
        JOIN products p ON (p.business_id, p.id) = (l.business_id, l.product_id)
        LEFT JOIN inventory_documents reversal ON (reversal.business_id, reversal.reverses_document_id) = (d.business_id, d.id)
        ${filter}
        ORDER BY d.created_at DESC, d.id DESC LIMIT $5 OFFSET $6
      `, [...params, membership.permissions.includes('products.cost'), query.limit, (query.page - 1) * query.limit]);
      return { data: { items: rows.map(withCost), total: count?.total ?? 0, page: query.page, limit: query.limit } };
    });
  }

  @Get(':orderId')
  detail(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('orderId') orderId: string) {
    const scope = parse(id, business);
    const target = parse(id, orderId);
    return this.workspace.inBusiness(user, scope, 'inventory.read', async (client, membership) => {
      await assertRestaurant(client, scope);
      const showCost = membership.permissions.includes('products.cost');
      const { rows: [order] } = await client.query<ProductionCostRow>(`${orders} WHERE (o.business_id, o.id) = ($1,$3)`, [scope, showCost, target]);
      if (!order) missing('Production order not found.');
      const { rows } = await client.query<ProductionCostRow>(`
        SELECT m.id, p.name, p.sku, abs(m.quantity_delta)::text AS quantity, m.movement_type AS "movementType",
          CASE WHEN $2::boolean THEN abs(m.value_delta_minor)::text END AS "costMinor",
          ARRAY(SELECT t.code FROM stock_tag_movements a JOIN stock_tags t ON (t.business_id, t.id) = (a.business_id, a.tag_id)
            WHERE (a.business_id, a.movement_id) = (m.business_id, m.id) ORDER BY t.code) AS batches
        FROM restaurant_recipe_batches b
        JOIN inventory_movements m ON (m.business_id, m.recipe_batch_id) = (b.business_id, b.id)
        JOIN products p ON (p.business_id, p.id) = (m.business_id, m.product_id)
        WHERE (b.business_id, b.production_order_id) = ($1, $3)
        ORDER BY m.movement_type, p.name, m.id
      `, [scope, showCost, target]);
      return { data: { ...withCost(order), movements: rows.map(withCost) } };
    });
  }

  @Post()
  @describeBody(planProduction)
  plan(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() input: unknown) {
    const scope = parse(id, business);
    const body = parse(planProduction, input);
    return this.write(user, scope, async (client) => {
      await assertLocation(client, scope, 'warehouses', body.warehouseId);
      return client.query<{ id: string }>('SELECT plan_restaurant_production($1,$2,$3,$4,$5,$6,$7) AS id',
        [scope, body.warehouseId, body.productId, body.recipeVersion, body.quantity, body.scheduledDate, body.clientId]);
    });
  }

  @Post(':orderId/post')
  @describeBody(completeProduction)
  post(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('orderId') orderId: string, @Body() input: unknown) {
    const scope = parse(id, business);
    const target = parse(id, orderId);
    const { quantity } = parse(completeProduction, input);
    return this.write(user, scope, (client) => client.query<{ id: string }>(
      'SELECT finish_restaurant_production($1,$2,$3,false) AS id', [scope, target, quantity]));
  }

  @Post(':orderId/cancel')
  cancel(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('orderId') orderId: string) {
    const scope = parse(id, business);
    const target = parse(id, orderId);
    return this.write(user, scope, (client) => client.query<{ id: string }>(
      'SELECT finish_restaurant_production($1,$2,null,true) AS id', [scope, target]));
  }

  @Post(':orderId/wastage')
  @describeBody(recordProductionWastage)
  async recordWastage(@CurrentIdentity() user: Identity, @Param('businessId') business: string,
    @Param('orderId') orderId: string, @Body() input: unknown) {
    const data = await this.inventory.postProductionWastage(user, parse(id, business), parse(id, orderId), parse(recordProductionWastage, input));
    return { data };
  }

  @Post(':orderId/wastage/:documentId/reverse')
  @describeBody(reverseProductionWastage)
  async reverseWastage(@CurrentIdentity() user: Identity, @Param('businessId') business: string,
    @Param('orderId') orderId: string, @Param('documentId') documentId: string, @Body() input: unknown) {
    const data = await this.inventory.postProductionWastage(user, parse(id, business), parse(id, orderId),
      parse(reverseProductionWastage, input), parse(id, documentId));
    return { data };
  }

  private write(user: Identity, scope: string, run: (client: PoolClient) => Promise<{ rows: { id: string }[] }>) {
    return this.workspace.inBusiness(user, scope, 'inventory.write', async (client) => {
      await assertRestaurant(client, scope);
      try {
        const { rows: [saved] } = await run(client);
        return { data: saved };
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (code === 'P0491') conflict('RECIPE_CHANGED', 'The recipe changed. Choose its current version when planning a new order.');
        if (code === 'P0493') conflict('INSUFFICIENT_INGREDIENT_STOCK', error instanceof Error ? error.message : 'There is insufficient ingredient stock.');
        if (code === 'P0510') missing('Production order not found.');
        if (code === 'P0511') conflict('PRODUCTION_RESOLVED', 'The production order was already posted or canceled.');
        if (code === 'P0512') conflict('IDEMPOTENCY_CONFLICT', 'The command already belongs to a different production plan.');
        throw error;
      }
    });
  }
}
