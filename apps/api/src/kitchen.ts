import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id, label, page } from './contracts.js';
import { parse } from './errors.js';
import { assertRestaurant } from './restaurant.js';
import { assertLocation, audit, WorkspaceService } from './workspace.js';

const readTickets = ['sales.read', 'sales.write'];
const branchQuery = z.strictObject({ branchId: id });
const boardQuery = branchQuery.extend({ stationId: id.optional(), page });
const stationInput = branchQuery.extend({ name: label });
const dispatchInput = z.strictObject({ orderId: id, version: z.number().int().positive().max(2_147_483_647), stationId: id });
const transition = z.strictObject({ expected: z.enum(['queued', 'preparing', 'ready']) });
const pageSize = 20;

@ApiTags('Kitchen')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/restaurant/kitchen')
export class KitchenController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get('stations')
  stations(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Query() input: unknown) {
    const business = parse(id, target);
    const { branchId } = parse(branchQuery, input);
    return this.workspace.inBusiness(user, business, [...readTickets, 'settings.manage'], async (client) => {
      await assertRestaurant(client, business);
      await assertLocation(client, business, 'branches', branchId);
      const { rows } = await client.query(
        'SELECT id, name FROM kitchen_stations WHERE (business_id, branch_id) = ($1,$2) ORDER BY lower(name), id',
        [business, branchId]);
      return { data: { items: rows } };
    });
  }

  @Post('stations')
  createStation(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Body() input: unknown) {
    const business = parse(id, target);
    const { branchId, name } = parse(stationInput, input);
    return this.workspace.inBusiness(user, business, 'settings.manage', async (client) => {
      await assertRestaurant(client, business);
      await assertLocation(client, business, 'branches', branchId);
      const { rows: [station] } = await client.query<{ id: string; name: string }>(
        'INSERT INTO kitchen_stations (business_id, branch_id, name, created_by) VALUES ($1,$2,$3,$4) RETURNING id, name',
        [business, branchId, name, user.id]);
      if (!station) throw new Error('Kitchen station creation did not return an ID.');
      await audit(client, { businessId: business, actorId: user.id, action: 'create', entityType: 'kitchen_station', entityId: station.id });
      return { data: station };
    });
  }

  @Get('tickets')
  tickets(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Query() input: unknown) {
    const business = parse(id, target);
    const { branchId, stationId, page: number } = parse(boardQuery, input);
    return this.workspace.inBusiness(user, business, readTickets, async (client) => {
      await assertRestaurant(client, business);
      await assertLocation(client, business, 'branches', branchId);
      const { rows } = await client.query(`
        SELECT k.id, k.table_name AS "tableName", k.order_version AS "orderVersion", k.status, k.items,
          k.updated_at AS "updatedAt", s.name AS "stationName",
          (SELECT jsonb_build_object('items', p.items, 'stationName', previous_station.name, 'tableName', p.table_name)
           FROM kitchen_tickets p JOIN kitchen_stations previous_station
             ON (previous_station.business_id, previous_station.branch_id, previous_station.id) =
             (p.business_id, p.branch_id, p.station_id)
           WHERE (p.business_id, p.order_id) = (k.business_id, k.order_id) AND p.order_version < k.order_version
           ORDER BY p.order_version DESC LIMIT 1) AS previous
        FROM kitchen_tickets k JOIN kitchen_stations s
          ON (s.business_id, s.branch_id, s.id) = (k.business_id, k.branch_id, k.station_id)
        WHERE (k.business_id, k.branch_id) = ($1,$2) AND ($3::uuid IS NULL OR k.station_id = $3)
        ORDER BY k.updated_at DESC, k.id DESC LIMIT $4 OFFSET $5
      `, [business, branchId, stationId ?? null, pageSize + 1, (number - 1) * pageSize]);
      return { data: { items: rows.slice(0, pageSize), hasMore: rows.length > pageSize } };
    });
  }

  @Post('tickets')
  @HttpCode(200)
  dispatch(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Body() input: unknown) {
    const business = parse(id, target);
    const order = parse(dispatchInput, input);
    return this.workspace.inBusiness(user, business, 'sales.write', async (client) => {
      const { rows: [ticket] } = await client.query<{ id: string }>('SELECT send_kitchen_ticket($1,$2,$3,$4) AS id',
        [business, order.orderId, order.version, order.stationId]);
      return { data: ticket };
    });
  }

  @Post('tickets/:id/advance')
  @HttpCode(200)
  advance(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Param('id') ticket: string, @Body() input: unknown) {
    const business = parse(id, target);
    const key = parse(id, ticket);
    const { expected } = parse(transition, input);
    return this.workspace.inBusiness(user, business, 'sales.write', async (client) => {
      await client.query('SELECT advance_kitchen_ticket($1,$2,$3)', [business, key, expected]);
      return { data: { id: key } };
    });
  }
}
