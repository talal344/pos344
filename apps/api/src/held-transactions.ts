import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Identity } from './auth.js';
import { amount, id, positiveQuantity } from './contracts.js';
import { ApiError, missing } from './errors.js';
import { warehouseSellableStock } from './products.js';
import { amountFromMinor, assertLocation, audit, decimalToInteger, WorkspaceService } from './workspace.js';

// Held transactions (park/resume sale, Retail v1 Tier 2). A held cart is a
// branch-scoped server draft: any cashier with sales.write at that branch can
// resume or delete it, including from another counter. Holding posts nothing
// (no stock, journal, or report effect) and stores no prices, so resuming
// re-reads current price/stock and completes through the normal sale path.

export const heldTransactionCreate = z.strictObject({
  branchId: id,
  warehouseId: id,
  customerId: id.optional(),
  label: z.string().trim().min(1).max(120).optional(),
  discount: amount.optional(),
  items: z.array(z.strictObject({ productId: id, quantity: positiveQuantity })).min(1).max(100),
}).refine(({ items }) => new Set(items.map(({ productId }) => productId.toLowerCase())).size === items.length,
  'Choose each product once.');

export const heldTransactionQuery = z.strictObject({ branchId: id });

type HeldRow = {
  id: string; branchId: string; warehouseId: string; customerId: string | null;
  customerName: string | null; label: string | null; discount: string;
  createdBy: string; createdAt: Date; itemCount: number; totalQuantity: string;
};

const heldColumns = `h.id, h.branch_id AS "branchId", h.warehouse_id AS "warehouseId",
  h.customer_id AS "customerId", c.name AS "customerName", h.label, h.discount::text AS discount,
  h.created_by AS "createdBy", h.created_at AS "createdAt",
  (SELECT count(*)::int FROM held_transaction_items i
    WHERE (i.business_id, i.held_transaction_id) = (h.business_id, h.id)) AS "itemCount",
  COALESCE((SELECT sum(i.quantity) FROM held_transaction_items i
    WHERE (i.business_id, i.held_transaction_id) = (h.business_id, h.id)), 0)::text AS "totalQuantity"`;

@Injectable()
export class HeldTransactionService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  create(identity: Identity, businessId: string, input: z.output<typeof heldTransactionCreate>) {
    return this.workspace.inBusiness(identity, businessId, 'sales.write', async (client, membership) => {
      const branchId = input.branchId.toLowerCase();
      const warehouseId = input.warehouseId.toLowerCase();
      await assertLocation(client, businessId, 'branches', branchId);
      await assertLocation(client, businessId, 'warehouses', warehouseId);
      const discount = input.discount ?? '0';
      if (decimalToInteger(discount, 2) > 0n && !membership.permissions.includes('sales.discount')) {
        throw new ApiError(403, 'PERMISSION_REQUIRED', 'Your role does not allow applying discounts.');
      }
      if (input.customerId) {
        if (!membership.permissions.includes('customers.read')) {
          throw new ApiError(403, 'PERMISSION_REQUIRED', 'Your role does not allow selecting customers.');
        }
        const { rowCount } = await client.query(
          `SELECT 1 FROM customers WHERE business_id = $1 AND id = $2 AND status = 'active'`,
          [businessId, input.customerId.toLowerCase()]);
        if (!rowCount) missing('Customer not found.');
      }
      const productIds = input.items.map(({ productId }) => productId.toLowerCase());
      const { rows: products } = await client.query<{ id: string }>(
        `SELECT id FROM products WHERE business_id = $1 AND status = 'active' AND id = ANY($2::uuid[])`,
        [businessId, productIds]);
      if (products.length !== productIds.length) {
        throw new ApiError(422, 'PRODUCT_UNAVAILABLE', 'A product in this cart is no longer available.');
      }
      const { rows: [held] } = await client.query<HeldRow>(`
        INSERT INTO held_transactions (business_id, branch_id, warehouse_id, customer_id, label, discount, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, branch_id AS "branchId", warehouse_id AS "warehouseId", customer_id AS "customerId",
          NULL AS "customerName", label, discount::text AS discount, created_by AS "createdBy",
          created_at AS "createdAt", $8::int AS "itemCount", $9::text AS "totalQuantity"
      `, [businessId, branchId, warehouseId, input.customerId?.toLowerCase() ?? null,
        input.label ?? null, discount, identity.id, input.items.length,
        (() => { const milli = input.items.reduce((sum, { quantity }) => sum + decimalToInteger(quantity, 3), 0n);
          return `${milli / 1000n}.${String(milli % 1000n).padStart(3, '0')}`; })()]);
      if (!held) throw new Error('Held transaction was not created.');
      for (const item of input.items) {
        await client.query(
          `INSERT INTO held_transaction_items (business_id, held_transaction_id, product_id, quantity)
           VALUES ($1, $2, $3, $4)`,
          [businessId, held.id, item.productId.toLowerCase(), item.quantity]);
      }
      await audit(client, {
        businessId, actorId: identity.id, action: 'hold', entityType: 'held_transaction', entityId: held.id,
        details: { branchId, itemCount: input.items.length, ...(input.label ? { label: input.label } : {}) },
      });
      return held;
    });
  }

  list(identity: Identity, businessId: string, query: z.output<typeof heldTransactionQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'sales.write', async (client) => {
      const { rows } = await client.query<HeldRow>(`
        SELECT ${heldColumns} FROM held_transactions h
        LEFT JOIN customers c ON (c.business_id, c.id) = (h.business_id, h.customer_id)
        WHERE h.business_id = $1 AND h.branch_id = $2
        ORDER BY h.created_at DESC, h.id DESC LIMIT 100
      `, [businessId, query.branchId.toLowerCase()]);
      return { items: rows };
    });
  }

  // Resume payload: current price and sellable stock per line, so the checkout
  // re-validates exactly like a fresh cart. Archived products are reported
  // with status so the cashier can remove them before completing the sale.
  get(identity: Identity, businessId: string, heldId: string) {
    return this.workspace.inBusiness(identity, businessId, 'sales.write', async (client) => {
      const { rows: [held] } = await client.query<HeldRow>(`
        SELECT ${heldColumns} FROM held_transactions h
        LEFT JOIN customers c ON (c.business_id, c.id) = (h.business_id, h.customer_id)
        WHERE h.business_id = $1 AND h.id = $2
      `, [businessId, heldId.toLowerCase()]);
      if (!held) missing('Held transaction not found.');
      const { rows: items } = await client.query<{
        productId: string; name: string; sku: string; barcode: string | null; categoryId: string | null;
        priceMinor: string; quantity: string; sellableStock: string; status: string;
      }>(`
        SELECT p.id AS "productId", p.name, p.sku, p.barcode, p.category_id AS "categoryId", p.sale_price_minor AS "priceMinor",
          i.quantity::text AS quantity, ${warehouseSellableStock} AS "sellableStock", p.status
        FROM held_transaction_items i
        JOIN products p ON (p.business_id, p.id) = (i.business_id, i.product_id)
        WHERE i.business_id = $1 AND i.held_transaction_id = $3
        ORDER BY p.name, p.id
      `, [businessId, held.warehouseId, held.id]);
      return {
        ...held,
        items: items.map(({ priceMinor, sellableStock, ...item }) => ({
          ...item, price: amountFromMinor(priceMinor), stock: sellableStock, sellableStock,
        })),
      };
    });
  }

  remove(identity: Identity, businessId: string, heldId: string) {
    return this.workspace.inBusiness(identity, businessId, 'sales.write', async (client) => {
      const { rowCount } = await client.query(
        `DELETE FROM held_transactions WHERE business_id = $1 AND id = $2`,
        [businessId, heldId.toLowerCase()]);
      if (!rowCount) missing('Held transaction not found.');
      await audit(client, {
        businessId, actorId: identity.id, action: 'delete', entityType: 'held_transaction',
        entityId: heldId.toLowerCase(),
      });
      return { deleted: true };
    });
  }
}
