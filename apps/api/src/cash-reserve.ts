import { Body, Controller, Get, Inject, Injectable, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { amount, id, limit, page } from './contracts.js';
import { describeBody } from './controllers.js';
import { ApiError, conflict, missing, parse } from './errors.js';
import { amountFromMinor, assertLocation, decimalToInteger, WorkspaceService } from './workspace.js';

const pagination = z.strictObject({ page, limit });
const countBody = z.strictObject({ clientId: id, expectedRevision: z.string().regex(/^(0|[1-9]\d{0,18})$/),
  counted: amount, reason: z.string().trim().min(1).max(250).optional() });
type Pagination = z.output<typeof pagination>;
type Balance = { opening: string | null; received: string | null; issued: string | null; expected: string | null };
type Count = Balance & { id: string; previousCountId: string | null; counted: string; variance: string | null;
  reason: string | null; createdAt: string; createdBy: string };
type Snapshot = Balance & { revision: string; openingCountId: string | null; openedAt: string | null; total: number };
type Movement = { id: string; direction: 'in' | 'out'; amount: string; drawer: string; reason: string;
  createdAt: string; reversesId: string | null };

const countProjection = `c.id, c.previous_count_id AS "previousCountId", c.created_at AS "createdAt", c.created_by AS "createdBy",
  c.opening_minor::text AS opening, c.received_minor::text AS received, c.issued_minor::text AS issued,
  c.expected_minor::text AS expected, c.counted_minor::text AS counted, (c.counted_minor - c.expected_minor)::text AS variance, c.reason`;
const decimal = (minor: string | null) => minor === null ? null : amountFromMinor(minor);

function asBalance({ opening, received, issued, expected }: Balance) {
  return { opening: decimal(opening), received: decimal(received), issued: decimal(issued), expected: decimal(expected) };
}

function asCount(count: Count) {
  return { ...count, ...asBalance(count), counted: amountFromMinor(count.counted), variance: decimal(count.variance) };
}

@Injectable()
export class CashReserveService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  list(user: Identity, business: string, branch: string, filters: Pagination) {
    return this.workspace.inBusiness(user, business, 'accounting.read', async (client) => {
      const scope = [business, branch];
      const { rows: [snapshot] } = await client.query<Snapshot>(`
        SELECT COALESCE(r.revision, 0)::text AS revision, c.id AS "openingCountId", c.created_at AS "openedAt",
          COALESCE(c.count_number, 0) AS total, c.counted_minor::text AS opening,
          CASE WHEN c.id IS NOT NULL THEN m.received_minor::text END AS received,
          CASE WHEN c.id IS NOT NULL THEN m.issued_minor::text END AS issued,
          (c.counted_minor + m.received_minor - m.issued_minor)::text AS expected
        FROM branches b LEFT JOIN cash_reserves r ON (r.business_id, r.branch_id) = (b.business_id, b.id)
        LEFT JOIN cash_reserve_counts c ON (c.business_id, c.branch_id, c.id) = (r.business_id, r.branch_id, r.last_count_id)
        CROSS JOIN LATERAL cash_reserve_totals(b.business_id, c.id) m
        WHERE (b.business_id, b.id) = ($1, $2)`, scope);
      if (!snapshot) missing('Branch not found.');
      const { total, revision, openingCountId, openedAt } = snapshot;
      const { rows } = await client.query<Count>(`SELECT ${countProjection} FROM cash_reserve_counts c
        WHERE (c.business_id, c.branch_id) = ($1, $2) AND c.count_number <= $3
        ORDER BY c.count_number DESC LIMIT $4 OFFSET $5`, [...scope, total, filters.limit, (filters.page - 1) * filters.limit]);
      return { current: { revision, openingCountId, openedAt, ...asBalance(snapshot) }, items: rows.map(asCount), total, ...filters };
    });
  }

  movements(user: Identity, business: string, branch: string, opening: string, filters: Pagination) {
    return this.workspace.inBusiness(user, business, 'accounting.read', async (client) => {
      const { rowCount } = await client.query('SELECT 1 FROM cash_reserve_counts WHERE (business_id, branch_id, id) = ($1, $2, $3)',
        [business, branch, opening]);
      if (!rowCount) missing('Reserve count not found.');
      const scope = [business, opening];
      const { rows: [count] } = await client.query<{ total: number }>(`SELECT count(*)::int AS total FROM cash_register_transfers
        WHERE (business_id, reserve_opening_count_id) = ($1, $2)`, scope);
      const { rows } = await client.query<Movement>(`SELECT t.id, t.direction, t.amount_minor::text AS amount, s.label AS drawer,
        t.reason, t.created_at AS "createdAt", t.reverses_id AS "reversesId" FROM cash_register_transfers t
        JOIN cash_register_shifts s ON (s.business_id, s.id) = (t.business_id, t.shift_id)
        WHERE (t.business_id, t.reserve_opening_count_id) = ($1, $2)
        ORDER BY t.created_at DESC, t.id DESC LIMIT $3 OFFSET $4`, [...scope, filters.limit, (filters.page - 1) * filters.limit]);
      return { items: rows.map((row) => ({ ...row, amount: amountFromMinor(row.amount) })), total: count?.total ?? 0, ...filters };
    });
  }

  count(user: Identity, business: string, branch: string, body: z.output<typeof countBody>) {
    return this.workspace.inBusiness(user, business, 'accounting.write', async (client, membership) => {
      if (!membership.permissions.includes('accounting.read')) {
        throw new ApiError(403, 'PERMISSION_REQUIRED', 'Your role must also have permission to read accounting.');
      }
      await assertLocation(client, business, 'branches', branch);
      try {
        const { rows: [count] } = await client.query<Count>(`SELECT ${countProjection} FROM record_cash_reserve_count($1,$2,$3,$4,$5,$6) c`,
          [business, branch, body.expectedRevision, decimalToInteger(body.counted, 2).toString(), body.reason ?? null, body.clientId]);
        if (!count) throw new Error('Cash reserve did not return a count.');
        return asCount(count);
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (code === 'P0461') conflict('RESERVE_CHANGED', 'Cash reserve activity changed. Refresh the balance and count the cash again.');
        if (code === 'P0462') throw new ApiError(400, 'VARIANCE_REASON_REQUIRED', 'Enter a reason for the reserve count difference.');
        if (code === 'P0463') conflict('COMMAND_ID_REUSED', 'This reserve count command already has different details.');
        throw error;
      }
    });
  }
}

@ApiTags('Cash reserve')
@ApiBearerAuth()
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@ApiParam({ name: 'branchId', type: String, format: 'uuid' })
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/cash-reserves/:branchId')
export class CashReserveController {
  constructor(@Inject(CashReserveService) private readonly reserves: CashReserveService) {}

  @Get()
  async list(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('branchId') branch: string, @Query() query: unknown) {
    return { data: await this.reserves.list(user, parse(id, business), parse(id, branch), parse(pagination, query)) };
  }

  @Get('counts/:openingCountId/movements')
  async movements(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('branchId') branch: string,
    @Param('openingCountId') opening: string, @Query() query: unknown) {
    return { data: await this.reserves.movements(user, parse(id, business), parse(id, branch), parse(id, opening), parse(pagination, query)) };
  }

  @Post('counts')
  @describeBody(countBody)
  async count(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('branchId') branch: string, @Body() body: unknown) {
    return { data: await this.reserves.count(user, parse(id, business), parse(id, branch), parse(countBody, body)) };
  }
}
