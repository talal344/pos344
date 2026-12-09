import { Body, Controller, Get, Inject, Param, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Database } from '@pos-pro/database';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id } from './contracts.js';
import { describeBody } from './controllers.js';
import { parse } from './errors.js';

const listing = z.strictObject({
  q: z.string().trim().max(120).default(''),
  page: z.coerce.number().int().min(1).max(50_000).default(1),
});
const update = z.strictObject({
  plan: z.enum(['standard', 'offline']),
  status: z.enum(['active', 'paused']),
  validThrough: z.iso.date().nullable(),
  version: z.number().int().min(1).max(2_147_483_647),
  reason: z.string().trim().min(3).max(250),
});

@ApiTags('Platform')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('platform')
export class PlatformController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get('access')
  access(@CurrentIdentity() user: Identity) {
    return this.database.asUser(user.id, async (client) => {
      const { rows: [data] } = await client.query('SELECT is_platform_administrator() AS administrator');
      return { data };
    });
  }

  @Get('subscriptions')
  subscriptions(@CurrentIdentity() user: Identity, @Query() query: unknown) {
    const { q, page } = parse(listing, query);
    return this.database.asUser(user.id, async (client) => {
      const { rows } = await client.query(`
        SELECT id, name, country, plan, status, state, valid_through AS "validThrough", version
        FROM platform_subscriptions($1, $2)`, [q, (page - 1) * 20]);
      return { data: { items: rows.slice(0, 20), page, hasMore: rows.length > 20 } };
    });
  }

  @Get('subscriptions/:businessId/history')
  history(@CurrentIdentity() user: Identity, @Param('businessId') target: string) {
    const businessId = parse(id, target);
    return this.database.asUser(user.id, async (client) => {
      const { rows } = await client.query(`
        SELECT id, actor_id AS "actorId", previous, current, reason, created_at AS "createdAt"
        FROM platform_subscription_history($1)`, [businessId]);
      return { data: rows };
    });
  }

  @Put('subscriptions/:businessId')
  @describeBody(update)
  change(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Body() body: unknown) {
    const businessId = parse(id, target);
    const { version, plan, status, validThrough, reason } = parse(update, body);
    return this.database.asUser(user.id, async (client) => {
      const { rows: [data] } = await client.query(`
        SELECT change_platform_subscription($1, $2, $3, $4, $5, $6) AS version`,
      [businessId, version, plan, status, validThrough, reason]);
      return { data };
    });
  }
}
