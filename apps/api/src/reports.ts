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
export const breakdownQuery = dates.refine(range, rangeError);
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
      s.total_minor, s.tax_minor, s.discount_minor + s.promotion_discount_minor AS discount_minor, p.time_zone
    FROM sales s CROSS JOIN period p
    WHERE s.business_id = $1 AND ($4::uuid IS NULL OR s.branch_id = $4)
      AND s.created_at >= p.start_at AND s.created_at < p.end_at
    UNION ALL
    SELECT r.id, s.id, s.branch_id, r.created_at, s.number, s.currency, 'return',
      -COALESCE(r.total_minor,s.total_minor), -COALESCE(r.tax_minor,s.tax_minor),
      -COALESCE(r.discount_minor,s.discount_minor + s.promotion_discount_minor), p.time_zone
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

export type BreakdownRow = {
  key: string; label: string; sku?: string;
  quantitySold: string; quantityReturned: string; salesMinor: string; returnsMinor: string;
};

/** Net a breakdown row (product/category) from gross sale and return lines. */
export function summarizeBreakdown(rows: BreakdownRow[]) {
  const totals = { quantitySold: 0, quantityReturned: 0, sales: 0n, returns: 0n };
  const items = rows.map(({ salesMinor, returnsMinor, quantitySold, quantityReturned, ...row }) => {
    const sales = BigInt(salesMinor);
    const returns = BigInt(returnsMinor);
    totals.quantitySold += Number(quantitySold);
    totals.quantityReturned += Number(quantityReturned);
    totals.sales += sales;
    totals.returns += returns;
    return { ...row, quantitySold, quantityReturned,
      quantityNet: trimQuantity(Number(quantitySold) - Number(quantityReturned)),
      sales: amountFromMinor(sales), returns: amountFromMinor(returns),
      net: amountFromMinor(sales - returns) };
  });
  return { items, totals: {
    quantitySold: trimQuantity(totals.quantitySold), quantityReturned: trimQuantity(totals.quantityReturned),
    quantityNet: trimQuantity(totals.quantitySold - totals.quantityReturned),
    sales: amountFromMinor(totals.sales), returns: amountFromMinor(totals.returns),
    net: amountFromMinor(totals.sales - totals.returns) } };
}

export function trimQuantity(value: number): string {
  return value.toFixed(3).replace(/\.?0+$/, '') || '0';
}

export type ExpenseReportRow = {
  accountCode: string; accountName: string; entryCount: number;
  expensesMinor: string; reversalsMinor: string;
};

/** Net sale/return event rows (cashier-wise, customer-wise) with totals. */
export function summarizeEventRows(rows: ReportRow[]) {
  const totals = { saleCount: 0, returnCount: 0, sales: 0n, returns: 0n, discount: 0n, tax: 0n, total: 0n };
  const items = rows.map(({ key, label, saleCount, returnCount, ...row }) => {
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
    return { key, label, saleCount, returnCount, ...amounts(sales, returns, discount, tax, total) };
  });
  return { items, totals: { saleCount: totals.saleCount, returnCount: totals.returnCount,
    ...amounts(totals.sales, totals.returns, totals.discount, totals.tax, totals.total) } };
}

export type IncomeReportRow = {
  accountCode: string; accountName: string; entryCount: number;
  incomeMinor: string; reversalsMinor: string;
};

/** Net an income-report row: reversals subtract from recorded income. */
export function summarizeIncome(rows: IncomeReportRow[]) {
  let count = 0;
  let income = 0n;
  let reversals = 0n;
  const items = rows.map(({ incomeMinor, reversalsMinor, entryCount, ...row }) => {
    const gross = BigInt(incomeMinor);
    const reversed = BigInt(reversalsMinor);
    count += entryCount;
    income += gross;
    reversals += reversed;
    return { ...row, entryCount, income: amountFromMinor(gross),
      reversals: amountFromMinor(reversed), net: amountFromMinor(gross - reversed) };
  });
  return { items, totals: { entryCount: count, income: amountFromMinor(income),
    reversals: amountFromMinor(reversals), net: amountFromMinor(income - reversals) } };
}

/** Net an expense-report row: reversals subtract from recorded expenses. */
export function summarizeExpenses(rows: ExpenseReportRow[]) {
  let count = 0;
  let expenses = 0n;
  let reversals = 0n;
  const items = rows.map(({ expensesMinor, reversalsMinor, entryCount, ...row }) => {
    const gross = BigInt(expensesMinor);
    const reversed = BigInt(reversalsMinor);
    count += entryCount;
    expenses += gross;
    reversals += reversed;
    return { ...row, entryCount, expenses: amountFromMinor(gross),
      reversals: amountFromMinor(reversed), net: amountFromMinor(gross - reversed) };
  });
  return { items, totals: { entryCount: count, expenses: amountFromMinor(expenses),
    reversals: amountFromMinor(reversals), net: amountFromMinor(expenses - reversals) } };
}

// Sale and return lines on the undiscounted, pre-tax line-total basis used by
// receipts. Full returns (no command payload) reverse every line; partial
// returns prorate the line total by returned quantity, matching the partial
// return quote. Returns use their posting date, like the sales report.
const lineEvents = `
  WITH period AS (
    SELECT time_zone, ($2::date::timestamp AT TIME ZONE time_zone) AS start_at,
      (($3::date + 1)::timestamp AT TIME ZONE time_zone) AS end_at
    FROM businesses WHERE id = $1
  ), lines AS (
    SELECT si.product_id, si.quantity AS sold_quantity, 0::numeric AS returned_quantity,
      si.total_minor AS sales_minor, 0::bigint AS returns_minor
    FROM sale_items si JOIN sales s ON (s.business_id, s.id) = (si.business_id, si.sale_id)
    CROSS JOIN period p
    WHERE si.business_id = $1 AND ($4::uuid IS NULL OR s.branch_id = $4)
      AND s.created_at >= p.start_at AND s.created_at < p.end_at
    UNION ALL
    SELECT si.product_id, 0, si.quantity, 0, si.total_minor
    FROM sale_returns r JOIN sales s ON (s.business_id, s.id) = (r.business_id, r.sale_id)
    JOIN sale_items si ON (si.business_id, si.sale_id) = (s.business_id, s.id)
    CROSS JOIN period p
    WHERE r.business_id = $1 AND r.command_payload IS NULL
      AND ($4::uuid IS NULL OR s.branch_id = $4)
      AND r.created_at >= p.start_at AND r.created_at < p.end_at
    UNION ALL
    SELECT si.product_id, 0, (item->>'quantity')::numeric, 0,
      round(si.total_minor::numeric * (item->>'quantity')::numeric / si.quantity)::bigint
    FROM sale_returns r JOIN sales s ON (s.business_id, s.id) = (r.business_id, r.sale_id)
    CROSS JOIN period p
    CROSS JOIN LATERAL jsonb_array_elements(r.command_payload) AS item
    JOIN sale_items si ON (si.business_id, si.sale_id) = (s.business_id, s.id)
      AND si.product_id = (item->>'product')::uuid
    WHERE r.business_id = $1 AND r.command_payload IS NOT NULL
      AND ($4::uuid IS NULL OR s.branch_id = $4)
      AND r.created_at >= p.start_at AND r.created_at < p.end_at
  )`;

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

  @Get('sales-by-product')
  @ApiOperation({ summary: 'Summarize sold and returned quantities and line totals by product' })
  salesByProduct(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Query() input: unknown) {
    const business = parse(id, target);
    const query = parse(breakdownQuery, input);
    return this.workspace.inBusiness(user, business, 'sales.read', async (client) => {
      if (query.branchId) await assertLocation(client, business, 'branches', query.branchId);
      const { rows } = await client.query<BreakdownRow>(`
        ${lineEvents}
        SELECT p.id::text AS key, p.name AS label, p.sku,
          sum(l.sold_quantity)::text AS "quantitySold", sum(l.returned_quantity)::text AS "quantityReturned",
          sum(l.sales_minor)::text AS "salesMinor", sum(l.returns_minor)::text AS "returnsMinor"
        FROM lines l JOIN products p ON (p.business_id, p.id) = ($1, l.product_id)
        GROUP BY p.id, p.name, p.sku
        ORDER BY sum(l.sales_minor) - sum(l.returns_minor) DESC, p.name, p.sku
      `, [business, query.from, query.through, query.branchId ?? null]);
      return { data: { ...query, ...summarizeBreakdown(rows) } };
    });
  }

  @Get('sales-by-category')
  @ApiOperation({ summary: 'Summarize sold and returned quantities and line totals by category' })
  salesByCategory(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Query() input: unknown) {
    const business = parse(id, target);
    const query = parse(breakdownQuery, input);
    return this.workspace.inBusiness(user, business, 'sales.read', async (client) => {
      if (query.branchId) await assertLocation(client, business, 'branches', query.branchId);
      const { rows } = await client.query<BreakdownRow>(`
        ${lineEvents}
        SELECT coalesce(c.id::text, 'uncategorized') AS key, coalesce(c.name, 'Uncategorized') AS label,
          sum(l.sold_quantity)::text AS "quantitySold", sum(l.returned_quantity)::text AS "quantityReturned",
          sum(l.sales_minor)::text AS "salesMinor", sum(l.returns_minor)::text AS "returnsMinor"
        FROM lines l JOIN products p ON (p.business_id, p.id) = ($1, l.product_id)
        LEFT JOIN categories c ON (c.business_id, c.id) = (p.business_id, p.category_id)
        GROUP BY c.id, c.name
        ORDER BY sum(l.sales_minor) - sum(l.returns_minor) DESC, label
      `, [business, query.from, query.through, query.branchId ?? null]);
      return { data: { ...query, ...summarizeBreakdown(rows) } };
    });
  }

  @Get('sales-by-cashier')
  @ApiOperation({ summary: 'Summarize posted sales and returns by the cashier who made the sale' })
  salesByCashier(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Query() input: unknown) {
    const business = parse(id, target);
    const query = parse(breakdownQuery, input);
    return this.workspace.inBusiness(user, business, 'sales.read', async (client) => {
      if (query.branchId) await assertLocation(client, business, 'branches', query.branchId);
      const { rows } = await client.query<ReportRow>(`
        ${transactionEvents}
        SELECT s.cashier_id::text AS key, coalesce(u.full_name, u.email, 'Former team member') AS label,
          count(*) FILTER (WHERE e.kind = 'sale')::int AS "saleCount",
          count(*) FILTER (WHERE e.kind = 'return')::int AS "returnCount",
          coalesce(sum(e.total_minor - e.tax_minor) FILTER (WHERE e.kind = 'sale'), 0)::text AS "salesMinor",
          coalesce(sum(e.tax_minor - e.total_minor) FILTER (WHERE e.kind = 'return'), 0)::text AS "returnsMinor",
          sum(e.discount_minor)::text AS "discountMinor", sum(e.tax_minor)::text AS "taxMinor",
          sum(e.total_minor)::text AS "totalMinor"
        FROM events e JOIN sales s ON (s.business_id, s.id) = ($1, e.sale_id)
        LEFT JOIN users u ON u.id = s.cashier_id
        GROUP BY s.cashier_id, u.full_name, u.email
        ORDER BY sum(e.total_minor) DESC, label
      `, [business, query.from, query.through, query.branchId ?? null]);
      return { data: { ...query, ...summarizeEventRows(rows) } };
    });
  }

  @Get('sales-by-customer')
  @ApiOperation({ summary: 'Summarize posted sales and returns by customer, walk-in sales grouped separately' })
  salesByCustomer(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Query() input: unknown) {
    const business = parse(id, target);
    const query = parse(breakdownQuery, input);
    return this.workspace.inBusiness(user, business, 'sales.read', async (client) => {
      if (query.branchId) await assertLocation(client, business, 'branches', query.branchId);
      // The customer name snapshot on the sale labels the row, so no customers
      // join (and no customers.read requirement) is needed; returns join back
      // to the original sale, attributing them to that sale's customer.
      const { rows } = await client.query<ReportRow>(`
        ${transactionEvents}
        SELECT coalesce(s.customer_id::text, 'walk-in') AS key,
          coalesce(s.customer_name, 'Walk-in') AS label,
          count(*) FILTER (WHERE e.kind = 'sale')::int AS "saleCount",
          count(*) FILTER (WHERE e.kind = 'return')::int AS "returnCount",
          coalesce(sum(e.total_minor - e.tax_minor) FILTER (WHERE e.kind = 'sale'), 0)::text AS "salesMinor",
          coalesce(sum(e.tax_minor - e.total_minor) FILTER (WHERE e.kind = 'return'), 0)::text AS "returnsMinor",
          sum(e.discount_minor)::text AS "discountMinor", sum(e.tax_minor)::text AS "taxMinor",
          sum(e.total_minor)::text AS "totalMinor"
        FROM events e JOIN sales s ON (s.business_id, s.id) = ($1, e.sale_id)
        GROUP BY s.customer_id, s.customer_name
        ORDER BY sum(e.total_minor) DESC, label
      `, [business, query.from, query.through, query.branchId ?? null]);
      return { data: { ...query, ...summarizeEventRows(rows) } };
    });
  }

  @Get('discounts')
  @ApiOperation({ summary: 'Summarize manual and promotion discounts, net of returns' })
  discountReport(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Query() input: unknown) {
    const business = parse(id, target);
    const query = parse(breakdownQuery, input);
    return this.workspace.inBusiness(user, business, 'sales.read', async (client) => {
      if (query.branchId) await assertLocation(client, business, 'branches', query.branchId);
      // Sales and returns are dated in the business time zone like the other
      // sales reports. Per-promotion rows are gross for the period (returns
      // prorate manual and promotion discounts together, so only the combined
      // return discount can be netted exactly, in the totals).
      const period = `
        WITH period AS (
          SELECT time_zone, ($2::date::timestamp AT TIME ZONE time_zone) AS start_at,
            (($3::date + 1)::timestamp AT TIME ZONE time_zone) AS end_at
          FROM businesses WHERE id = $1
        )`;
      const { rows: [totals] } = await client.query<{
        saleCount: number; manualMinor: string; promotionMinor: string; returnDiscountMinor: string;
      }>(`
        ${period}
        SELECT
          (SELECT count(*)::int FROM sales s CROSS JOIN period p
            WHERE s.business_id = $1 AND ($4::uuid IS NULL OR s.branch_id = $4)
              AND s.created_at >= p.start_at AND s.created_at < p.end_at
              AND s.discount_minor + s.promotion_discount_minor > 0) AS "saleCount",
          (SELECT coalesce(sum(s.discount_minor), 0)::text FROM sales s CROSS JOIN period p
            WHERE s.business_id = $1 AND ($4::uuid IS NULL OR s.branch_id = $4)
              AND s.created_at >= p.start_at AND s.created_at < p.end_at) AS "manualMinor",
          (SELECT coalesce(sum(s.promotion_discount_minor), 0)::text FROM sales s CROSS JOIN period p
            WHERE s.business_id = $1 AND ($4::uuid IS NULL OR s.branch_id = $4)
              AND s.created_at >= p.start_at AND s.created_at < p.end_at) AS "promotionMinor",
          (SELECT coalesce(sum(COALESCE(r.discount_minor, s.discount_minor + s.promotion_discount_minor)), 0)::text
            FROM sale_returns r JOIN sales s ON (s.business_id, s.id) = (r.business_id, r.sale_id)
            CROSS JOIN period p
            WHERE r.business_id = $1 AND ($4::uuid IS NULL OR s.branch_id = $4)
              AND r.created_at >= p.start_at AND r.created_at < p.end_at) AS "returnDiscountMinor"
      `, [business, query.from, query.through, query.branchId ?? null]);
      const { rows } = await client.query<{ promotionId: string; name: string; saleCount: number; discountMinor: string }>(`
        ${period}
        SELECT sp.promotion_id AS "promotionId", sp.promotion_name AS name,
          count(*)::int AS "saleCount", sum(sp.discount_minor)::text AS "discountMinor"
        FROM sale_promotions sp JOIN sales s ON (s.business_id, s.id) = (sp.business_id, sp.sale_id)
        CROSS JOIN period p
        WHERE sp.business_id = $1 AND ($4::uuid IS NULL OR s.branch_id = $4)
          AND s.created_at >= p.start_at AND s.created_at < p.end_at
        GROUP BY sp.promotion_id, sp.promotion_name
        ORDER BY sum(sp.discount_minor) DESC, sp.promotion_name
      `, [business, query.from, query.through, query.branchId ?? null]);
      const manual = BigInt(totals?.manualMinor ?? '0');
      const promotion = BigInt(totals?.promotionMinor ?? '0');
      const returned = BigInt(totals?.returnDiscountMinor ?? '0');
      return { data: { ...query,
        items: rows.map(({ discountMinor, ...row }) => ({ ...row, discount: amountFromMinor(discountMinor) })),
        totals: { saleCount: totals?.saleCount ?? 0, manualDiscount: amountFromMinor(manual),
          promotionDiscount: amountFromMinor(promotion), returnDiscount: amountFromMinor(returned),
          netDiscount: amountFromMinor(manual + promotion - returned) } } };
    });
  }

  @Get('income')
  @ApiOperation({ summary: 'Summarize recorded income and reversals by income account' })
  incomeReport(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Query() input: unknown) {
    const business = parse(id, target);
    const query = parse(breakdownQuery, input);
    return this.workspace.inBusiness(user, business, 'accounting.read', async (client) => {
      if (query.branchId) await assertLocation(client, business, 'branches', query.branchId);
      const { rows } = await client.query<IncomeReportRow>(`
        SELECT a.code AS "accountCode", a.name AS "accountName",
          count(*) FILTER (WHERE i.reverses_income_id IS NULL)::int AS "entryCount",
          coalesce(sum(i.amount_minor) FILTER (WHERE i.reverses_income_id IS NULL), 0)::text AS "incomeMinor",
          coalesce(sum(i.amount_minor) FILTER (WHERE i.reverses_income_id IS NOT NULL), 0)::text AS "reversalsMinor"
        FROM income_entries i JOIN chart_of_accounts a ON (a.business_id, a.id) = (i.business_id, i.account_id)
        WHERE i.business_id = $1 AND i.income_date BETWEEN $2 AND $3
          AND ($4::uuid IS NULL OR i.branch_id = $4)
        GROUP BY a.code, a.name
        ORDER BY sum(CASE WHEN i.reverses_income_id IS NULL THEN i.amount_minor ELSE -i.amount_minor END) DESC, a.code
      `, [business, query.from, query.through, query.branchId ?? null]);
      return { data: { ...query, ...summarizeIncome(rows) } };
    });
  }

  @Get('expenses')
  @ApiOperation({ summary: 'Summarize recorded expenses and reversals by expense account' })
  expenseReport(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Query() input: unknown) {
    const business = parse(id, target);
    const query = parse(breakdownQuery, input);
    return this.workspace.inBusiness(user, business, 'accounting.read', async (client) => {
      if (query.branchId) await assertLocation(client, business, 'branches', query.branchId);
      const { rows } = await client.query<ExpenseReportRow>(`
        SELECT a.code AS "accountCode", a.name AS "accountName",
          count(*) FILTER (WHERE e.reverses_expense_id IS NULL)::int AS "entryCount",
          coalesce(sum(e.amount_minor) FILTER (WHERE e.reverses_expense_id IS NULL), 0)::text AS "expensesMinor",
          coalesce(sum(e.amount_minor) FILTER (WHERE e.reverses_expense_id IS NOT NULL), 0)::text AS "reversalsMinor"
        FROM expenses e JOIN chart_of_accounts a ON (a.business_id, a.id) = (e.business_id, e.account_id)
        WHERE e.business_id = $1 AND e.expense_date BETWEEN $2 AND $3
          AND ($4::uuid IS NULL OR e.branch_id = $4)
        GROUP BY a.code, a.name
        ORDER BY sum(CASE WHEN e.reverses_expense_id IS NULL THEN e.amount_minor ELSE -e.amount_minor END) DESC, a.code
      `, [business, query.from, query.through, query.branchId ?? null]);
      return { data: { ...query, ...summarizeExpenses(rows) } };
    });
  }
}
