import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Database } from '@pos-pro/database';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id, page } from './contracts.js';
import { describeBody } from './controllers.js';
import { conflict, missing, parse } from './errors.js';
import { WorkspaceService } from './workspace.js';

const listQuery = z.strictObject({ status: z.enum(['open', 'resolved', 'all']).default('open'), page });
const detailsQuery = z.strictObject({ before: z.coerce.number().int().min(1).max(2147483647).optional() });
const message = z.string().trim().min(1).max(2000);
const intake = z.strictObject({ id, subject: z.string().trim().min(3).max(120), message });
const update = z.strictObject({ requestId: id, version: z.number().int().min(1).max(2147483646),
  action: z.enum(['message', 'resolve', 'reopen']), message });

async function list(client: PoolClient, input: unknown) {
  const { status, page: current } = parse(listQuery, input);
  const { rows: [result] } = await client.query<{ cases: unknown[] }>('SELECT list_support_cases($1, $2) AS cases',
    [status, (current - 1) * 20]);
  const items = result?.cases ?? [];
  return { data: { items: items.slice(0, 20), hasMore: items.length > 20 } };
}

async function detail(client: PoolClient, target: string, input: unknown) {
  const { before } = parse(detailsQuery, input);
  const { rows: [result] } = await client.query<{ data: { events: Array<{ version: number }> } | null }>(
    'SELECT read_support_case($1, $2) AS data', [parse(id, target), before ?? null]);
  if (!result?.data) missing('Support case not found.');
  const { events, ...rest } = result.data;
  return { data: { ...rest, events: events.slice(0, 50), nextBefore: events.length > 50 ? events[49]?.version : null } };
}

async function save(client: PoolClient, target: string, input: unknown) {
  const { requestId, version, action, message } = parse(update, input);
  const { rows: [result] } = await client.query<{ outcome: string }>(
    'SELECT update_support_case($1, $2, $3, $4, $5) AS outcome', [parse(id, target), requestId, version, action, message]);
  if (result?.outcome === 'missing') missing('Support case not found.');
  if (result?.outcome !== 'saved') conflict('SUPPORT_CASE_CHANGED', 'The support case changed. Review the conversation and try again.');
  return { data: { saved: true } };
}

@ApiTags('Support')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/support/cases')
export class BusinessSupportController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get()
  list(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string, @Query() query: unknown) {
    return this.workspace.inBusiness(user, parse(id, businessId), 'settings.manage', (client) => list(client, query));
  }

  @Post()
  @describeBody(intake)
  open(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string, @Body() body: unknown) {
    const input = parse(intake, body);
    return this.workspace.inBusiness(user, parse(id, businessId), 'settings.manage', async (client) => {
      const { rows: [result] } = await client.query<{ id: string | null }>('SELECT open_support_case($1, $2, $3) AS id',
        [input.id, input.subject, input.message]);
      if (!result?.id) conflict('IDEMPOTENCY_CONFLICT', 'This request ID was already used.');
      return { data: { id: result.id } };
    });
  }

  @Get(':id')
  read(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string, @Param('id') target: string, @Query() query: unknown) {
    return this.workspace.inBusiness(user, parse(id, businessId), 'settings.manage', (client) => detail(client, target, query));
  }

  @Post(':id/events')
  @HttpCode(200)
  @describeBody(update)
  post(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string, @Param('id') target: string, @Body() body: unknown) {
    return this.workspace.inBusiness(user, parse(id, businessId), 'settings.manage', (client) => save(client, target, body));
  }
}

@ApiTags('Support')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('platform/support/cases')
export class PlatformSupportController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get()
  list(@CurrentIdentity() user: Identity, @Query() query: unknown) {
    return this.database.asUser(user.id, (client) => list(client, query));
  }

  @Get(':id')
  read(@CurrentIdentity() user: Identity, @Param('id') target: string, @Query() query: unknown) {
    return this.database.asUser(user.id, (client) => detail(client, target, query));
  }

  @Post(':id/events')
  @HttpCode(200)
  @describeBody(update)
  post(@CurrentIdentity() user: Identity, @Param('id') target: string, @Body() body: unknown) {
    return this.database.asUser(user.id, (client) => save(client, target, body));
  }
}
