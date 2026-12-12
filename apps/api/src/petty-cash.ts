import { Body, Controller, Get, Inject, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { amount, id, limit, page } from './contracts.js';
import { describeBody } from './controllers.js';
import { ApiError, conflict, missing, parse } from './errors.js';
import { amountFromMinor, decimalToInteger, WorkspaceService } from './workspace.js';

const day = z.iso.date().refine((value) => value >= '0001-01-01');
export const pettyCashQuery = z.strictObject({ from: day, through: day, branchId: id.optional(), page, limit })
  .refine(({ from, through }) => through >= from && Date.parse(through) - Date.parse(from) < 366 * 86_400_000,
    'Choose up to 366 business dates.');
const positiveAmount = amount.refine((value) => /[1-9]/.test(value), 'Petty cash amount must be greater than zero.');
export const pettyCashCreate = z.discriminatedUnion('kind', [
  z.strictObject({
    clientId: id,
    branchId: id,
    transactionDate: day,
    kind: z.literal('top_up'),
    tender: z.enum(['cash', 'bank']),
    amount: positiveAmount,
    note: z.string().trim().min(1).max(250).optional(),
  }),
  z.strictObject({
    clientId: id,
    branchId: id,
    transactionDate: day,
    kind: z.literal('spend'),
    account: z.string().trim().min(1).max(32),
    amount: positiveAmount,
    payee: z.string().trim().min(1).max(120),
    note: z.string().trim().min(1).max(250).optional(),
  }),
  z.strictObject({
    clientId: id,
    branchId: id,
    transactionDate: day,
    kind: z.literal('return'),
    tender: z.enum(['cash', 'bank']),
    amount: positiveAmount,
    note: z.string().trim().min(1).max(250).optional(),
  }),
]);
export const pettyCashReversal = z.strictObject({
  clientId: id,
  transactionDate: day,
  reason: z.string().trim().min(1).max(250),
});

type PettyCashRow = {
  id: string; branchId: string; branchName: string; transactionDate: string;
  kind: 'top_up' | 'spend' | 'return'; accountCode: string; accountName: string;
  amountMinor: string; payee: string | null; note: string | null; journalId: string;
  reversesId: string | null; reversedById: string | null; reversalReason: string | null; recordedAt: string;
};
type PettyCashBalance = { branchId: string; branchName: string; balanceMinor: string };

@ApiTags('Petty Cash')
@ApiBearerAuth()
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/accounting/petty-cash')
export class PettyCashController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get()
  @ApiOperation({ summary: 'List petty cash transactions and branch float balances' })
  list(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    const scope = parse(id, business);
    const filters = parse(pettyCashQuery, query);
    return this.workspace.inBusiness(user, scope, 'accounting.read', async (client) => {
      const { rows: [data] } = await client.query<{
        total: number; items: PettyCashRow[]; balances: PettyCashBalance[];
      }>(`
        WITH selected AS (
          SELECT t.id, t.branch_id AS "branchId", b.name AS "branchName",
            to_char(t.transaction_date, 'YYYY-MM-DD') AS "transactionDate", t.kind,
            a.code AS "accountCode", a.name AS "accountName",
            t.amount_minor::text AS "amountMinor", t.payee, t.note, t.journal_entry_id AS "journalId",
            t.reverses_transaction_id AS "reversesId", reversal.id AS "reversedById",
            t.reversal_reason AS "reversalReason", t.created_at AS "recordedAt",
            t.transaction_date, t.created_at
          FROM petty_cash_transactions t
          JOIN branches b ON (b.business_id, b.id) = (t.business_id, t.branch_id)
          JOIN chart_of_accounts a ON (a.business_id, a.id) = (t.business_id, t.account_id)
          LEFT JOIN petty_cash_transactions reversal
            ON (reversal.business_id, reversal.reverses_transaction_id) = (t.business_id, t.id)
          WHERE t.business_id = $1 AND t.transaction_date BETWEEN $2 AND $3
            AND ($4::uuid IS NULL OR t.branch_id = $4)
        )
        SELECT (SELECT count(*)::integer FROM selected) AS total,
          (SELECT coalesce(jsonb_agg(item ORDER BY item."transactionDate" DESC, item."recordedAt" DESC, item.id DESC), '[]'::jsonb)
            FROM (SELECT id, "branchId", "branchName", "transactionDate", kind, "accountCode", "accountName",
                    "amountMinor", payee, note, "journalId", "reversesId", "reversedById", "reversalReason", "recordedAt"
                  FROM selected ORDER BY transaction_date DESC, created_at DESC, id DESC LIMIT $5 OFFSET $6) item) AS items,
          (SELECT coalesce(jsonb_agg(balance ORDER BY balance."branchName"), '[]'::jsonb)
            FROM (SELECT b.id AS "branchId", b.name AS "branchName",
                    pos.petty_cash_balance($1, b.id)::text AS "balanceMinor"
                  FROM branches b WHERE b.business_id = $1) balance) AS balances`,
      [scope, filters.from, filters.through, filters.branchId ?? null, filters.limit, (filters.page - 1) * filters.limit]);
      if (!data) throw new Error('Petty cash list did not return a result.');
      return { data: { ...filters, total: data.total,
        balances: data.balances.map(({ balanceMinor, ...balance }) => ({
          ...balance, balance: amountFromMinor(balanceMinor),
        })),
        items: data.items.map(({ amountMinor, ...item }) => ({ ...item, amount: amountFromMinor(amountMinor) })) } };
    });
  }

  @Post()
  @describeBody(pettyCashCreate)
  create(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() body: unknown) {
    const input = parse(pettyCashCreate, body);
    return this.record(user, parse(id, business),
      [input.clientId, input.branchId, input.transactionDate, input.kind,
        input.kind === 'spend' ? input.account : null,
        input.kind === 'spend' ? null : input.tender,
        decimalToInteger(input.amount, 2).toString(),
        input.kind === 'spend' ? input.payee : null, input.note ?? null, null, null]);
  }

  @Post(':transactionId/reverse')
  @ApiParam({ name: 'transactionId', type: String, format: 'uuid' })
  @describeBody(pettyCashReversal)
  reverse(@CurrentIdentity() user: Identity, @Param('businessId') business: string,
    @Param('transactionId') transaction: string, @Body() body: unknown) {
    const input = parse(pettyCashReversal, body);
    return this.record(user, parse(id, business),
      [input.clientId, null, input.transactionDate, null, null, null, null, null, null,
        parse(id, transaction), input.reason]);
  }

  private record(user: Identity, scope: string, values: Array<string | null>) {
    return this.workspace.inBusiness(user, scope, 'accounting.write', async (client, membership) => {
      if (!membership.permissions.includes('accounting.read')) {
        throw new ApiError(403, 'PERMISSION_REQUIRED', 'Your role must also have permission to read accounting.');
      }
      try {
        const { rows: [saved] } = await client.query<{ id: string }>(
          'SELECT pos.record_petty_cash($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS id', [scope, ...values]);
        if (!saved) throw new Error('Petty cash recording did not return an ID.');
        return { data: saved };
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (code === 'P0571') throw new ApiError(400, 'INVALID_PETTY_CASH', 'Enter complete petty cash details with a positive amount.');
        if (code === 'P0572') conflict('COMMAND_ID_REUSED', 'This petty cash command already has different details.');
        if (code === 'P0573') throw new ApiError(400, 'INVALID_PETTY_CASH_DATE', 'Choose a business date through today. A reversal must also be on or after its original transaction date.');
        if (code === 'P0574') missing('Petty cash transaction or branch not found.');
        if (code === 'P0575') conflict('PETTY_CASH_NOT_REVERSIBLE', 'This petty cash transaction cannot be reversed.');
        if (code === 'P0576') throw new ApiError(400, 'PETTY_CASH_ACCOUNT_UNAVAILABLE', 'Choose an expense category account for petty cash spending.');
        if (code === 'P0577') conflict('PETTY_CASH_FLOAT_INSUFFICIENT', 'The branch petty cash float does not cover this amount. Top it up first.');
        if (code === 'P0401') conflict('PERIOD_CLOSED', 'The accounting period for this date is closed.');
        throw error;
      }
    });
  }
}
