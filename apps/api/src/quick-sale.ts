import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Identity } from './auth.js';
import { id } from './contracts.js';
import { warehouseSellableStock } from './products.js';
import { amountFromMinor, assertLocation, decimalToInteger, WorkspaceService } from './workspace.js';

// Quick Sale favorites (Retail v1 Tier 2). Favorites are derived from the
// branch's own recent sales — no favorites table, pinning, or migration:
// products sold most often in the last 90 days rank first, and any remaining
// grid slots fill from the active catalog so a new shop still gets a usable
// grid on day one. Completing a quick sale posts through the normal sale
// endpoint; this service only reads the grid.

export const quickSaleQuery = z.strictObject({
  branchId: id,
  warehouseId: id,
  limit: z.coerce.number().int().min(1).max(48).default(24),
});

export type QuickSaleCandidate = {
  id: string; name: string; sku: string; barcode: string | null; categoryId: string | null;
  priceMinor: string; sellableStock: string; recipeStock: string | null;
  saleLines: number; quantitySold: string; lastSoldAt: Date | null;
};

/** Rank frequent products: most sale lines, then quantity, then recency, then name. */
export function rankQuickSaleProducts<T extends QuickSaleCandidate>(rows: T[], limit: number): T[] {
  return [...rows].sort((a, b) =>
    b.saleLines - a.saleLines ||
    (decimalToInteger(b.quantitySold, 3) > decimalToInteger(a.quantitySold, 3) ? 1
      : decimalToInteger(b.quantitySold, 3) < decimalToInteger(a.quantitySold, 3) ? -1 : 0) ||
    (b.lastSoldAt?.getTime() ?? 0) - (a.lastSoldAt?.getTime() ?? 0) ||
    a.name.localeCompare(b.name) || a.id.localeCompare(b.id)).slice(0, limit);
}

const productColumns = `p.id, p.name, p.sku, p.barcode, p.category_id AS "categoryId", p.sale_price_minor AS "priceMinor",
  ${warehouseSellableStock} AS "sellableStock",
  restaurant_recipe_stock(p.business_id, $2, p.id)::text AS "recipeStock"`;

@Injectable()
export class QuickSaleService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  products(identity: Identity, businessId: string, query: z.output<typeof quickSaleQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'sales.write', async (client) => {
      const branchId = query.branchId.toLowerCase();
      const warehouseId = query.warehouseId.toLowerCase();
      await assertLocation(client, businessId, 'branches', branchId);
      await assertLocation(client, businessId, 'warehouses', warehouseId);
      const { rows: frequent } = await client.query<QuickSaleCandidate>(`
        SELECT ${productColumns}, count(*)::int AS "saleLines",
          sum(si.quantity)::text AS "quantitySold", max(s.created_at) AS "lastSoldAt"
        FROM sale_items si
        JOIN sales s ON (s.business_id, s.id) = (si.business_id, si.sale_id)
        JOIN products p ON (p.business_id, p.id) = (si.business_id, si.product_id)
        WHERE si.business_id = $1 AND s.branch_id = $3 AND p.status = 'active'
          AND s.created_at >= now() - interval '90 days'
        GROUP BY p.id
        ORDER BY count(*) DESC, sum(si.quantity) DESC, max(s.created_at) DESC, p.name, p.id
        LIMIT 200
      `, [businessId, warehouseId, branchId]);
      const ranked = rankQuickSaleProducts(frequent, query.limit);
      let fill: QuickSaleCandidate[] = [];
      if (ranked.length < query.limit) {
        const { rows } = await client.query<QuickSaleCandidate>(`
          SELECT ${productColumns}, 0 AS "saleLines", '0' AS "quantitySold", NULL AS "lastSoldAt"
          FROM products p
          WHERE p.business_id = $1 AND p.status = 'active' AND NOT (p.id = ANY($3::uuid[]))
          ORDER BY p.name, p.id
          LIMIT $4
        `, [businessId, warehouseId, ranked.map(({ id: productId }) => productId), query.limit - ranked.length]);
        fill = rows;
      }
      return {
        items: [...ranked, ...fill].map(({ priceMinor, sellableStock, recipeStock, saleLines, quantitySold, lastSoldAt, ...row }) => ({
          ...row,
          price: amountFromMinor(priceMinor),
          stock: recipeStock ?? sellableStock,
          sellableStock: recipeStock ?? sellableStock,
          ...(recipeStock != null ? { recipe: true } : {}),
          frequent: saleLines > 0,
          saleLines,
          quantitySold,
          lastSoldAt,
        })),
      };
    });
  }
}
