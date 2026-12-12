import { Body, Controller, Get, Inject, Injectable, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { amount, id, limit, page } from './contracts.js';
import { describeBody } from './controllers.js';
import { ApiError, conflict, missing, parse } from './errors.js';
import { amountFromMinor, decimalToInteger, WorkspaceService } from './workspace.js';

const reportQuery = z.strictObject({ from: z.iso.date(), through: z.iso.date() })
  .refine(({ from, through }) => through >= from, 'The end date must be on or after the start date.');
const periodClose = z.strictObject({ through: z.iso.date() });
const ledgerDates = { from: z.iso.date(), through: z.iso.date(), page, limit };
const validLedgerRange = ({ from, through }: { from: string; through: string }) =>
  from >= '0001-01-01' && through >= from && Date.parse(through) - Date.parse(from) < 366 * 86_400_000;
const journalQuery = z.strictObject(ledgerDates).refine(validLedgerRange, 'Choose up to 366 business dates.');
const ledgerQuery = z.strictObject({ ...ledgerDates, account: z.string().trim().min(1).max(32) })
  .refine(validLedgerRange, 'Choose up to 366 business dates.');
const journalAccount = z.string().trim().min(1).max(32);
const manualBase = { clientId: id, postingDate: z.iso.date().refine((value) => value >= '0001-01-01') };
const manualJournal = z.strictObject({ ...manualBase, description: z.string().trim().min(1).max(250),
  lines: z.array(z.strictObject({ account: journalAccount, debit: amount, credit: amount })).min(2).max(50) });
const manualReversal = z.strictObject({ ...manualBase, reason: z.string().trim().min(1).max(250) });

type AccountType = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
type Balance = { code: string; name: string; type: AccountType; opening: string; debit: string; credit: string };
type PeriodClose = { through: string; createdAt: string };
type MinorAmounts = { debitMinor: string; creditMinor: string };
type JournalRow = MinorAmounts & { id: string; description: string; postedAt: string; source: string };
type Journal = JournalRow & { lines: Array<MinorAmounts & { id: string; code: string; name: string }> };
type ManualMetadata = { postingDate: string; recordedAt: string; reversesId: string | null; reversedById: string | null };
type Ledger = MinorAmounts & { account: Pick<Balance, 'code' | 'name' | 'type'>; total: number;
  openingMinor: string; balanceMinor: string; items: Array<JournalRow & { balanceMinor: string }> };

function decimalAmounts<T extends MinorAmounts>({ debitMinor, creditMinor, ...fields }: T) {
  return { ...fields, debit: amountFromMinor(debitMinor), credit: amountFromMinor(creditMinor) };
}

function statements(balances: Balance[]) {
  const totals = { opening: 0n, debit: 0n, credit: 0n, assets: 0n, liabilities: 0n, equity: 0n,
    retainedEarnings: 0n, revenue: 0n, expenses: 0n };
  const accounts = balances.map(({ code, name, type, opening, debit, credit }) => {
    const starting = BigInt(opening);
    const debits = BigInt(debit);
    const credits = BigInt(credit);
    const movement = debits - credits;
    const balance = starting + movement;
    totals.opening += starting;
    totals.debit += debits;
    totals.credit += credits;
    if (type === 'asset') totals.assets += balance;
    if (type === 'liability') totals.liabilities -= balance;
    if (type === 'equity') totals.equity -= balance;
    if (type === 'revenue') totals.revenue -= movement;
    if (type === 'expense') totals.expenses += movement;
    if (type === 'revenue' || type === 'expense') totals.retainedEarnings -= balance;
    return { code, name, type, opening: amountFromMinor(starting), debit: amountFromMinor(debits),
      credit: amountFromMinor(credits), balance: amountFromMinor(balance) };
  });
  return {
    accounts,
    trialBalance: { opening: amountFromMinor(totals.opening), debit: amountFromMinor(totals.debit),
      credit: amountFromMinor(totals.credit), balance: amountFromMinor(totals.opening + totals.debit - totals.credit) },
    profitAndLoss: { revenue: amountFromMinor(totals.revenue), expenses: amountFromMinor(totals.expenses),
      netIncome: amountFromMinor(totals.revenue - totals.expenses) },
    balanceSheet: { assets: amountFromMinor(totals.assets), liabilities: amountFromMinor(totals.liabilities),
      equity: amountFromMinor(totals.equity), retainedEarnings: amountFromMinor(totals.retainedEarnings),
      liabilitiesAndEquity: amountFromMinor(totals.liabilities + totals.equity + totals.retainedEarnings) },
  };
}

@Injectable()
export class AccountingService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  accounts(identity: Identity, businessId: string) {
    return this.workspace.inBusiness(identity, businessId, 'accounting.read', async (client) => {
      const { rows } = await client.query<Pick<Balance, 'code' | 'name' | 'type'> &
        { manualPostingAllowed: boolean; expenseAllowed: boolean; incomeAllowed: boolean }>(`
        SELECT code, name, type, pos.manual_journal_account_allowed(code) AS "manualPostingAllowed",
          pos.expense_account_allowed(type, code) AS "expenseAllowed",
          pos.income_account_allowed(type, code) AS "incomeAllowed"
        FROM chart_of_accounts WHERE business_id = $1 ORDER BY code`, [businessId]);
      return rows;
    });
  }

  report(identity: Identity, businessId: string, dates: z.output<typeof reportQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'accounting.read', async (client) => {
      const { rows } = await client.query<Balance>('SELECT * FROM pos.accounting_balances($1, $2, $3)',
        [businessId, dates.from, dates.through]);
      return { ...dates, ...statements(rows) };
    });
  }

  journals(identity: Identity, businessId: string, filters: z.output<typeof journalQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'accounting.read', async (client) => {
      const { rows: [row] } = await client.query<{ data: { total: number; items: JournalRow[] } }>(
        'SELECT list_accounting_journals($1, $2, $3, $4, $5) AS data',
        [businessId, filters.from, filters.through, filters.limit, (filters.page - 1) * filters.limit]);
      if (!row) throw new Error('Journal list did not return a result.');
      const { data } = row;
      return { ...filters, total: data.total, items: data.items.map(decimalAmounts) };
    });
  }

  journal(identity: Identity, businessId: string, journalId: string) {
    return this.workspace.inBusiness(identity, businessId, 'accounting.read', async (client) => {
      const { rows: [row] } = await client.query<{ data: Journal | null; manual: ManualMetadata | null }>(`
        SELECT read_accounting_journal(j.business_id, j.id) AS data,
          CASE WHEN j.manual_command_id IS NOT NULL THEN jsonb_build_object('postingDate', j.manual_posting_date,
            'recordedAt', j.manual_recorded_at, 'reversesId', j.reverses_journal_id, 'reversedById', reversal.id) END AS manual
        FROM journal_entries j LEFT JOIN journal_entries reversal
          ON (reversal.business_id, reversal.reverses_journal_id) = (j.business_id, j.id)
        WHERE (j.business_id, j.id) = ($1, $2)`, [businessId, journalId]);
      if (!row?.data) missing('Journal entry not found.');
      const { lines, ...entry } = row.data;
      return { ...decimalAmounts(entry), lines: lines.map(decimalAmounts), ...(row.manual && { manual: row.manual }) };
    });
  }

  postManual(identity: Identity, businessId: string, body: z.output<typeof manualJournal> | z.output<typeof manualReversal>, reverse?: string) {
    return this.workspace.inBusiness(identity, businessId, 'accounting.write', async (client, membership) => {
      if (!membership.permissions.includes('accounting.read')) {
        throw new ApiError(403, 'PERMISSION_REQUIRED', 'Your role must also have permission to read accounting.');
      }
      const lines = 'lines' in body ? JSON.stringify(body.lines.map(({ account, debit, credit }) => ({ account,
        debit: decimalToInteger(debit, 2).toString(), credit: decimalToInteger(credit, 2).toString() }))) : null;
      try {
        const { rows: [saved] } = await client.query<{ id: string }>('SELECT pos.post_manual_journal($1,$2,$3,$4,$5,$6) AS id',
          [businessId, body.clientId, body.postingDate, 'description' in body ? body.description : body.reason, lines, reverse ?? null]);
        if (!saved) throw new Error('Manual journal posting did not return an ID.');
        return saved;
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (code === 'P0471') throw new ApiError(400, 'UNBALANCED_JOURNAL', 'Enter one positive amount per line and equal debit and credit totals.');
        if (code === 'P0472') conflict('COMMAND_ID_REUSED', 'This journal command already has different details.');
        if (code === 'P0473') throw new ApiError(400, 'INVALID_POSTING_DATE', 'Choose a business date through today. A reversal must also be on or after its original posting date.');
        if (code === 'P0474') missing('Manual journal not found.');
        if (code === 'P0475') conflict('JOURNAL_NOT_REVERSIBLE', 'This journal cannot be reversed.');
        if (code === 'P0476') throw new ApiError(400, 'JOURNAL_ACCOUNT_UNAVAILABLE', 'Choose accounts available for manual posting.');
        throw error;
      }
    });
  }

  ledger(identity: Identity, businessId: string, filters: z.output<typeof ledgerQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'accounting.read', async (client) => {
      const { rows: [row] } = await client.query<{ data: Ledger | null }>(
        'SELECT read_accounting_ledger($1, $2, $3, $4, $5, $6) AS data',
        [businessId, filters.account, filters.from, filters.through, filters.limit, (filters.page - 1) * filters.limit]);
      const data = row?.data;
      if (!data) missing('Account not found.');
      const { account, openingMinor, balanceMinor, total, items, ...totals } = data;
      return { ...filters, account, total, opening: amountFromMinor(openingMinor), balance: amountFromMinor(balanceMinor),
        ...decimalAmounts(totals), items: items.map(({ balanceMinor: running, ...row }) => ({ ...decimalAmounts(row), balance: amountFromMinor(running) })) };
    });
  }

  periods(identity: Identity, businessId: string) {
    return this.workspace.inBusiness(identity, businessId, 'accounting.read', async (client) => {
      const { rows } = await client.query<PeriodClose>(`
        SELECT through_date::text AS "through", closed_at AS "createdAt"
        FROM accounting_period_closes WHERE business_id = $1 ORDER BY through_date DESC`, [businessId]);
      return rows;
    });
  }

  close(identity: Identity, businessId: string, through: string) {
    return this.workspace.inBusiness(identity, businessId, 'accounting.close', async (client) => {
      try {
        const { rows: [saved] } = await client.query<{ through: string }>(
          'SELECT pos.close_accounting_period($1, $2)::text AS "through"', [businessId, through]);
        return saved;
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'P0402') {
          conflict('INVALID_CLOSE_DATE', 'Choose a completed business date after the last period close.');
        }
        throw error;
      }
    });
  }
}

@ApiTags('Accounting')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@Controller('businesses/:businessId/accounting')
export class AccountingController {
  constructor(@Inject(AccountingService) private readonly accounting: AccountingService) {}

  @Get('accounts')
  async accounts(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string) {
    return { data: await this.accounting.accounts(user, parse(id, businessId)) };
  }

  @Get('report')
  @ApiOperation({ summary: 'Read trial balance, profit and loss, and balance sheet' })
  async report(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    return { data: await this.accounting.report(user, parse(id, business), parse(reportQuery, query)) };
  }

  @Get('journals')
  @ApiOperation({ summary: 'List posted journals in the business period' })
  async journals(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    return { data: await this.accounting.journals(user, parse(id, business), parse(journalQuery, query)) };
  }

  @Get('journals/:journalId')
  @ApiOperation({ summary: 'Read a posted journal and its account lines' })
  async journal(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('journalId') journal: string) {
    return { data: await this.accounting.journal(user, parse(id, business), parse(id, journal)) };
  }

  @Post('journals')
  @describeBody(manualJournal)
  async postJournal(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() body: unknown) {
    return { data: await this.accounting.postManual(user, parse(id, business), parse(manualJournal, body)) };
  }

  @Post('journals/:journalId/reverse')
  @describeBody(manualReversal)
  async reverseJournal(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('journalId') journal: string,
    @Body() body: unknown) {
    return { data: await this.accounting.postManual(user, parse(id, business), parse(manualReversal, body), parse(id, journal)) };
  }

  @Get('ledger')
  @ApiOperation({ summary: 'Read an account ledger and its running balance' })
  async ledger(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    return { data: await this.accounting.ledger(user, parse(id, business), parse(ledgerQuery, query)) };
  }

  @Get('periods')
  async periods(@CurrentIdentity() user: Identity, @Param('businessId') business: string) {
    return { data: await this.accounting.periods(user, parse(id, business)) };
  }

  @Post('periods/close')
  @describeBody(periodClose)
  async close(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() body: unknown) {
    return { data: await this.accounting.close(user, parse(id, business), parse(periodClose, body).through) };
  }
}
