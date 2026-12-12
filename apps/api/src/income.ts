import { Body, Controller, Get, Inject, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { amount, id, limit, page } from './contracts.js';
import { describeBody } from './controllers.js';
import { ApiError, conflict, missing, parse } from './errors.js';
import { amountFromMinor, decimalToInteger, WorkspaceService } from './workspace.js';

const day = z.iso.date().refine((value) => value >= '0001-01-01');
export const incomeQuery = z.strictObject({ from: day, through: day, branchId: id.optional(), page, limit })
  .refine(({ from, through }) => through >= from && Date.parse(through) - Date.parse(from) < 366 * 86_400_000,
    'Choose up to 366 business dates.');
export const incomeCreate = z.strictObject({
  clientId: id,
  branchId: id,
  incomeDate: day,
  account: z.string().trim().min(1).max(32),
  receivedInto: z.enum(['cash', 'bank']),
  amount: amount.refine((value) => /[1-9]/.test(value), 'Income amount must be greater than zero.'),
  payer: z.string().trim().min(1).max(120),
  note: z.string().trim().min(1).max(250).optional(),
});
export const incomeReversal = z.strictObject({
  clientId: id,
  incomeDate: day,
  reason: z.string().trim().min(1).max(250),
});

type IncomeRow = {
  id: string; branchId: string; branchName: string; incomeDate: string; accountCode: string; accountName: string;
  receivedInto: 'cash' | 'bank'; amountMinor: string; payer: string; note: string | null; journalId: string;
  reversesId: string | null; reversedById: string | null; reversalReason: string | null; recordedAt: string;
};

@ApiTags('Income')
@ApiBearerAuth()
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/accounting/income')
export class IncomeController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get()
  @ApiOperation({ summary: 'List recorded income and reversals in the business period' })
  list(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    const scope = parse(id, business);
    const filters = parse(incomeQuery, query);
    return this.workspace.inBusiness(user, scope, 'accounting.read', async (client) => {
      const { rows: [data] } = await client.query<{ total: number; netMinor: string; items: IncomeRow[] }>(`
        WITH selected AS (
          SELECT i.id, i.branch_id AS "branchId", b.name AS "branchName",
            to_char(i.income_date, 'YYYY-MM-DD') AS "incomeDate",
            a.code AS "accountCode", a.name AS "accountName", i.received_into AS "receivedInto",
            i.amount_minor::text AS "amountMinor", i.payer, i.note, i.journal_entry_id AS "journalId",
            i.reverses_income_id AS "reversesId", reversal.id AS "reversedById",
            i.reversal_reason AS "reversalReason", i.created_at AS "recordedAt",
            i.income_date, i.created_at
          FROM income_entries i
          JOIN branches b ON (b.business_id, b.id) = (i.business_id, i.branch_id)
          JOIN chart_of_accounts a ON (a.business_id, a.id) = (i.business_id, i.account_id)
          LEFT JOIN income_entries reversal ON (reversal.business_id, reversal.reverses_income_id) = (i.business_id, i.id)
          WHERE i.business_id = $1 AND i.income_date BETWEEN $2 AND $3
            AND ($4::uuid IS NULL OR i.branch_id = $4)
        )
        SELECT (SELECT count(*)::integer FROM selected) AS total,
          (SELECT coalesce(sum(CASE WHEN "reversesId" IS NULL THEN "amountMinor"::bigint
            ELSE -"amountMinor"::bigint END), 0)::text FROM selected) AS "netMinor",
          (SELECT coalesce(jsonb_agg(item ORDER BY item."incomeDate" DESC, item."recordedAt" DESC, item.id DESC), '[]'::jsonb)
            FROM (SELECT id, "branchId", "branchName", "incomeDate", "accountCode", "accountName", "receivedInto",
                    "amountMinor", payer, note, "journalId", "reversesId", "reversedById", "reversalReason", "recordedAt"
                  FROM selected ORDER BY income_date DESC, created_at DESC, id DESC LIMIT $5 OFFSET $6) item) AS items`,
      [scope, filters.from, filters.through, filters.branchId ?? null, filters.limit, (filters.page - 1) * filters.limit]);
      if (!data) throw new Error('Income list did not return a result.');
      return { data: { ...filters, total: data.total, netTotal: amountFromMinor(data.netMinor),
        items: data.items.map(({ amountMinor, ...item }) => ({ ...item, amount: amountFromMinor(amountMinor) })) } };
    });
  }

  @Post()
  @describeBody(incomeCreate)
  create(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() body: unknown) {
    const input = parse(incomeCreate, body);
    return this.record(user, parse(id, business),
      [input.clientId, input.branchId, input.incomeDate, input.account, input.receivedInto,
        decimalToInteger(input.amount, 2).toString(), input.payer, input.note ?? null, null, null]);
  }

  @Post(':incomeId/reverse')
  @ApiParam({ name: 'incomeId', type: String, format: 'uuid' })
  @describeBody(incomeReversal)
  reverse(@CurrentIdentity() user: Identity, @Param('businessId') business: string,
    @Param('incomeId') income: string, @Body() body: unknown) {
    const input = parse(incomeReversal, body);
    return this.record(user, parse(id, business),
      [input.clientId, null, input.incomeDate, null, null, null, null, null, parse(id, income), input.reason]);
  }

  private record(user: Identity, scope: string, values: Array<string | null>) {
    return this.workspace.inBusiness(user, scope, 'accounting.write', async (client, membership) => {
      if (!membership.permissions.includes('accounting.read')) {
        throw new ApiError(403, 'PERMISSION_REQUIRED', 'Your role must also have permission to read accounting.');
      }
      try {
        const { rows: [saved] } = await client.query<{ id: string }>(
          'SELECT pos.record_income($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS id', [scope, ...values]);
        if (!saved) throw new Error('Income recording did not return an ID.');
        return { data: saved };
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (code === 'P0531') throw new ApiError(400, 'INVALID_INCOME', 'Enter complete income details with a positive amount.');
        if (code === 'P0532') conflict('COMMAND_ID_REUSED', 'This income command already has different details.');
        if (code === 'P0533') throw new ApiError(400, 'INVALID_INCOME_DATE', 'Choose a business date through today. A reversal must also be on or after its original income date.');
        if (code === 'P0534') missing('Income or branch not found.');
        if (code === 'P0535') conflict('INCOME_NOT_REVERSIBLE', 'This income cannot be reversed.');
        if (code === 'P0536') throw new ApiError(400, 'INCOME_ACCOUNT_UNAVAILABLE', 'Choose an other-income category account.');
        if (code === 'P0401') conflict('PERIOD_CLOSED', 'The accounting period for this date is closed.');
        throw error;
      }
    });
  }
}
