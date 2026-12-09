import { Body, Controller, Get, Inject, Param, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id, limit, page, recipeUpdate } from './contracts.js';
import { describeBody } from './controllers.js';
import { ApiError, conflict, parse } from './errors.js';
import { assertRestaurant } from './restaurant.js';
import { WorkspaceService } from './workspace.js';

const filters = z.strictObject({ page, limit });
const entries = `
  SELECT r.product_id AS "productId", p.name, p.sku, r.version, r.active,
    coalesce((SELECT jsonb_agg(jsonb_build_object('productId', i.id, 'name', i.name, 'sku', i.sku,
      'unit', u.name, 'quantity', line.quantity::text) ORDER BY i.name, i.id)
      FROM restaurant_recipe_lines line
      JOIN products i ON (i.business_id, i.id) = (line.business_id, line.ingredient_id)
      LEFT JOIN units u ON (u.business_id, u.id) = (i.business_id, i.unit_id)
      WHERE (line.business_id, line.product_id) = (r.business_id, r.product_id)), '[]'::jsonb) AS ingredients
  FROM restaurant_recipes r JOIN products p ON (p.business_id, p.id) = (r.business_id, r.product_id)`;

@ApiTags('Restaurant recipes')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/restaurant/recipes')
export class RestaurantRecipesController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get()
  list(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() input: unknown) {
    const scope = parse(id, business);
    const query = parse(filters, input);
    return this.workspace.inBusiness(user, scope, 'products.read', async (client) => {
      await assertRestaurant(client, scope);
      const { rows: [count] } = await client.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM restaurant_recipes WHERE business_id = $1', [scope]);
      const { rows: items } = await client.query(`${entries} WHERE r.business_id = $1 ORDER BY p.name, p.id LIMIT $2 OFFSET $3`,
        [scope, query.limit, (query.page - 1) * query.limit]);
      return { data: { ...query, total: count?.total ?? 0, items } };
    });
  }

  @Get(':productId')
  get(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('productId') product: string) {
    const scope = parse(id, business);
    const target = parse(id, product);
    return this.workspace.inBusiness(user, scope, 'products.read', async (client) => {
      await assertRestaurant(client, scope);
      const { rows: [saved] } = await client.query(`${entries} WHERE (r.business_id, r.product_id) = ($1, $2)`, [scope, target]);
      return { data: saved ?? null };
    });
  }

  @Put(':productId')
  @describeBody(recipeUpdate)
  save(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('productId') product: string,
    @Body() input: unknown) {
    const scope = parse(id, business);
    const target = parse(id, product);
    const body = parse(recipeUpdate, input);
    return this.workspace.inBusiness(user, scope, 'products.write', async (client) => {
      await assertRestaurant(client, scope);
      try {
        const { rows: [saved] } = await client.query<{ version: number }>(
          'SELECT save_restaurant_recipe($1,$2,$3,$4,$5) AS version',
          [scope, target, body.version, body.ingredients.map(({ productId }) => productId), body.ingredients.map(({ quantity }) => quantity)]);
        return { data: { productId: target, version: saved?.version } };
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (code === 'P0491') conflict('RECIPE_CHANGED', 'The recipe changed. Reopen it before saving.');
        if (code === 'P0492') throw new ApiError(400, 'INVALID_RECIPE', 'Choose active products and distinct ingredients. Ingredients cannot have their own recipes.');
        throw error;
      }
    });
  }
}
