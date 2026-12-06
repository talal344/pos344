import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import type { Identity } from './auth.js';
import type { saleCreate, salesQuery } from './contracts.js';
import { ApiError, conflict, missing } from './errors.js';
import { asQuantity, lockTransactionKey, payloadHash, postJournal, roundPositiveQuotient } from './stock.js';
import { amountFromMinor, assertLocation, audit, decimalToInteger, WorkspaceService } from './workspace.js';

type SaleRow = { id: string; number: string; totalMinor: string; currency: string; status: string; createdAt: Date; customerId: string | null; customerName: string | null };
type ReceiptItem = { productId: string; name: string; sku: string; quantity: string; unitPriceMinor: string; totalMinor: string };
type SaleInput = z.output<typeof saleCreate>;
const saleColumns = `id, number, total_minor AS "totalMinor", currency, status, created_at AS "createdAt",
  customer_id AS "customerId", customer_name AS "customerName"`;

function asSale({ totalMinor, ...sale }: SaleRow) {
  return { ...sale, total: amountFromMinor(totalMinor) };
}

async function readSale(client: PoolClient, businessId: string, id: string) {
  const { rows: [sale] } = await client.query<SaleRow>(`SELECT ${saleColumns} FROM sales WHERE business_id = $1 AND id = $2`, [businessId, id]);
  if (!sale) missing('Sale not found.');
  const { rows: items } = await client.query<ReceiptItem>(`
    SELECT product_id AS "productId", product_name AS name, product_sku AS sku, quantity::text AS quantity,
      unit_price_minor AS "unitPriceMinor", total_minor AS "totalMinor"
    FROM sale_items WHERE business_id = $1 AND sale_id = $2 ORDER BY product_name, product_id
  `, [businessId, id]);
  const { rows: [payment] } = await client.query<{ method: 'cash'; amount: string }>(`
    SELECT method, amount_minor AS amount FROM sale_payments WHERE business_id = $1 AND sale_id = $2
  `, [businessId, id]);
  if (!payment) throw new Error('The sale has no payment.');
  return { ...asSale(sale), items: items.map(({ unitPriceMinor, totalMinor, ...item }) => ({ ...item, unitPrice: amountFromMinor(unitPriceMinor), total: amountFromMinor(totalMinor) })),
    payment: { method: payment.method, amount: amountFromMinor(payment.amount) } };
}

async function prepareItem(client: PoolClient, businessId: string, warehouseId: string, item: SaleInput['items'][number]) {
  await lockTransactionKey(client, businessId, 'product', item.productId);
  const { rows: [product] } = await client.query<{ id: string; name: string; sku: string; status: string; price: string }>(`
    SELECT id, name, sku, status, sale_price_minor AS price FROM products WHERE business_id = $1 AND id = $2
  `, [businessId, item.productId]);
  if (!product) missing('Product not found.');
  if (product.status !== 'active') conflict('ARCHIVED_PRODUCT', 'An archived product is in the sale.');
  const price = BigInt(product.price);
  if (price !== decimalToInteger(item.unitPrice, 2)) conflict('PRICE_CHANGED', `The price of ${product.name} changed.`);
  const { rows: [stock] } = await client.query<{ quantity: string; value: string }>(`
    SELECT quantity::text AS quantity, value_minor AS value FROM inventory_balances
    WHERE business_id = $1 AND warehouse_id = $2 AND product_id = $3 FOR UPDATE
  `, [businessId, warehouseId, product.id]);
  if (!stock) conflict('INSUFFICIENT_STOCK', `There is insufficient stock for ${product.name}.`);
  const units = decimalToInteger(item.quantity, 3);
  const available = decimalToInteger(stock.quantity, 3);
  if (units > available) conflict('INSUFFICIENT_STOCK', `There is insufficient stock for ${product.name}.`);
  const value = BigInt(stock.value);
  return {
    id: product.id, name: product.name, sku: product.sku, quantity: item.quantity, price,
    cost: roundPositiveQuotient(value * 1000n, available),
    total: roundPositiveQuotient(price * units, 1000n),
    costTotal: roundPositiveQuotient(value * units, available),
  };
}

@Injectable()
export class SalesService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  list(identity: Identity, businessId: string, query: z.output<typeof salesQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'sales.read', async (client, membership) => {
      if (query.customerId) {
        if (!membership.permissions.includes('customers.read')) throw new ApiError(403, 'PERMISSION_REQUIRED', 'Your role does not allow customer history.');
        const customer = await client.query('SELECT id FROM customers WHERE business_id = $1 AND id = $2', [businessId, query.customerId]);
        if (!customer.rowCount) missing('Customer not found.');
      }
      if (query.branchId) await assertLocation(client, businessId, 'branches', query.branchId);
      const params = [businessId, query.branchId ?? null, query.customerId ?? null];
      const filter = 'business_id = $1 AND ($2::uuid IS NULL OR branch_id = $2) AND ($3::uuid IS NULL OR customer_id = $3)';
      const { rows: [counts] } = await client.query<{ total: number }>(`SELECT count(*)::int AS total FROM sales WHERE ${filter}`, params);
      const { rows } = await client.query<SaleRow>(`
        SELECT ${saleColumns} FROM sales WHERE ${filter} ORDER BY created_at DESC, id DESC LIMIT $4 OFFSET $5
      `, [...params, query.limit, (query.page - 1) * query.limit]);
      return { items: rows.map(asSale), total: counts?.total ?? 0, page: query.page, limit: query.limit };
    });
  }

  get(identity: Identity, businessId: string, id: string) {
    return this.workspace.inBusiness(identity, businessId, 'sales.read', (client) => readSale(client, businessId, id));
  }

  create(identity: Identity, businessId: string, input: SaleInput) {
    const branchId = input.branchId.toLowerCase();
    const warehouseId = input.warehouseId.toLowerCase();
    const items = input.items.map((item) => ({ productId: item.productId.toLowerCase(),
      quantity: asQuantity(decimalToInteger(item.quantity, 3)), unitPrice: amountFromMinor(decimalToInteger(item.unitPrice, 2)) }))
      .sort((left, right) => left.productId.localeCompare(right.productId));
    const payment = decimalToInteger(input.payment.amount, 2);
    const customerId = input.customerId?.toLowerCase();
    // Keep the original walk-in hash so commands accepted before the migration can still be retried.
    const hash = payloadHash({ branchId, warehouseId, items, payment: amountFromMinor(payment), ...(customerId ? { customerId } : {}) });
    return this.workspace.inBusiness(identity, businessId, 'sales.write', async (client, membership) => {
      await lockTransactionKey(client, businessId, 'sale', input.clientId);
      const { rows: [existing] } = await client.query<{ id: string; actorId: string; hash: string }>(`
        SELECT id, cashier_id AS "actorId", payload_hash AS hash FROM sales WHERE business_id = $1 AND client_id = $2
      `, [businessId, input.clientId]);
      if (existing) {
        if (existing.hash !== hash || existing.actorId !== identity.id) conflict('IDEMPOTENCY_CONFLICT', 'This sale ID already belongs to another command.');
        return readSale(client, businessId, existing.id);
      }
      const { rows: [scope] } = await client.query<{ currency: string; prefix: string }>(`
        SELECT b.currency, b.invoice_prefix AS prefix FROM warehouses w JOIN businesses b ON b.id = w.business_id
        WHERE w.business_id = $1 AND w.branch_id = $2 AND w.id = $3
      `, [businessId, branchId, warehouseId]);
      if (!scope) missing('Warehouse not found in the selected branch.');
      let customerName: string | null = null;
      if (customerId) {
        if (!membership.permissions.includes('customers.read')) throw new ApiError(403, 'PERMISSION_REQUIRED', 'Your role does not allow selecting customers.');
        await lockTransactionKey(client, businessId, 'customer', customerId);
        const { rows: [customer] } = await client.query<{ name: string; status: string }>(
          'SELECT name, status FROM customers WHERE business_id = $1 AND id = $2', [businessId, customerId]);
        if (!customer) missing('Customer not found.');
        if (customer.status !== 'active') conflict('ARCHIVED_CUSTOMER', 'The selected customer is archived.');
        customerName = customer.name;
      }
      const lines: Array<Awaited<ReturnType<typeof prepareItem>>> = [];
      for (const item of items) lines.push(await prepareItem(client, businessId, warehouseId, item));
      const { total, cost } = lines.reduce((sum, line) => ({ total: sum.total + line.total, cost: sum.cost + line.costTotal }), { total: 0n, cost: 0n });
      if (total <= 0n || payment !== total) throw new ApiError(400, 'PAYMENT_MISMATCH', 'The cash payment must equal the positive sale total.');
      const { rows: [counter] } = await client.query<{ number: string }>(`
        UPDATE sale_counters SET next_number = next_number + 1 WHERE business_id = $1 RETURNING next_number - 1 AS number
      `, [businessId]);
      if (!counter) throw new Error('The business has no sales counter.');
      const number = `${scope.prefix}-${counter.number.padStart(6, '0')}`;
      const { rows: [sale] } = await client.query<{ id: string }>(`
        INSERT INTO sales (business_id, branch_id, warehouse_id, cashier_id, client_id, payload_hash, sale_number, number, currency, total_minor, customer_id, customer_name)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id
      `, [businessId, branchId, warehouseId, identity.id, input.clientId, hash, counter.number, number, scope.currency, total.toString(), customerId ?? null, customerName]);
      if (!sale) throw new Error('The sale did not return an ID.');
      for (const line of lines) {
        const { rowCount } = await client.query(`
          UPDATE inventory_balances SET quantity = quantity - $4::numeric, value_minor = value_minor - $5::bigint, updated_at = now()
          WHERE business_id = $1 AND warehouse_id = $2 AND product_id = $3
        `, [businessId, warehouseId, line.id, line.quantity, line.costTotal.toString()]);
        if (!rowCount) throw new Error('The sale could not update inventory.');
        await client.query(`
          INSERT INTO sale_items (business_id, sale_id, product_id, product_name, product_sku, quantity, unit_price_minor, unit_cost_minor, total_minor, cost_total_minor)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        `, [businessId, sale.id, line.id, line.name, line.sku, line.quantity, line.price.toString(), line.cost.toString(), line.total.toString(), line.costTotal.toString()]);
        await client.query(`
          INSERT INTO inventory_movements (business_id, warehouse_id, product_id, movement_type, quantity_delta,
            unit_cost_minor, value_delta_minor, sale_id, created_by)
          VALUES ($1,$2,$3,'sale',-$4::numeric,$5,-$6::bigint,$7,$8)
        `, [businessId, warehouseId, line.id, line.quantity, line.cost.toString(), line.costTotal.toString(), sale.id, identity.id]);
      }
      await client.query(`INSERT INTO sale_payments (business_id, sale_id, method, amount_minor) VALUES ($1,$2,'cash',$3)`, [businessId, sale.id, payment.toString()]);
      await postJournal(client, { businessId, actorId: identity.id, saleId: sale.id, description: `Cash sale ${number}` }, [
        { code: '1000', debit: total, credit: 0n }, { code: '4000', debit: 0n, credit: total },
        ...(cost > 0n ? [{ code: '5000', debit: cost, credit: 0n }, { code: '1200', debit: 0n, credit: cost }] : []),
      ]);
      await audit(client, { businessId, actorId: identity.id, action: 'complete', entityType: 'sale', entityId: sale.id });
      return readSale(client, businessId, sale.id);
    });
  }
}
