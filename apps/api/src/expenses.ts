import { Body, Controller, Get, Inject, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { amount, id, limit, page } from './contracts.js';
import { describeBody } from './controllers.js';
import { ApiError, conflict, missing, parse } from './errors.js';
import { amountFromMinor, decimalToInteger, WorkspaceService } from './workspace.js';

const day = z.iso.date().refine((value) => value >= '0001-01-01');
export const expenseQuery = z.strictObject({ from: day, through: day, branchId: id.optional(), page, limit })
  .refine(({ from, through }) => through >= from && Date.parse(through) - Date.parse(from) < 366 * 86_400_000,
    'Choose up to 366 business dates.');
export const expenseCreate = z.strictObject({
  clientId: id,
  branchId: id,
  expenseDate: day,
  account: z.string().trim().min(1).max(32),
  paidFrom: z.enum(['cash', 'bank']),
  amount: amount.refine((value) => /[1-9]/.test(value), 'Expense amount must be greater than zero.'),
  payee: z.string().trim().min(1).max(120),
  note: z.string().trim().min(1).max(250).optional(),
});
export const expenseReversal = z.strictObject({
  clientId: id,
  expenseDate: day,
  reason: z.string().trim().min(1).max(250),
});

type ExpenseRow = {
  id: string; branchId: string; branchName: string; expenseDate: string; accountCode: string; accountName: string;
  paidFrom: 'cash' | 'bank'; amountMinor: string; payee: string; note: string | null; journalId: string;
  reversesId: string | null; reversedById: string | null; reversalReason: string | null; recordedAt: string;
};

@ApiTags('Expenses')
@ApiBearerAuth()
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/accounting/expenses')
export class ExpensesController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get()
  @ApiOperation({ summary: 'List recorded expenses and reversals in the business period' })
  list(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    const scope = parse(id, business);
    const filters = parse(expenseQuery, query);
    return this.workspace.inBusiness(user, scope, 'accounting.read', async (client) => {
      const { rows: [data] } = await client.query<{ total: number; netMinor: string; items: ExpenseRow[] }>(`
        WITH selected AS (
          SELECT e.id, e.branch_id AS "branchId", b.name AS "branchName",
            to_char(e.expense_date, 'YYYY-MM-DD') AS "expenseDate",
            a.code AS "accountCode", a.name AS "accountName", e.paid_from AS "paidFrom",
            e.amount_minor::text AS "amountMinor", e.payee, e.note, e.journal_entry_id AS "journalId",
            e.reverses_expense_id AS "reversesId", reversal.id AS "reversedById",
            e.reversal_reason AS "reversalReason", e.created_at AS "recordedAt",
            e.expense_date, e.created_at
          FROM expenses e
          JOIN branches b ON (b.business_id, b.id) = (e.business_id, e.branch_id)
          JOIN chart_of_accounts a ON (a.business_id, a.id) = (e.business_id, e.account_id)
          LEFT JOIN expenses reversal ON (reversal.business_id, reversal.reverses_expense_id) = (e.business_id, e.id)
          WHERE e.business_id = $1 AND e.expense_date BETWEEN $2 AND $3
            AND ($4::uuid IS NULL OR e.branch_id = $4)
        )
        SELECT (SELECT count(*)::integer FROM selected) AS total,
          (SELECT coalesce(sum(CASE WHEN "reversesId" IS NULL THEN "amountMinor"::bigint
            ELSE -"amountMinor"::bigint END), 0)::text FROM selected) AS "netMinor",
          (SELECT coalesce(jsonb_agg(item ORDER BY item."expenseDate" DESC, item."recordedAt" DESC, item.id DESC), '[]'::jsonb)
            FROM (SELECT id, "branchId", "branchName", "expenseDate", "accountCode", "accountName", "paidFrom",
                    "amountMinor", payee, note, "journalId", "reversesId", "reversedById", "reversalReason", "recordedAt"
                  FROM selected ORDER BY expense_date DESC, created_at DESC, id DESC LIMIT $5 OFFSET $6) item) AS items`,
      [scope, filters.from, filters.through, filters.branchId ?? null, filters.limit, (filters.page - 1) * filters.limit]);
      if (!data) throw new Error('Expense list did not return a result.');
      return { data: { ...filters, total: data.total, netTotal: amountFromMinor(data.netMinor),
        items: data.items.map(({ amountMinor, ...item }) => ({ ...item, amount: amountFromMinor(amountMinor) })) } };
    });
  }

  @Post()
  @describeBody(expenseCreate)
  create(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() body: unknown) {
    const input = parse(expenseCreate, body);
    return this.record(user, parse(id, business),
      [input.clientId, input.branchId, input.expenseDate, input.account, input.paidFrom,
        decimalToInteger(input.amount, 2).toString(), input.payee, input.note ?? null, null, null]);
  }

  @Post(':expenseId/reverse')
  @ApiParam({ name: 'expenseId', type: String, format: 'uuid' })
  @describeBody(expenseReversal)
  reverse(@CurrentIdentity() user: Identity, @Param('businessId') business: string,
    @Param('expenseId') expense: string, @Body() body: unknown) {
    const input = parse(expenseReversal, body);
    return this.record(user, parse(id, business),
      [input.clientId, null, input.expenseDate, null, null, null, null, null, parse(id, expense), input.reason]);
  }

  private record(user: Identity, scope: string, values: Array<string | null>) {
    return this.workspace.inBusiness(user, scope, 'accounting.write', async (client, membership) => {
      if (!membership.permissions.includes('accounting.read')) {
        throw new ApiError(403, 'PERMISSION_REQUIRED', 'Your role must also have permission to read accounting.');
      }
      try {
        const { rows: [saved] } = await client.query<{ id: string }>(
          'SELECT pos.record_expense($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS id', [scope, ...values]);
        if (!saved) throw new Error('Expense recording did not return an ID.');
        return { data: saved };
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (code === 'P0491') throw new ApiError(400, 'INVALID_EXPENSE', 'Enter complete expense details with a positive amount.');
        if (code === 'P0492') conflict('COMMAND_ID_REUSED', 'This expense command already has different details.');
        if (code === 'P0493') throw new ApiError(400, 'INVALID_EXPENSE_DATE', 'Choose a business date through today. A reversal must also be on or after its original expense date.');
        if (code === 'P0494') missing('Expense or branch not found.');
        if (code === 'P0495') conflict('EXPENSE_NOT_REVERSIBLE', 'This expense cannot be reversed.');
        if (code === 'P0496') throw new ApiError(400, 'EXPENSE_ACCOUNT_UNAVAILABLE', 'Choose an expense category account.');
        if (code === 'P0401') conflict('PERIOD_CLOSED', 'The accounting period for this date is closed.');
        throw error;
      }
    });
  }
}
