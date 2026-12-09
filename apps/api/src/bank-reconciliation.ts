import { Body, Controller, Get, Inject, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id, limit, page } from './contracts.js';
import { describeBody } from './controllers.js';
import { ApiError, conflict, missing, parse } from './errors.js';
import { amountFromMinor, decimalToInteger, WorkspaceService } from './workspace.js';

const day = z.iso.date().refine((value) => value >= '0001-01-01');
const balance = z.string().regex(/^-?\d{1,12}(\.\d{1,2})?$/, 'Enter a balance with up to two decimal places.');
const paging = { page, limit };
const listing = z.strictObject(paging);
const movementFilters = z.strictObject({ ...paging, from: day, through: day })
  .refine(({ from, through }) => through >= from, 'Choose an end date on or after the start date.');
const closeCommand = z.strictObject({
  clientId: id,
  revision: z.string().regex(/^\d{1,19}$/).refine((value) => BigInt(value) <= 9223372036854775807n, 'Invalid revision.'),
  first: z.strictObject({ from: day, opening: balance }).optional(),
  through: day,
  ending: balance,
  journalIds: z.array(id.transform((value) => value.toLowerCase())).max(2000)
    .refine((values) => new Set(values).size === values.length, 'Select each bank movement once.'),
}).refine(({ first, through }) => !first || first.from <= through, 'Choose an end date on or after the start date.');
const reopenCommand = z.strictObject({ clientId: id, reason: z.string().trim().min(1).max(250) });

type Movement = { id: string; description: string; day: string; movement_minor: string };
type Statement = {
  id: string; from: string; through: string; openingMinor: string; endingMinor: string; recordedAt: string;
  reopenedAt: string | null; reopenReason: string | null; matchedCount: number;
};
type Current = { id: string; nextFrom: string; coverageStart: string; endingMinor: string };

const offset = ({ page, limit }: z.output<typeof listing>) => (page - 1) * limit;
const movementRow = ({ id, description, day, movement_minor }: Movement) => ({
  id, description, day, amount: amountFromMinor(movement_minor),
});
// Strip the sign first so negative values with a zero whole part retain their sign when scaled.
const minorBalance = (value: string) => (value.startsWith('-')
  ? -decimalToInteger(value.slice(1), 2) : decimalToInteger(value, 2)).toString();

@ApiTags('Bank reconciliation')
@ApiBearerAuth()
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/accounting/bank-reconciliation')
export class BankReconciliationController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get()
  summary(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    const scope = parse(id, business);
    const filters = parse(listing, query);
    return this.workspace.inBusiness(user, scope, 'accounting.read', async (client) => {
      const { rows: [data] } = await client.query<{ revision: string; current: Current | null; total: number; items: Statement[] }>(`
        WITH history AS (
          SELECT r.* FROM bank_reconciliations r WHERE r.business_id = $1
        ), selected AS (
          SELECT r.id, to_char(r.from_date, 'YYYY-MM-DD') AS "from", to_char(r.through_date, 'YYYY-MM-DD') AS through,
            r.opening_minor::text AS "openingMinor", r.ending_minor::text AS "endingMinor", r.created_at AS "recordedAt",
            reopen.created_at AS "reopenedAt", reopen.reason AS "reopenReason",
            (SELECT count(*) FROM bank_reconciliation_matches m
              WHERE (m.business_id, m.reconciliation_id) = (r.business_id, r.id)) AS "matchedCount"
          FROM (SELECT * FROM history ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3) r
          LEFT JOIN bank_reconciliation_reopens reopen
            ON (reopen.business_id, reopen.reconciliation_id) = (r.business_id, r.id)
        )
        SELECT coalesce(s.revision, 0)::text AS revision,
          CASE WHEN r.id IS NOT NULL THEN jsonb_build_object('id', r.id,
            'nextFrom', to_char(r.through_date + 1, 'YYYY-MM-DD'), 'coverageStart', to_char(r.coverage_start, 'YYYY-MM-DD'),
            'endingMinor', r.ending_minor::text) END AS current,
          (SELECT count(*)::integer FROM history) AS total,
          (SELECT coalesce(jsonb_agg(selected ORDER BY "recordedAt" DESC, id DESC), '[]'::jsonb) FROM selected) AS items
        FROM (SELECT $1::uuid AS id) scope
        LEFT JOIN bank_reconciliation_state s ON s.business_id = scope.id
        LEFT JOIN bank_reconciliations r ON (r.business_id, r.id) = (s.business_id, s.current_id)`,
      [scope, filters.limit, offset(filters)]);
      if (!data) throw new Error('Bank reconciliation summary did not return a result.');
      const { current, items, ...meta } = data;
      return { data: { ...filters, ...meta,
        current: current && { id: current.id, nextFrom: current.nextFrom, coverageStart: current.coverageStart,
          ending: amountFromMinor(current.endingMinor) },
        items: items.map(({ openingMinor, endingMinor, ...item }) => ({
          ...item, opening: amountFromMinor(openingMinor), ending: amountFromMinor(endingMinor),
        })),
      } };
    });
  }

  @Get('movements')
  movements(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    const scope = parse(id, business);
    const filters = parse(movementFilters, query);
    return this.workspace.inBusiness(user, scope, 'accounting.read', async (client) => {
      const { rows } = await client.query<(Movement | { id: null }) & { total: number }>(
        'SELECT * FROM pos.list_bank_movements($1,$2,$3,$4,$5)',
        [scope, filters.from, filters.through, filters.limit, offset(filters)]);
      return { data: { ...filters, total: rows[0]?.total ?? 0,
        items: rows.flatMap((row) => row.id ? [movementRow(row)] : []),
      } };
    });
  }

  @Get(':statementId/matches')
  matches(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('statementId') statement: string,
    @Query() query: unknown) {
    const scope = parse(id, business);
    const target = parse(id, statement);
    const filters = parse(listing, query);
    return this.workspace.inBusiness(user, scope, 'accounting.read', async (client) => {
      const { rows: [record] } = await client.query<{ total: number; items: Movement[] }>(`
        WITH matches AS (
          SELECT j.id, j.description, to_char(j.created_at AT TIME ZONE b.time_zone, 'YYYY-MM-DD') AS day,
            m.movement_minor::text AS movement_minor
          FROM bank_reconciliation_matches m
          JOIN journal_entries j ON (j.business_id, j.id) = (m.business_id, m.journal_id)
          JOIN businesses b ON b.id = m.business_id
          WHERE (m.business_id, m.reconciliation_id) = ($1, $2)
        )
        SELECT (SELECT count(*)::integer FROM matches) AS total,
          (SELECT coalesce(jsonb_agg(selected ORDER BY day, id), '[]'::jsonb)
            FROM (SELECT * FROM matches ORDER BY day, id LIMIT $3 OFFSET $4) selected) AS items
        FROM bank_reconciliations WHERE (business_id, id) = ($1, $2)`, [scope, target, filters.limit, offset(filters)]);
      if (!record) missing('Bank reconciliation statement not found.');
      return { data: { ...filters, total: record.total, items: record.items.map(movementRow) } };
    });
  }

  @Post()
  @describeBody(closeCommand)
  close(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() body: unknown) {
    const { clientId, revision, first, through, ending, journalIds } = parse(closeCommand, body);
    return this.record(user, parse(id, business), 'SELECT pos.close_bank_reconciliation($1,$2,$3,$4,$5,$6,$7,$8) AS id',
      [clientId, revision, first?.from ?? null, first ? minorBalance(first.opening) : null, through, minorBalance(ending), journalIds]);
  }

  @Post(':statementId/reopen')
  @ApiParam({ name: 'statementId', type: String, format: 'uuid' })
  @describeBody(reopenCommand)
  reopen(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('statementId') statement: string,
    @Body() body: unknown) {
    const { clientId, reason } = parse(reopenCommand, body);
    return this.record(user, parse(id, business), 'SELECT pos.reopen_bank_reconciliation($1,$2,$3,$4) AS id',
      [parse(id, statement), clientId, reason]);
  }

  private record(user: Identity, scope: string, sql: string, values: Array<string | string[] | null>) {
    return this.workspace.inBusiness(user, scope, 'accounting.write', async (client, membership) => {
      if (!membership.permissions.includes('accounting.read')) {
        throw new ApiError(403, 'PERMISSION_REQUIRED', 'Your role must also have permission to read accounting.');
      }
      try {
        const { rows: [saved] } = await client.query<{ id: string }>(sql, [scope, ...values]);
        if (!saved) throw new Error('Bank reconciliation command did not return an ID.');
        return { data: saved };
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (code === 'P0481') conflict('STATEMENT_CHANGED', 'The latest statement changed. Refresh the reconciliation and review it again.');
        if (code === 'P0482') conflict('COMMAND_ID_REUSED', 'This command already has different statement details.');
        if (code === 'P0483') throw new ApiError(400, 'INVALID_STATEMENT_DATES', 'Use consecutive statement dates through today.');
        if (code === 'P0484') conflict('BANK_MOVEMENT_UNAVAILABLE', 'A selected posting is unavailable. Refresh the movements and review your selection.');
        if (code === 'P0485') throw new ApiError(400, 'STATEMENT_UNBALANCED', 'Opening balance plus selected movements must equal the ending balance.');
        if (code === 'P0486') missing('Bank reconciliation statement not found.');
        throw error;
      }
    });
  }
}
