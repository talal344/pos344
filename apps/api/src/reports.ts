import { Controller, Get, Inject, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id, limit } from './contracts.js';
import { parse } from './errors.js';
import { amountFromMinor, assertLocation, WorkspaceService } from './workspace.js';

const dates = z.strictObject({ from: z.iso.date(), through: z.iso.date(), branchId: id.optional() });
const range = ({ from, through }: z.output<typeof dates>) =>
  through >= from && Date.parse(through) - Date.parse(from) < 366 * 86_400_000;
const rangeError = 'Choose a date range of up to 366 days.';
const groupQuery = dates.extend({ groupBy: z.enum(['day', 'week', 'month', 'year', 'branch']).default('day') }).refine(range, rangeError);
const paymentsQuery = dates.refine((query) => query.from >= '0001-01-01' && range(query), rangeError);
const eventKinds = z.enum(['sale', 'return']);
const cursor = z.strictObject({ postedAt: z.iso.datetime({ precision: 6 }), type: eventKinds, id });
const feedQuery = dates.extend({ limit, after: z.string().max(256).optional() }).refine(range, rangeError);

const transactionEvents = `
  WITH period AS (
    SELECT time_zone, ($2::date::timestamp AT TIME ZONE time_zone) AS start_at,
      (($3::date + 1)::timestamp AT TIME ZONE time_zone) AS end_at
    FROM businesses WHERE id = $1
  ), events AS (
    SELECT s.id, s.id AS sale_id, s.branch_id, s.created_at, s.number, s.currency, 'sale'::text AS kind,
      s.total_minor, s.tax_minor, s.discount_minor, p.time_zone
    FROM sales s CROSS JOIN period p
    WHERE s.business_id = $1 AND ($4::uuid IS NULL OR s.branch_id = $4)
      AND s.created_at >= p.start_at AND s.created_at < p.end_at
    UNION ALL
    SELECT r.id, s.id, s.branch_id, r.created_at, s.number, s.currency, 'return',
      -COALESCE(r.total_minor,s.total_minor), -COALESCE(r.tax_minor,s.tax_minor),
      -COALESCE(r.discount_minor,s.discount_minor), p.time_zone
    FROM sale_returns r JOIN sales s ON (s.business_id,s.id) = (r.business_id,r.sale_id) CROSS JOIN period p
    WHERE r.business_id = $1 AND ($4::uuid IS NULL OR s.branch_id = $4)
      AND r.created_at >= p.start_at AND r.created_at < p.end_at
  )`;

const groupDate = {
  day: '(e.created_at AT TIME ZONE e.time_zone)::date',
  week: "date_trunc('week', e.created_at AT TIME ZONE e.time_zone)::date",
  month: "date_trunc('month', e.created_at AT TIME ZONE e.time_zone)::date",
  year: "date_trunc('year', e.created_at AT TIME ZONE e.time_zone)::date",
};
type ReportRow = {
  key: string; label: string; saleCount: number; returnCount: number;
  salesMinor: string; returnsMinor: string; discountMinor: string; taxMinor: string; totalMinor: string;
};

function amounts(sales: bigint, returns: bigint, discount: bigint, tax: bigint, total: bigint) {
  return { sales: amountFromMinor(sales), returns: amountFromMinor(returns), discount: amountFromMinor(discount),
    netRevenue: amountFromMinor(sales - returns), tax: amountFromMinor(tax), total: amountFromMinor(total) };
}

function paymentAmounts(sales: bigint, returns: bigint) {
  return { sales: amountFromMinor(sales), returns: amountFromMinor(returns), net: amountFromMinor(sales - returns) };
}

@ApiTags('Reports')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/reports')
export class ReportsController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get('sales')
  @ApiOperation({ summary: 'Group posted sales and returns by date or branch' })
  report(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Query() input: unknown) {
    const business = parse(id, target);
    const query = parse(groupQuery, input);
    const groupByBranch = query.groupBy === 'branch';
    const expression = query.groupBy === 'branch' ? 'e.branch_id::text' : `to_char(${groupDate[query.groupBy]}, 'YYYY-MM-DD')`;
    const label = groupByBranch ? 'b.name' : expression;
    return this.workspace.inBusiness(user, business, 'sales.read', async (client) => {
      if (query.branchId) await assertLocation(client, business, 'branches', query.branchId);
      const { rows } = await client.query<ReportRow>(`
        ${transactionEvents}
        SELECT ${expression} AS key, ${label} AS label, count(*) FILTER (WHERE kind = 'sale')::int AS "saleCount",
          count(*) FILTER (WHERE kind = 'return')::int AS "returnCount",
          coalesce(sum(total_minor - tax_minor) FILTER (WHERE kind = 'sale'), 0)::text AS "salesMinor",
          coalesce(sum(tax_minor - total_minor) FILTER (WHERE kind = 'return'), 0)::text AS "returnsMinor",
          sum(discount_minor)::text AS "discountMinor", sum(tax_minor)::text AS "taxMinor", sum(total_minor)::text AS "totalMinor"
        FROM events e JOIN branches b ON (b.business_id, b.id) = ($1, e.branch_id)
        GROUP BY 1, 2 ORDER BY label, key
      `, [business, query.from, query.through, query.branchId ?? null]);
      const totals = { saleCount: 0, returnCount: 0, sales: 0n, returns: 0n, discount: 0n, tax: 0n, total: 0n };
      const items = rows.map(({ key, label: title, saleCount, returnCount, ...row }) => {
        const sales = BigInt(row.salesMinor);
        const returns = BigInt(row.returnsMinor);
        const discount = BigInt(row.discountMinor);
        const tax = BigInt(row.taxMinor);
        const total = BigInt(row.totalMinor);
        totals.saleCount += saleCount;
        totals.returnCount += returnCount;
        totals.sales += sales;
        totals.returns += returns;
        totals.discount += discount;
        totals.tax += tax;
        totals.total += total;
        return { key, label: title, saleCount, returnCount, ...amounts(sales, returns, discount, tax, total) };
      });
      return { data: { ...query, items, totals: { saleCount: totals.saleCount, returnCount: totals.returnCount,
        ...amounts(totals.sales, totals.returns, totals.discount, totals.tax, totals.total) } } };
    });
  }

  @Get('payment-methods')
  @ApiOperation({ summary: 'Summarize posted sale and return amounts by payment method' })
  paymentMethods(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Query() input: unknown) {
    const business = parse(id, target);
    const query = parse(paymentsQuery, input);
    return this.workspace.inBusiness(user, business, 'sales.read', async (client) => {
      if (query.branchId) await assertLocation(client, business, 'branches', query.branchId);
      const { rows } = await client.query<{ method: string; salesMinor: string; returnsMinor: string }>(`
        ${transactionEvents}, tenders AS (
          SELECT p.method, p.amount_minor AS amount, e.kind
          FROM events e JOIN sale_payments p ON (p.business_id, p.sale_id) = ($1, e.sale_id)
          WHERE e.kind = 'sale'
          UNION ALL
          SELECT r.method, coalesce(r.amount_minor, p.amount_minor), e.kind
          FROM events e JOIN sale_return_payments r ON (r.business_id, r.return_id) = ($1, e.id)
          JOIN sale_payments p ON (p.business_id, p.id) = (r.business_id, r.payment_id)
          WHERE e.kind = 'return'
        )
        SELECT method, coalesce(sum(amount) FILTER (WHERE kind = 'sale'), 0)::text AS "salesMinor",
          coalesce(sum(amount) FILTER (WHERE kind = 'return'), 0)::text AS "returnsMinor"
        FROM tenders GROUP BY method ORDER BY method
      `, [business, query.from, query.through, query.branchId ?? null]);
      let salesTotal = 0n;
      let returnsTotal = 0n;
      const items = rows.map(({ method, salesMinor, returnsMinor }) => {
        const sales = BigInt(salesMinor);
        const returns = BigInt(returnsMinor);
        salesTotal += sales;
        returnsTotal += returns;
        return { method, ...paymentAmounts(sales, returns) };
      });
      return { data: { ...query, items, totals: paymentAmounts(salesTotal, returnsTotal) } };
    });
  }

  @Get('transactions')
  @ApiOperation({ summary: 'Read a cursor-paginated feed of posted sales and returns' })
  feed(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Query() input: unknown) {
    const business = parse(id, target);
    const query = parse(feedQuery, input);
    let decoded: unknown;
    if (query.after !== undefined) {
      try { decoded = JSON.parse(Buffer.from(query.after, 'base64url').toString('utf8')); } catch { /* validation handles malformed cursors */ }
    }
    const after = query.after === undefined ? null : parse(cursor, decoded);
    type Transaction = z.output<typeof cursor> & {
      saleId: string; number: string; branchId: string; currency: string; totalMinor: string; discountMinor: string; taxMinor: string;
    };
    return this.workspace.inBusiness(user, business, 'sales.read', async (client) => {
      if (query.branchId) await assertLocation(client, business, 'branches', query.branchId);
      const { rows } = await client.query<Transaction>(`
        ${transactionEvents}
        SELECT id, sale_id AS "saleId", number, branch_id AS "branchId", kind AS type, currency,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "postedAt",
          total_minor AS "totalMinor", discount_minor AS "discountMinor", tax_minor AS "taxMinor"
        FROM events
        WHERE $5::timestamptz IS NULL OR (created_at, kind, id) > ($5::timestamptz, $6::text, $7::uuid)
        ORDER BY created_at, kind, id LIMIT $8
      `, [business, query.from, query.through, query.branchId ?? null, after?.postedAt, after?.type, after?.id, query.limit + 1]);
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      const next = last && rows.length > query.limit ? Buffer.from(JSON.stringify({
        postedAt: last.postedAt, id: last.id, type: last.type,
      })).toString('base64url') : null;
      return { data: { items: page.map(({ totalMinor, discountMinor, taxMinor, ...row }) => ({
        ...row, total: amountFromMinor(totalMinor), discount: amountFromMinor(discountMinor), tax: amountFromMinor(taxMinor),
        netRevenue: amountFromMinor(BigInt(totalMinor) - BigInt(taxMinor)),
      })), next } };
    });
  }
}
