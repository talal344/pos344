import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import type { Identity } from './auth.js';
import type { dashboardQuery, salesForecastQuery } from './contracts.js';
import { forecastHistoryDays, forecastSales, type DailyRevenue } from './sales-forecast.js';
import { amountFromMinor, assertLocation, WorkspaceService } from './workspace.js';

type SaleRow = { id: string; number: string; totalMinor: string; status: string; createdAt: Date };

async function readDailyRevenue(client: PoolClient, businessId: string, branchId: string | null, days: number, skipToday = false) {
  const { rows } = await client.query<DailyRevenue & { salesMinor: string }>(`
    WITH period AS (
      SELECT b.time_zone, (now() AT TIME ZONE b.time_zone)::date - $4::integer AS end_date
      FROM businesses b WHERE b.id = $1
    ), totals AS (
      SELECT (s.created_at AT TIME ZONE p.time_zone)::date AS day, sum(s.total_minor - s.tax_minor) AS revenue, count(*)::integer AS count
      FROM sales s CROSS JOIN period p
      WHERE s.business_id = $1 AND ($2::uuid IS NULL OR s.branch_id = $2)
        AND s.created_at >= ((p.end_date - ($3::integer - 1))::timestamp AT TIME ZONE p.time_zone)
        AND s.created_at < ((p.end_date + 1)::timestamp AT TIME ZONE p.time_zone)
      GROUP BY day
    ), refunds AS (
      SELECT (r.created_at AT TIME ZONE p.time_zone)::date AS day, sum(COALESCE(r.total_minor - r.tax_minor, s.total_minor - s.tax_minor)) AS revenue
      FROM sale_returns r JOIN sales s ON (s.business_id, s.id) = (r.business_id, r.sale_id) CROSS JOIN period p
      WHERE r.business_id = $1 AND ($2::uuid IS NULL OR s.branch_id = $2)
        AND r.created_at >= ((p.end_date - ($3::integer - 1))::timestamp AT TIME ZONE p.time_zone)
        AND r.created_at < ((p.end_date + 1)::timestamp AT TIME ZONE p.time_zone)
      GROUP BY day
    )
    SELECT to_char(p.end_date - n.days_ago, 'YYYY-MM-DD') AS date,
           (COALESCE(t.revenue, 0) - COALESCE(r.revenue, 0))::text AS "revenueMinor",
           COALESCE(t.revenue, 0)::text AS "salesMinor", COALESCE(t.count, 0) AS "salesCount"
    FROM period p CROSS JOIN generate_series(0, $3::integer - 1) AS n(days_ago)
    LEFT JOIN totals t ON t.day = p.end_date - n.days_ago
    LEFT JOIN refunds r ON r.day = p.end_date - n.days_ago
    ORDER BY n.days_ago DESC
  `, [businessId, branchId, days, skipToday ? 1 : 0]);
  return rows;
}

@Injectable()
export class DashboardService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  forecast(identity: Identity, businessId: string, query: z.output<typeof salesForecastQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'dashboard.read', async (client) => {
      await assertLocation(client, businessId, 'branches', query.branchId);
      const daily = await readDailyRevenue(client, businessId, query.branchId, forecastHistoryDays, true);
      const { rows: [coverage] } = await client.query<{ exists: boolean }>(`
        SELECT EXISTS (
          SELECT FROM sales s JOIN businesses b ON b.id = s.business_id
          WHERE (s.business_id, s.branch_id) = ($1, $2)
            AND s.created_at < (($3::date + 1)::timestamp AT TIME ZONE b.time_zone)
        )
      `, [businessId, query.branchId, daily[0]?.date]);
      return forecastSales(daily, query.days, coverage?.exists === true);
    });
  }

  get(identity: Identity, businessId: string, query: z.output<typeof dashboardQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'dashboard.read', async (client) => {
      if (query.branchId) await assertLocation(client, businessId, 'branches', query.branchId);
      const params = [businessId, query.branchId ?? null, query.days];
      const daily = await readDailyRevenue(client, businessId, query.branchId ?? null, query.days);
      const { rows: recent } = await client.query<SaleRow>(`
        SELECT s.id, s.number, s.total_minor AS "totalMinor",
          CASE WHEN r.closes_sale THEN 'returned' WHEN r.closes_sale IS FALSE THEN 'partially_returned' ELSE s.status END AS status,
          s.created_at AS "createdAt"
        FROM sales s JOIN businesses b ON b.id = s.business_id
        LEFT JOIN LATERAL (
          SELECT closes_sale FROM sale_returns WHERE (business_id, sale_id) = (s.business_id, s.id)
          ORDER BY closes_sale DESC, created_at DESC, id DESC LIMIT 1
        ) r ON true
        WHERE s.business_id = $1 AND ($2::uuid IS NULL OR s.branch_id = $2)
          AND s.created_at >= ((((now() AT TIME ZONE b.time_zone)::date - ($3::integer - 1))::timestamp) AT TIME ZONE b.time_zone)
          AND s.created_at < ((((now() AT TIME ZONE b.time_zone)::date + 1)::timestamp) AT TIME ZONE b.time_zone)
        ORDER BY s.created_at DESC, s.id DESC LIMIT 8
      `, params);
      type LowStock = { id: string; name: string; sku: string; stock: string; reorderLevel: string };
      const { rows: [inventory] } = await client.query<{ productsCount: number; lowStockCount: number; lowStock: LowStock[] }>(`
        WITH stocks AS (
          SELECT ib.product_id, sum(ib.quantity) AS stock
          FROM inventory_balances ib JOIN warehouses wh ON wh.business_id = ib.business_id AND wh.id = ib.warehouse_id
          WHERE ib.business_id = $1 AND ($2::uuid IS NULL OR wh.branch_id = $2) GROUP BY ib.product_id
        ), catalog AS (
          SELECT p.id, p.name, p.sku, COALESCE(s.stock, 0) AS stock, p.reorder_level
          FROM products p LEFT JOIN stocks s ON p.id = s.product_id
          WHERE p.business_id = $1 AND p.status = 'active'
        )
        SELECT count(*)::int AS "productsCount", count(*) FILTER (WHERE stock <= reorder_level)::int AS "lowStockCount",
          COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'sku', sku, 'stock', stock::text, 'reorderLevel', reorder_level::text)
            ORDER BY stock, name, id) FROM
            (SELECT * FROM catalog WHERE stock <= reorder_level ORDER BY stock, name, id LIMIT 8) low), '[]'::jsonb) AS "lowStock"
        FROM catalog
      `, params.slice(0, 2));
      const { revenue, salesMinor, salesCount } = daily.reduce((memo, row) => ({
        revenue: memo.revenue + BigInt(row.revenueMinor), salesMinor: memo.salesMinor + BigInt(row.salesMinor),
        salesCount: memo.salesCount + row.salesCount,
      }), { revenue: 0n, salesMinor: 0n, salesCount: 0 });
      const count = BigInt(salesCount);
      const average = count ? (salesMinor + count / 2n) / count : 0n;
      return {
        metrics: { revenue: amountFromMinor(revenue), salesCount, averageSale: amountFromMinor(average),
          productsCount: inventory?.productsCount ?? 0, lowStockCount: inventory?.lowStockCount ?? 0 },
        dailySales: daily.map(({ date, revenueMinor, salesCount }) => ({ date, salesCount, revenue: amountFromMinor(revenueMinor) })),
        recentSales: recent.map(({ totalMinor, ...sale }) => ({ ...sale, total: amountFromMinor(totalMinor) })),
        lowStock: inventory?.lowStock ?? [],
      };
    });
  }
}
