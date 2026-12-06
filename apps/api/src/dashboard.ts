import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import type { Identity } from './auth.js';
import type { dashboardQuery } from './contracts.js';
import { amountFromMinor, assertLocation, WorkspaceService } from './workspace.js';

type SaleRow = { id: string; number: string; totalMinor: string; status: string; createdAt: Date };

@Injectable()
export class DashboardService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  get(identity: Identity, businessId: string, query: z.output<typeof dashboardQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'dashboard.read', async (client) => {
      if (query.branchId) await assertLocation(client, businessId, 'branches', query.branchId);
      const params = [businessId, query.branchId ?? null, query.days];
      const { rows: daily } = await client.query<{date: string; revenueMinor: string; salesCount: number}>(`
        WITH period AS (
          SELECT b.time_zone, (now() AT TIME ZONE b.time_zone)::date AS end_date
          FROM businesses b WHERE b.id = $1
        ), totals AS (
          SELECT (s.created_at AT TIME ZONE p.time_zone)::date AS day, sum(s.total_minor) AS revenue, count(*)::integer AS count
          FROM sales s CROSS JOIN period p
          WHERE s.business_id = $1 AND ($2::uuid IS NULL OR s.branch_id = $2)
            AND s.created_at >= ((p.end_date - ($3::integer - 1))::timestamp AT TIME ZONE p.time_zone)
            AND s.created_at < ((p.end_date + 1)::timestamp AT TIME ZONE p.time_zone)
          GROUP BY day
        )
        SELECT to_char(p.end_date - n.days_ago, 'YYYY-MM-DD') AS date,
               COALESCE(t.revenue, 0)::text AS "revenueMinor", COALESCE(t.count, 0) AS "salesCount"
        FROM period p CROSS JOIN generate_series(0, $3::integer - 1) AS n(days_ago)
        LEFT JOIN totals t ON t.day = p.end_date - n.days_ago
        ORDER BY n.days_ago DESC
      `, params);
      const { rows: recent } = await client.query<SaleRow>(`
        SELECT s.id, s.number, s.total_minor AS "totalMinor", s.status, s.created_at AS "createdAt"
        FROM sales s JOIN businesses b ON b.id = s.business_id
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
      const { revenue, salesCount } = daily.reduce((memo, row) => ({
        revenue: memo.revenue + BigInt(row.revenueMinor), salesCount: memo.salesCount + row.salesCount,
      }), { revenue: 0n, salesCount: 0 });
      const count = BigInt(salesCount);
      const average = count ? (revenue + count / 2n) / count : 0n;
      return {
        metrics: { revenue: amountFromMinor(revenue), salesCount, averageSale: amountFromMinor(average),
          productsCount: inventory?.productsCount ?? 0, lowStockCount: inventory?.lowStockCount ?? 0 },
        dailySales: daily.map(({ revenueMinor, ...day }) => ({ ...day, revenue: amountFromMinor(revenueMinor) })),
        recentSales: recent.map(({ totalMinor, ...sale }) => ({ ...sale, total: amountFromMinor(totalMinor) })),
        lowStock: inventory?.lowStock ?? [],
      };
    });
  }
}
