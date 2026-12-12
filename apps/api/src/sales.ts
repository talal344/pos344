import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import type { Identity } from './auth.js';
import type { saleCreate, salePayment, salesQuery } from './contracts.js';
import { ApiError, conflict, missing } from './errors.js';
import { assertOfflineSale } from './offline-sync.js';
import { loadActivePromotions, pricePromotions } from './promotions.js';
import { effectiveStatus, type QuotationStatus } from './quotations.js';
import { asQuantity, lockTransactionKey, payloadHash, postJournal, roundPositiveQuotient } from './stock.js';
import { allocateRemoval, postAllocations } from './stock-trace.js';
import { amountFromMinor, assertLocation, audit, decimalToInteger, lockCheckoutPricing, WorkspaceService } from './workspace.js';

type SaleRow = { id: string; number: string; totalMinor: string; currency: string; status: string; createdAt: Date; customerId: string | null; customerName: string | null; returnId: string | null };
type ReceiptItem = { productId: string; name: string; sku: string; quantity: string; unitPriceMinor: string; totalMinor: string };
type ReceiptRow = SaleRow & { discountMinor: string; promotionDiscountMinor: string; taxMinor: string; taxRateBps: number };
type SaleInput = z.output<typeof saleCreate>;
const maxMinor = 9_223_372_036_854_775_807n;
type PaymentMethod = z.output<typeof salePayment>['method'];
type ReceiptPayment = { method: PaymentMethod; amount: string; reference?: string };
const tenderAccounts = { cash: '1000', card: '1010', bank_transfer: '1020', on_account: '1100' } satisfies Record<PaymentMethod, string>;
const tenderLabels = { cash: 'Cash', card: 'Card', bank_transfer: 'Bank transfer', on_account: 'On-account' } satisfies Record<PaymentMethod, string>;
const returnLookup = `SELECT r.id FROM sale_returns r WHERE (r.business_id, r.sale_id) = (sales.business_id, sales.id)
  ORDER BY r.created_at DESC, r.id DESC LIMIT 1`;
const saleColumns = `id, number, total_minor AS "totalMinor", currency,
  CASE WHEN EXISTS (SELECT 1 FROM sale_returns r WHERE (r.business_id, r.sale_id) = (sales.business_id, sales.id) AND r.closes_sale)
    THEN 'returned' WHEN EXISTS (${returnLookup}) THEN 'partially_returned' ELSE status END AS status, (${returnLookup}) AS "returnId",
  created_at AS "createdAt", customer_id AS "customerId", customer_name AS "customerName"`;

function asSale({ totalMinor, ...sale }: SaleRow) {
  return { ...sale, total: amountFromMinor(totalMinor) };
}

async function readSale(client: PoolClient, businessId: string, id: string) {
  const { rows: [sale] } = await client.query<ReceiptRow>(`
    SELECT ${saleColumns}, discount_minor AS "discountMinor", promotion_discount_minor AS "promotionDiscountMinor", tax_minor AS "taxMinor", tax_rate_bps AS "taxRateBps"
    FROM sales WHERE business_id = $1 AND id = $2
  `, [businessId, id]);
  if (!sale) missing('Sale not found.');
  const { rows: items } = await client.query<ReceiptItem>(`
    SELECT product_id AS "productId", product_name AS name, product_sku AS sku, quantity::text AS quantity,
      unit_price_minor AS "unitPriceMinor", total_minor AS "totalMinor"
    FROM sale_items WHERE business_id = $1 AND sale_id = $2 ORDER BY product_name, product_id
  `, [businessId, id]);
  const { rows } = await client.query<{ method: PaymentMethod; amount: string; reference: string | null }>(`
    SELECT method, amount_minor AS amount, reference FROM sale_payments WHERE business_id = $1 AND sale_id = $2
    ORDER BY method COLLATE "C", reference COLLATE "C"
  `, [businessId, id]);
  if (!rows.length) throw new Error('The sale has no payment.');
  const payments: ReceiptPayment[] = rows.map(({ method, amount, reference }) => ({
    method, amount: amountFromMinor(amount), ...(reference === null ? {} : { reference }),
  }));
  const { discountMinor, promotionDiscountMinor, taxMinor, taxRateBps, ...summary } = sale;
  const { rows: appliedPromotions } = await client.query<{ promotionId: string; name: string; discountMinor: string }>(`
    SELECT promotion_id AS "promotionId", promotion_name AS name, discount_minor AS "discountMinor"
    FROM sale_promotions WHERE business_id = $1 AND sale_id = $2 ORDER BY promotion_name, promotion_id
  `, [businessId, id]);
  const { rows: tracking } = await client.query<{ productId: string; kind: string; code: string; quantity: string; batch: string | null }>(`
    SELECT m.product_id AS "productId", t.kind, t.code, (-a.quantity_delta)::text AS quantity, t.batch_code AS batch
    FROM inventory_movements m JOIN stock_tag_movements a ON (a.business_id, a.movement_id) = (m.business_id, m.id)
    JOIN stock_tags t ON (t.business_id, t.product_id, t.id) = (a.business_id, a.product_id, a.tag_id)
    WHERE (m.business_id, m.sale_id) = ($1, $2) ORDER BY m.product_id, t.code, t.id
  `, [businessId, id]);
  const subtotal = BigInt(summary.totalMinor) - BigInt(taxMinor) + BigInt(discountMinor) + BigInt(promotionDiscountMinor);
  return { ...asSale(summary), subtotal: amountFromMinor(subtotal), discount: amountFromMinor(discountMinor),
    promotionDiscount: amountFromMinor(promotionDiscountMinor),
    promotions: appliedPromotions.map(({ discountMinor: applied, ...promotion }) => ({ ...promotion, discount: amountFromMinor(applied) })),
    tax: amountFromMinor(taxMinor), taxRateBps,
    items: items.map(({ unitPriceMinor, totalMinor, ...item }) => ({ ...item, unitPrice: amountFromMinor(unitPriceMinor), total: amountFromMinor(totalMinor) })),
    payments, ...(tracking.length ? { tracking } : {}), ...(payments.length === 1 ? { payment: payments[0] } : {}) };
}

async function prepareItem(client: PoolClient, businessId: string, warehouseId: string, item: SaleInput['items'][number],
  quotedPriceMinor?: bigint) {
  await lockTransactionKey(client, businessId, 'product', item.productId);
  const { rows: [product] } = await client.query<{ id: string; name: string; sku: string; status: string; price: string; categoryId: string | null }>(`
    SELECT id, name, sku, status, sale_price_minor AS price, category_id AS "categoryId" FROM products WHERE business_id = $1 AND id = $2
  `, [businessId, item.productId]);
  if (!product) missing('Product not found.');
  if (product.status !== 'active') conflict('ARCHIVED_PRODUCT', 'An archived product is in the sale.');
  // A converting quotation charges its quoted price even if the catalog
  // price moved after the quote; stock is still re-validated below.
  const price = quotedPriceMinor ?? BigInt(product.price);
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
  const allocations = await allocateRemoval(client, { businessId, warehouseId, productId: product.id }, units, available, true);
  return {
    id: product.id, name: product.name, sku: product.sku, categoryId: product.categoryId,
    quantity: item.quantity, quantityMilli: units, price,
    cost: roundPositiveQuotient(value * 1000n, available),
    total: roundPositiveQuotient(price * units, 1000n),
    costTotal: roundPositiveQuotient(value * units, available),
    allocations,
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
    const paymentInputs = 'payments' in input ? input.payments : [input.payment];
    const payments = paymentInputs.map((payment) => ({
      method: payment.method, amount: decimalToInteger(payment.amount, 2),
      reference: 'reference' in payment ? payment.reference : null,
    }));
    const tenderTotals = new Map<PaymentMethod, bigint>();
    for (const { method, amount } of payments) tenderTotals.set(method, (tenderTotals.get(method) ?? 0n) + amount);
    const paid = payments.reduce((sum, payment) => sum + payment.amount, 0n);
    const discount = decimalToInteger(input.discount ?? '0', 2);
    const expectedPromotion = decimalToInteger(input.promotionDiscount ?? '0', 2);
    const taxRateBps = input.taxRateBps ?? 0;
    const customerId = input.customerId?.toLowerCase();
    const restaurantOrder = input.restaurantOrder && { ...input.restaurantOrder, id: input.restaurantOrder.id.toLowerCase() };
    const quotationId = input.quotationId?.toLowerCase();
    const normalizedPayments = payments.map(({ method, amount, reference }) => ({ method, amount: amountFromMinor(amount), reference }));
    const [single] = normalizedPayments;
    // Keep the historical single-payment hash and make split retries independent of the order of their lines.
    const tender = normalizedPayments.length === 1 && single
      ? { payment: single.method === 'cash' ? single.amount : single }
      : { payments: normalizedPayments.map((payment) => JSON.stringify(payment)).sort() };
    const hash = payloadHash({ branchId, warehouseId, items, ...tender, ...(customerId ? { customerId } : {}),
      ...(discount > 0n ? { discount: amountFromMinor(discount) } : {}),
      ...(expectedPromotion > 0n ? { promotionDiscount: amountFromMinor(expectedPromotion) } : {}),
      ...(taxRateBps > 0 ? { taxRateBps } : {}),
      ...(restaurantOrder ? { restaurantOrder } : {}),
      ...(quotationId ? { quotationId } : {}) });
    return this.workspace.inBusiness(identity, businessId, 'sales.write', async (client, membership) => {
      await lockTransactionKey(client, businessId, 'sale', input.clientId);
      const { rows: [existing] } = await client.query<{ id: string; actorId: string; hash: string }>(`
        SELECT id, cashier_id AS "actorId", payload_hash AS hash FROM sales WHERE business_id = $1 AND client_id = $2
      `, [businessId, input.clientId]);
      if (existing) {
        if (existing.hash !== hash || existing.actorId !== identity.id) conflict('IDEMPOTENCY_CONFLICT', 'This sale ID already belongs to another command.');
        return readSale(client, businessId, existing.id);
      }
      if (restaurantOrder) {
        const order = await client.query(`
          SELECT id FROM restaurant_orders
          WHERE (business_id, branch_id, warehouse_id, id, version) = ($1,$2,$3,$4,$5) AND status = 'open'
        `, [businessId, branchId, warehouseId, restaurantOrder.id, restaurantOrder.version]);
        if (!order.rowCount) conflict('RESTAURANT_ORDER_CHANGED', 'This table order changed. Reopen it before checking out.');
      }
      await client.query('SELECT require_checkout_access($1, $2)', [businessId, Boolean(input.offline)]);
      await assertOfflineSale(client, businessId, input);
      if (discount > 0n && !membership.permissions.includes('sales.discount')) {
        throw new ApiError(403, 'PERMISSION_REQUIRED', 'Your role does not allow applying discounts.');
      }
      const { rows: disabledTenders } = await client.query<{ method: string }>(`
        SELECT method FROM business_payment_methods
        WHERE business_id = $1 AND NOT enabled AND method = ANY($2::text[])`,
      [businessId, [...tenderTotals.keys()]]);
      if (disabledTenders.length) {
        throw new ApiError(400, 'PAYMENT_METHOD_DISABLED',
          `This business does not accept ${disabledTenders.map(({ method }) => tenderLabels[method as PaymentMethod].toLowerCase()).join(' or ')} payments.`);
      }
      if (tenderTotals.has('on_account') && !membership.permissions.includes('accounting.write')) {
        throw new ApiError(403, 'PERMISSION_REQUIRED', 'Your role does not allow selling on customer accounts.');
      }
      await lockCheckoutPricing(client, businessId, 'shared');
      const { rows: [scope] } = await client.query<{ currency: string; prefix: string; taxRateBps: number }>(`
        SELECT b.currency, b.invoice_prefix AS prefix, b.tax_rate_bps AS "taxRateBps"
        FROM warehouses w JOIN businesses b ON b.id = w.business_id
        WHERE w.business_id = $1 AND w.branch_id = $2 AND w.id = $3
      `, [businessId, branchId, warehouseId]);
      if (!scope) missing('Warehouse not found in the selected branch.');
      if (taxRateBps !== scope.taxRateBps) conflict('TAX_RATE_CHANGED', 'The checkout tax rate changed. Review the current rate before recording a new sale.');
      // Quotation conversion: lock the quotation, require it accepted and
      // unexpired, and require the sale to match it exactly (branch,
      // warehouse, customer, discount, lines at quoted prices). The row
      // settles to converted with this sale below, in the same transaction,
      // so a quotation can never convert twice or half-convert.
      let quotedPrices: Map<string, bigint> | undefined;
      if (quotationId) {
        const { rows: [quotation] } = await client.query<{
          number: string; branchId: string; warehouseId: string; customerId: string;
          status: QuotationStatus; discountMinor: string; validUntil: string; today: string;
        }>(`
          SELECT q.number, q.branch_id AS "branchId", q.warehouse_id AS "warehouseId",
            q.customer_id AS "customerId", q.status, q.discount_minor AS "discountMinor",
            q.valid_until::text AS "validUntil",
            (now() AT TIME ZONE b.time_zone)::date::text AS today
          FROM quotations q JOIN businesses b ON b.id = q.business_id
          WHERE q.business_id = $1 AND q.id = $2 FOR UPDATE OF q
        `, [businessId, quotationId]);
        if (!quotation) missing('Quotation not found.');
        const status = effectiveStatus(quotation.status, quotation.validUntil, quotation.today);
        if (status !== 'accepted') {
          conflict('QUOTATION_NOT_ACCEPTED', status === 'expired'
            ? `Quotation ${quotation.number} has expired and cannot be converted.`
            : `Quotation ${quotation.number} is ${status}; only an accepted quotation can be converted.`);
        }
        if (quotation.branchId !== branchId || quotation.warehouseId !== warehouseId ||
            quotation.customerId !== customerId || BigInt(quotation.discountMinor) !== discount) {
          conflict('QUOTATION_CHANGED', 'This sale does not match the quotation. Reopen the quotation and convert it again.');
        }
        const { rows: quotedLines } = await client.query<{
          productId: string; quantity: string; unitPriceMinor: string; currentPriceMinor: string;
        }>(`
          SELECT i.product_id AS "productId", i.quantity::text AS quantity,
            i.unit_price_minor AS "unitPriceMinor", p.sale_price_minor AS "currentPriceMinor"
          FROM quotation_items i
          JOIN products p ON (p.business_id, p.id) = (i.business_id, i.product_id)
          WHERE i.business_id = $1 AND i.quotation_id = $2
        `, [businessId, quotationId]);
        quotedPrices = new Map(quotedLines.map((line) => [line.productId, BigInt(line.unitPriceMinor)]));
        const matches = quotedLines.length === items.length && items.every((item) => {
          const line = quotedLines.find(({ productId }) => productId === item.productId);
          return line !== undefined &&
            decimalToInteger(line.quantity, 3) === decimalToInteger(item.quantity, 3) &&
            BigInt(line.unitPriceMinor) === decimalToInteger(item.unitPrice, 2);
        });
        if (!matches) {
          conflict('QUOTATION_CHANGED', 'This sale does not match the quotation. Reopen the quotation and convert it again.');
        }
        if (quotedLines.some((line) => line.unitPriceMinor !== line.currentPriceMinor) &&
            !membership.permissions.includes('sales.discount')) {
          throw new ApiError(403, 'PERMISSION_REQUIRED',
            'Your role does not allow converting a quotation priced differently from the catalog.');
        }
        if (expectedPromotion > 0n) {
          conflict('PROMOTION_CHANGED', 'Promotions do not apply to a quotation conversion. Review the quoted total before recording payment.');
        }
      }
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
      try {
        await client.query('SELECT prepare_sale_recipe_stock($1,$2,$3,$4,$5,$6)', [businessId, warehouseId, input.clientId,
          items.map(({ productId }) => productId), items.map(({ quantity }) => quantity), Boolean(input.offline)]);
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (code === 'P0492') throw new ApiError(400, 'INVALID_RECIPE_QUANTITY', 'Sell recipe items in whole quantities.');
        if (code === 'P0493') conflict('INSUFFICIENT_INGREDIENT_STOCK', error instanceof Error ? error.message : 'There is insufficient ingredient stock.');
        if (code === 'P0494') conflict('RECIPE_CHECKOUT_ONLINE_REQUIRED', 'Recipe items require connected checkout.');
        throw error;
      }
      const lines: Array<Awaited<ReturnType<typeof prepareItem>>> = [];
      for (const item of items) {
        lines.push(await prepareItem(client, businessId, warehouseId, item, quotedPrices?.get(item.productId)));
      }
      const { subtotal, cost } = lines.reduce((sum, line) => ({ subtotal: sum.subtotal + line.total, cost: sum.cost + line.costTotal }), { subtotal: 0n, cost: 0n });
      if (discount > 0n && subtotal - discount <= 0n) throw new ApiError(400, 'INVALID_DISCOUNT', 'The discount must be smaller than the subtotal.');
      // Promotions never stack on a quotation: the quoted discount is the
      // whole concession, so the converted total is the quoted total (at the
      // current tax rate).
      const promotion = quotationId
        ? { totalMinor: 0n, applied: [] as Array<{ promotionId: string; name: string; discountMinor: bigint }> }
        : pricePromotions(
          lines.map((line) => ({ productId: line.id, categoryId: line.categoryId,
            quantityMilli: line.quantityMilli, unitPriceMinor: line.price, totalMinor: line.total })),
          await loadActivePromotions(client, businessId),
          { manualDiscountMinor: discount, now: new Date() });
      if (promotion.totalMinor !== expectedPromotion) {
        conflict('PROMOTION_CHANGED', 'The promotions for this sale changed. Review the current total before recording payment.');
      }
      const revenue = subtotal - discount - promotion.totalMinor;
      const tax = roundPositiveQuotient(revenue * BigInt(taxRateBps), 10_000n);
      const total = revenue + tax;
      if (subtotal > maxMinor || total > maxMinor || cost > maxMinor) throw new ApiError(400, 'SALE_LIMIT', 'This sale exceeds the supported amount.');
      if (total <= 0n || paid !== total) throw new ApiError(400, 'PAYMENT_MISMATCH', 'The payments must add up to the positive sale total.');
      const { rows: [counter] } = await client.query<{ number: string }>(`
        UPDATE sale_counters SET next_number = next_number + 1 WHERE business_id = $1 RETURNING next_number - 1 AS number
      `, [businessId]);
      if (!counter) throw new Error('The business has no sales counter.');
      const number = `${scope.prefix}-${counter.number.padStart(6, '0')}`;
      const { rows: [sale] } = await client.query<{ id: string }>(`
        INSERT INTO sales (business_id, branch_id, warehouse_id, cashier_id, client_id, payload_hash, sale_number, number, currency,
          total_minor, customer_id, customer_name, discount_minor, promotion_discount_minor, tax_rate_bps, tax_minor, restaurant_order_id, restaurant_order_version, quotation_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING id
      `, [businessId, branchId, warehouseId, identity.id, input.clientId, hash, counter.number, number, scope.currency,
        total.toString(), customerId ?? null, customerName, discount.toString(), promotion.totalMinor.toString(),
        taxRateBps, tax.toString(), restaurantOrder?.id ?? null, restaurantOrder?.version ?? null, quotationId ?? null]);
      if (!sale) throw new Error('The sale did not return an ID.');
      if (quotationId) {
        const settled = await client.query(`
          UPDATE quotations SET status = 'converted', sale_id = $3, updated_at = now()
          WHERE business_id = $1 AND id = $2 AND status = 'accepted'
        `, [businessId, quotationId, sale.id]);
        if (!settled.rowCount) conflict('QUOTATION_CHANGED', 'This quotation changed while converting. Reopen it and try again.');
        await audit(client, {
          businessId, actorId: identity.id, action: 'convert', entityType: 'quotation',
          entityId: quotationId, details: { saleId: sale.id, saleNumber: number },
        });
      }
      for (const applied of promotion.applied) {
        await client.query(`
          INSERT INTO sale_promotions (business_id, sale_id, promotion_id, promotion_name, discount_minor)
          VALUES ($1,$2,$3,$4,$5)
        `, [businessId, sale.id, applied.promotionId, applied.name, applied.discountMinor.toString()]);
      }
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
        const { rows: [movement] } = await client.query<{ id: string }>(`
          INSERT INTO inventory_movements (business_id, warehouse_id, product_id, movement_type, quantity_delta,
            unit_cost_minor, value_delta_minor, sale_id, created_by)
          VALUES ($1,$2,$3,'sale',-$4::numeric,$5,-$6::bigint,$7,$8) RETURNING id
        `, [businessId, warehouseId, line.id, line.quantity, line.cost.toString(), line.costTotal.toString(), sale.id, identity.id]);
        if (!movement) throw new Error('Sale stock movement did not return an ID.');
        await postAllocations(client, { businessId, warehouseId, productId: line.id }, movement.id, line.allocations, -1n);
      }
      const recorded = await client.query(`
        INSERT INTO sale_payments (business_id, sale_id, method, amount_minor, reference)
        SELECT $1, $2, method, amount, reference
        FROM unnest($3::text[], $4::bigint[], $5::text[]) AS tender(method, amount, reference)
        ON CONFLICT (business_id, method, reference) WHERE reference IS NOT NULL DO NOTHING
      `, [businessId, sale.id, payments.map(({ method }) => method),
        payments.map(({ amount }) => amount.toString()), payments.map(({ reference }) => reference)]);
      if (recorded.rowCount !== payments.length) conflict('PAYMENT_REFERENCE_USED', 'A payment reference is already recorded for its method.');
      const description = single && normalizedPayments.length === 1 ? tenderLabels[single.method] : 'Split payment';
      await postJournal(client, { businessId, actorId: identity.id, saleId: sale.id, description: `${description} sale ${number}` }, [
        ...Array.from(tenderTotals, ([method, debit]) => ({ code: tenderAccounts[method], debit, credit: 0n })),
        { code: '4000', debit: 0n, credit: revenue },
        ...(tax > 0n ? [{ code: '2100', debit: 0n, credit: tax }] : []),
        ...(cost > 0n ? [{ code: '5000', debit: cost, credit: 0n }, { code: '1200', debit: 0n, credit: cost }] : []),
      ]);
      await audit(client, { businessId, actorId: identity.id, action: 'complete', entityType: 'sale', entityId: sale.id });
      return readSale(client, businessId, sale.id);
    });
  }
}
