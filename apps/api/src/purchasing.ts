import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import type { Identity } from './auth.js';
import type { orderCreate, ordersQuery, supplierQuery, supplierUpdate, supplierWrite } from './inventory-contracts.js';
import { conflict, missing } from './errors.js';
import { asQuantity, lockTransactionKey, payloadHash } from './stock.js';
import { amountFromMinor, assertLocation, audit, decimalToInteger, WorkspaceService } from './workspace.js';

const supplierColumns = 'id, name, phone, email, address, tax_number AS "taxNumber", status, version';
type Supplier = { id: string; name: string; phone: string | null; email: string | null; address: string | null;
  taxNumber: string | null; status: 'active' | 'archived'; version: number };
type Order = { id: string; number: string; supplierId: string; supplierName: string; warehouseId: string; warehouseName: string;
  note: string; createdAt: Date; status: 'open' | 'partially_received' | 'received' | 'cancelled' };
type OrderLine = { productId: string; productName: string; quantity: string; received: string; cost: string };
const orderSummary = `
  SELECT po.id, po.number, po.supplier_id AS "supplierId", po.supplier_name AS "supplierName",
    po.warehouse_id AS "warehouseId", w.name AS "warehouseName", po.note, po.created_at AS "createdAt",
    CASE WHEN po.cancelled THEN 'cancelled'
         WHEN NOT EXISTS (
           SELECT 1 FROM purchase_order_lines l
           WHERE (l.business_id, l.order_id) = (po.business_id, po.id)
             AND l.quantity > COALESCE((
               SELECT sum(il.quantity_delta) FROM inventory_document_lines il
               JOIN inventory_documents d ON (d.business_id, d.id) = (il.business_id, il.document_id)
               WHERE (d.business_id, d.order_id, il.product_id) = (l.business_id, l.order_id, l.product_id)
             ), 0)
         ) THEN 'received'
         WHEN EXISTS (SELECT 1 FROM inventory_documents d WHERE (d.business_id, d.order_id) = (po.business_id, po.id))
         THEN 'partially_received' ELSE 'open' END AS status
  FROM purchase_orders po JOIN warehouses w ON (w.business_id, w.id) = (po.business_id, po.warehouse_id)
`;

export async function purchaseLines(client: PoolClient, businessId: string, orderId: string) {
  const { rows } = await client.query<OrderLine>(`
    SELECT l.product_id AS "productId", l.product_name AS "productName", l.quantity::text, l.unit_cost_minor AS cost,
      COALESCE((SELECT sum(il.quantity_delta) FROM inventory_document_lines il
        JOIN inventory_documents d ON (d.business_id, d.id) = (il.business_id, il.document_id)
        WHERE (d.business_id, d.order_id, il.product_id) = (l.business_id, l.order_id, l.product_id)), 0)::text AS received
    FROM purchase_order_lines l WHERE (l.business_id, l.order_id) = ($1, $2) ORDER BY l.product_name, l.product_id
  `, [businessId, orderId]);
  return rows;
}

async function readOrder(client: PoolClient, businessId: string, orderId: string) {
  const { rows: [order] } = await client.query<Order>(`${orderSummary} WHERE (po.business_id, po.id) = ($1, $2)`, [businessId, orderId]);
  if (!order) missing('Purchase order not found.');
  const items = (await purchaseLines(client, businessId, orderId)).map(({ cost, ...line }) => ({
    ...line, unitCost: amountFromMinor(cost),
    remaining: asQuantity(decimalToInteger(line.quantity, 3) - decimalToInteger(line.received, 3)),
  }));
  const { rows: receipts } = await client.query<{ id: string; number: string; createdAt: Date }>(`
    SELECT id, number, created_at AS "createdAt" FROM inventory_documents
    WHERE (business_id, order_id) = ($1, $2) ORDER BY created_at, id
  `, [businessId, orderId]);
  return { ...order, items, receipts };
}

@Injectable()
export class PurchasingService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  suppliers(identity: Identity, businessId: string, query: z.output<typeof supplierQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'purchases.read', async (client) => {
      const filter = "business_id = $1 AND ($2 = 'all' OR status = $2) AND strpos(lower(name), lower($3)) > 0";
      const args = [businessId, query.status, query.q];
      const { rows: [count] } = await client.query<{ total: number }>(`SELECT count(*)::int AS total FROM suppliers WHERE ${filter}`, args);
      const { rows: items } = await client.query<Supplier>(`SELECT ${supplierColumns} FROM suppliers WHERE ${filter} ORDER BY name, id LIMIT $4 OFFSET $5`,
        [...args, query.limit, (query.page - 1) * query.limit]);
      return { items, total: count?.total ?? 0, page: query.page, limit: query.limit };
    });
  }

  createSupplier(identity: Identity, businessId: string, input: z.output<typeof supplierWrite>) {
    return this.workspace.inBusiness(identity, businessId, 'purchases.write', async (client) => {
      const { rows: [supplier] } = await client.query<Supplier>(`
        INSERT INTO suppliers (business_id, created_by, name, email, phone, address, tax_number)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${supplierColumns}
      `, [businessId, identity.id, input.name, input.email ?? null, input.phone ?? null, input.address ?? null, input.taxNumber ?? null]);
      if (!supplier) throw new Error('Supplier creation did not return a record.');
      await audit(client, { businessId, actorId: identity.id, action: 'create', entityType: 'supplier', entityId: supplier.id });
      return supplier;
    });
  }

  updateSupplier(identity: Identity, businessId: string, supplierId: string, input: z.output<typeof supplierUpdate>) {
    return this.workspace.inBusiness(identity, businessId, 'purchases.write', async (client) => {
      await lockTransactionKey(client, businessId, 'supplier', supplierId);
      const { rows: [supplier] } = await client.query<Supplier>(`
        UPDATE suppliers SET name = $4, email = $5, phone = $6, address = $7, tax_number = $8, status = $9, version = version + 1
        WHERE (business_id, id, version) = ($1, $2, $3) RETURNING ${supplierColumns}
      `, [businessId, supplierId, input.version, input.name, input.email ?? null, input.phone ?? null,
        input.address ?? null, input.taxNumber ?? null, input.status]);
      if (!supplier) {
        const existing = await client.query('SELECT 1 FROM suppliers WHERE (business_id, id) = ($1, $2)', [businessId, supplierId]);
        if (!existing.rowCount) missing('Supplier not found.');
        conflict('STALE_VERSION', 'Supplier details changed. Reload before saving.');
      }
      await audit(client, { businessId, actorId: identity.id, action: 'update', entityType: 'supplier', entityId: supplier.id });
      return supplier;
    });
  }

  orders(identity: Identity, businessId: string, query: z.output<typeof ordersQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'purchases.read', async (client) => {
      const filter = "po.business_id = $1 AND (strpos(lower(po.number), lower($2)) > 0 OR strpos(lower(po.supplier_name), lower($2)) > 0)";
      const { rows: [count] } = await client.query<{ total: number }>(`SELECT count(*)::int AS total FROM purchase_orders po WHERE ${filter}`, [businessId, query.q]);
      const { rows: items } = await client.query<Order>(`${orderSummary} WHERE ${filter} ORDER BY po.created_at DESC, po.id DESC LIMIT $3 OFFSET $4`,
        [businessId, query.q, query.limit, (query.page - 1) * query.limit]);
      return { items, total: count?.total ?? 0, page: query.page, limit: query.limit };
    });
  }

  order(identity: Identity, businessId: string, orderId: string) {
    return this.workspace.inBusiness(identity, businessId, 'purchases.read', (client) => readOrder(client, businessId, orderId));
  }

  createOrder(identity: Identity, businessId: string, input: z.output<typeof orderCreate>) {
    const items = input.items.map((item) => ({ ...item, productId: item.productId.toLowerCase() })).sort((a, b) => a.productId.localeCompare(b.productId));
    const hash = payloadHash({ warehouseId: input.warehouseId, supplierId: input.supplierId, note: input.note, items });
    return this.workspace.inBusiness(identity, businessId, 'purchases.write', async (client) => {
      await lockTransactionKey(client, businessId, 'purchase-order', input.clientId);
      const { rows: [existing] } = await client.query<{ id: string; hash: string; actor: string }>(`
        SELECT id, payload_hash AS hash, created_by AS actor FROM purchase_orders WHERE (business_id, client_id) = ($1, $2)
      `, [businessId, input.clientId]);
      if (existing) {
        if (existing.hash !== hash || existing.actor !== identity.id) conflict('IDEMPOTENCY_CONFLICT', 'This purchase order ID already belongs to another command.');
        return readOrder(client, businessId, existing.id);
      }
      await assertLocation(client, businessId, 'warehouses', input.warehouseId);
      await lockTransactionKey(client, businessId, 'supplier', input.supplierId);
      const { rows: [supplier] } = await client.query<Pick<Supplier, 'name' | 'status'>>(`
        SELECT name, status FROM suppliers WHERE (business_id, id) = ($1, $2)
      `, [businessId, input.supplierId]);
      if (!supplier) missing('Supplier not found.');
      if (supplier.status !== 'active') conflict('SUPPLIER_ARCHIVED', 'Choose an active supplier for a new order.');
      const { rows: [order] } = await client.query<{ id: string }>(`
        INSERT INTO purchase_orders (business_id, supplier_id, supplier_name, warehouse_id, note, client_id, payload_hash, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id
      `, [businessId, input.supplierId, supplier.name, input.warehouseId, input.note, input.clientId, hash, identity.id]);
      if (!order) throw new Error('Purchase order creation did not return an ID.');
      for (const item of items) {
        await lockTransactionKey(client, businessId, 'product', item.productId);
        const inserted = await client.query(`
          INSERT INTO purchase_order_lines (business_id, order_id, product_id, product_name, quantity, unit_cost_minor)
          SELECT business_id, $2, id, name, $4, $5 FROM products WHERE (business_id, id) = ($1, $3) AND status = 'active'
        `, [businessId, order.id, item.productId, item.quantity, decimalToInteger(item.unitCost, 2).toString()]);
        if (!inserted.rowCount) conflict('PRODUCT_UNAVAILABLE', 'Choose active products for the purchase order.');
      }
      await audit(client, { businessId, actorId: identity.id, action: 'create', entityType: 'purchase_order', entityId: order.id });
      return readOrder(client, businessId, order.id);
    });
  }

  cancelOrder(identity: Identity, businessId: string, orderId: string) {
    return this.workspace.inBusiness(identity, businessId, 'purchases.write', async (client) => {
      const locked = await client.query('SELECT id FROM purchase_orders WHERE (business_id, id) = ($1, $2) FOR UPDATE', [businessId, orderId]);
      if (!locked.rowCount) missing('Purchase order not found.');
      const order = await readOrder(client, businessId, orderId);
      if (order.status === 'received') conflict('ORDER_RECEIVED', 'A fully received order cannot be cancelled.');
      if (order.status === 'cancelled') return order;
      await client.query('UPDATE purchase_orders SET cancelled = true WHERE (business_id, id) = ($1, $2)', [businessId, orderId]);
      await audit(client, { businessId, actorId: identity.id, action: 'cancel', entityType: 'purchase_order', entityId: orderId });
      return readOrder(client, businessId, orderId);
    });
  }
}
