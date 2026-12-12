import { Body, Controller, Delete, Get, Inject, Injectable, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { amount, id, page, limit, positiveQuantity } from './contracts.js';
import { describeBody } from './controllers.js';
import { ApiError, conflict, missing, parse } from './errors.js';
import { warehouseSellableStock } from './products.js';
import { roundPositiveQuotient } from './stock.js';
import { amountFromMinor, assertLocation, audit, decimalToInteger, WorkspaceService } from './workspace.js';

// Quotations (sales documents, Retail v1 Tier 2). A quotation is a priced
// offer to one customer with a validity date; it posts nothing until an
// accepted, unexpired quotation converts through the normal sale path (the
// sale command carries quotationId and SalesService settles it atomically).
// Quoted unit prices are honored at conversion even if the catalog price
// moved, so a price below/above catalog -- like a manual discount -- needs
// sales.discount to quote. Promotions never apply to a conversion; the
// quoted discount is the whole concession. "Expired" is derived from
// valid_until against the business-local day, never stored.

export type QuotationStatus = 'draft' | 'sent' | 'accepted' | 'converted' | 'cancelled';
export type EffectiveQuotationStatus = QuotationStatus | 'expired';

const openStatuses: readonly QuotationStatus[] = ['draft', 'sent', 'accepted'];

// Status transitions a user can request. Conversion is not one of them: it
// only happens inside the sale transaction.
export const quotationTransitions: Record<QuotationStatus, readonly QuotationStatus[]> = {
  draft: ['sent', 'accepted', 'cancelled'],
  sent: ['accepted', 'cancelled'],
  accepted: ['cancelled'],
  converted: [],
  cancelled: [],
};

export function effectiveStatus(status: QuotationStatus, validUntil: string, today: string): EffectiveQuotationStatus {
  return openStatuses.includes(status) && validUntil < today ? 'expired' : status;
}

export function canTransition(from: QuotationStatus, to: QuotationStatus, validUntil: string, today: string): boolean {
  if (!quotationTransitions[from].includes(to)) return false;
  // An expired quotation can only be cancelled (or revived by editing the
  // validity date while draft/sent); it cannot be sent or accepted.
  if (effectiveStatus(from, validUntil, today) === 'expired' && to !== 'cancelled') return false;
  return true;
}

export type QuotationLine = { quantityMilli: bigint; unitPriceMinor: bigint };
export type QuotationTotals = { subtotalMinor: bigint; discountMinor: bigint; taxMinor: bigint; totalMinor: bigint };

// Exact minor-unit pricing, mirroring the sale path: line totals round half
// up per line, tax rounds half up on the discounted revenue.
export function priceQuotation(lines: readonly QuotationLine[], discountMinor: bigint, taxRateBps: number): QuotationTotals {
  const subtotalMinor = lines.reduce(
    (sum, line) => sum + roundPositiveQuotient(line.unitPriceMinor * line.quantityMilli, 1000n), 0n);
  const revenue = subtotalMinor - discountMinor;
  const taxMinor = revenue > 0n ? roundPositiveQuotient(revenue * BigInt(taxRateBps), 10_000n) : 0n;
  return { subtotalMinor, discountMinor, taxMinor, totalMinor: revenue + taxMinor };
}

const quotationItems = z.array(z.strictObject({
  productId: id, quantity: positiveQuantity, unitPrice: amount,
})).min(1).max(100).refine(
  (items) => new Set(items.map(({ productId }) => productId.toLowerCase())).size === items.length,
  'Choose each product once.');

const quotationFields = {
  customerId: id,
  validUntil: z.iso.date(),
  notes: z.string().trim().min(1).max(2000).nullable().optional(),
  discount: amount.optional(),
  items: quotationItems,
};

export const quotationCreate = z.strictObject({
  branchId: id, warehouseId: id, ...quotationFields,
});

export const quotationUpdate = z.strictObject({ ...quotationFields });

export const quotationStatusUpdate = z.strictObject({
  status: z.enum(['sent', 'accepted', 'cancelled']),
});

export const quotationQuery = z.strictObject({
  page, limit,
  branchId: id.optional(),
  customerId: id.optional(),
  status: z.enum(['draft', 'sent', 'accepted', 'converted', 'cancelled', 'expired']).optional(),
});

type QuotationRow = {
  id: string; number: string; branchId: string; warehouseId: string;
  customerId: string; customerName: string; status: QuotationStatus;
  currency: string; discountMinor: string; taxRateBps: number;
  validUntil: string; notes: string | null; saleId: string | null;
  saleNumber: string | null; createdBy: string; createdAt: Date; updatedAt: Date;
  itemCount: number; subtotalMinor: string; today: string;
};

const quotationColumns = `q.id, q.number, q.branch_id AS "branchId", q.warehouse_id AS "warehouseId",
  q.customer_id AS "customerId", q.customer_name AS "customerName", q.status, q.currency,
  q.discount_minor AS "discountMinor", q.tax_rate_bps AS "taxRateBps",
  q.valid_until::text AS "validUntil", q.notes, q.sale_id AS "saleId",
  s.number AS "saleNumber", q.created_by AS "createdBy",
  q.created_at AS "createdAt", q.updated_at AS "updatedAt",
  (SELECT count(*)::int FROM quotation_items i
    WHERE (i.business_id, i.quotation_id) = (q.business_id, q.id)) AS "itemCount",
  COALESCE((SELECT sum(i.total_minor) FROM quotation_items i
    WHERE (i.business_id, i.quotation_id) = (q.business_id, q.id)), 0) AS "subtotalMinor",
  (now() AT TIME ZONE b.time_zone)::date::text AS today`;

const quotationFrom = `FROM quotations q
  JOIN businesses b ON b.id = q.business_id
  LEFT JOIN sales s ON (s.business_id, s.id) = (q.business_id, q.sale_id)`;

function asQuotation({ discountMinor, subtotalMinor, today, ...row }: QuotationRow) {
  const totals = priceQuotation(
    [{ quantityMilli: 1000n, unitPriceMinor: BigInt(subtotalMinor) }],
    BigInt(discountMinor), row.taxRateBps);
  return {
    ...row,
    status: effectiveStatus(row.status, row.validUntil, today),
    subtotal: amountFromMinor(totals.subtotalMinor),
    discount: amountFromMinor(totals.discountMinor),
    tax: amountFromMinor(totals.taxMinor),
    total: amountFromMinor(totals.totalMinor),
  };
}

type QuotationInput = z.output<typeof quotationCreate> | z.output<typeof quotationUpdate>;

@Injectable()
export class QuotationService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  // Validates customer/products/prices and returns the snapshot lines. A
  // quoted price that differs from the catalog, or any manual discount,
  // requires sales.discount -- the same gate as discounting at the till.
  private async prepare(client: PoolClient, businessId: string, permissions: string[], input: QuotationInput) {
    if (!permissions.includes('customers.read')) {
      throw new ApiError(403, 'PERMISSION_REQUIRED', 'Your role does not allow selecting customers.');
    }
    const { rows: [customer] } = await client.query<{ name: string; status: string }>(
      'SELECT name, status FROM customers WHERE business_id = $1 AND id = $2',
      [businessId, input.customerId.toLowerCase()]);
    if (!customer) missing('Customer not found.');
    if (customer.status !== 'active') conflict('ARCHIVED_CUSTOMER', 'The selected customer is archived.');
    const productIds = input.items.map(({ productId }) => productId.toLowerCase());
    const { rows: products } = await client.query<{
      id: string; name: string; sku: string; status: string; priceMinor: string;
    }>(`SELECT id, name, sku, status, sale_price_minor AS "priceMinor" FROM products
        WHERE business_id = $1 AND id = ANY($2::uuid[])`, [businessId, productIds]);
    if (products.length !== productIds.length) missing('Product not found.');
    const byId = new Map(products.map((product) => [product.id, product]));
    const discountMinor = decimalToInteger(input.discount ?? '0', 2);
    let concession = discountMinor > 0n;
    const lines = input.items.map((item) => {
      const product = byId.get(item.productId.toLowerCase());
      if (!product) missing('Product not found.');
      if (product.status !== 'active') {
        throw new ApiError(422, 'PRODUCT_UNAVAILABLE', `${product.name} is archived and cannot be quoted.`);
      }
      const unitPriceMinor = decimalToInteger(item.unitPrice, 2);
      if (unitPriceMinor !== BigInt(product.priceMinor)) concession = true;
      const quantityMilli = decimalToInteger(item.quantity, 3);
      return {
        productId: product.id, name: product.name, sku: product.sku,
        quantity: item.quantity, quantityMilli, unitPriceMinor,
        totalMinor: roundPositiveQuotient(unitPriceMinor * quantityMilli, 1000n),
      };
    });
    if (concession && !permissions.includes('sales.discount')) {
      throw new ApiError(403, 'PERMISSION_REQUIRED',
        'Your role does not allow quoting prices or discounts different from the catalog.');
    }
    const subtotalMinor = lines.reduce((sum, line) => sum + line.totalMinor, 0n);
    if (subtotalMinor <= 0n || discountMinor >= subtotalMinor) {
      throw new ApiError(400, 'INVALID_DISCOUNT',
        'The quotation total must be positive and the discount smaller than the subtotal.');
    }
    return { lines, discountMinor, customerName: customer.name };
  }

  private async insertItems(client: PoolClient, businessId: string, quotationId: string,
    lines: Awaited<ReturnType<QuotationService['prepare']>>['lines']) {
    for (const line of lines) {
      await client.query(`
        INSERT INTO quotation_items (business_id, quotation_id, product_id, product_name,
          product_sku, quantity, unit_price_minor, total_minor)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      `, [businessId, quotationId, line.productId, line.name, line.sku, line.quantity,
        line.unitPriceMinor.toString(), line.totalMinor.toString()]);
    }
  }

  private async read(client: PoolClient, businessId: string, quotationId: string) {
    const { rows: [quotation] } = await client.query<QuotationRow>(`
      SELECT ${quotationColumns} ${quotationFrom}
      WHERE q.business_id = $1 AND q.id = $2
    `, [businessId, quotationId]);
    if (!quotation) missing('Quotation not found.');
    return quotation;
  }

  private async detail(client: PoolClient, businessId: string, quotationId: string) {
    const quotation = await this.read(client, businessId, quotationId);
    const { rows: items } = await client.query<{
      productId: string; name: string; sku: string; barcode: string | null;
      categoryId: string | null; quantity: string; unitPriceMinor: string;
      totalMinor: string; currentPriceMinor: string; sellableStock: string; status: string;
    }>(`
      SELECT i.product_id AS "productId", i.product_name AS name, i.product_sku AS sku,
        p.barcode, p.category_id AS "categoryId", i.quantity::text AS quantity,
        i.unit_price_minor AS "unitPriceMinor", i.total_minor AS "totalMinor",
        p.sale_price_minor AS "currentPriceMinor",
        ${warehouseSellableStock} AS "sellableStock", p.status
      FROM quotation_items i
      JOIN products p ON (p.business_id, p.id) = (i.business_id, i.product_id)
      WHERE i.business_id = $1 AND i.quotation_id = $3
      ORDER BY i.product_name, i.product_id
    `, [businessId, quotation.warehouseId, quotation.id]);
    return {
      ...asQuotation(quotation),
      items: items.map(({ unitPriceMinor, totalMinor, currentPriceMinor, ...item }) => ({
        ...item,
        unitPrice: amountFromMinor(unitPriceMinor),
        total: amountFromMinor(totalMinor),
        currentPrice: amountFromMinor(currentPriceMinor),
        stock: item.sellableStock,
      })),
    };
  }

  create(identity: Identity, businessId: string, input: z.output<typeof quotationCreate>) {
    return this.workspace.inBusiness(identity, businessId, 'sales.write', async (client, membership) => {
      const branchId = input.branchId.toLowerCase();
      const warehouseId = input.warehouseId.toLowerCase();
      await assertLocation(client, businessId, 'branches', branchId);
      const { rows: [scope] } = await client.query<{ currency: string; taxRateBps: number; today: string }>(`
        SELECT b.currency, b.tax_rate_bps AS "taxRateBps",
          (now() AT TIME ZONE b.time_zone)::date::text AS today
        FROM warehouses w JOIN businesses b ON b.id = w.business_id
        WHERE w.business_id = $1 AND w.branch_id = $2 AND w.id = $3
      `, [businessId, branchId, warehouseId]);
      if (!scope) missing('Warehouse not found in the selected branch.');
      if (input.validUntil < scope.today) {
        throw new ApiError(400, 'INVALID_VALIDITY', 'The validity date cannot be in the past.');
      }
      const { lines, discountMinor, customerName } = await this.prepare(client, businessId, membership.permissions, input);
      const { rows: [counter] } = await client.query<{ number: string }>(`
        INSERT INTO quotation_counters (business_id, next_number) VALUES ($1, 2)
        ON CONFLICT (business_id) DO UPDATE SET next_number = quotation_counters.next_number + 1
        RETURNING next_number - 1 AS number
      `, [businessId]);
      if (!counter) throw new Error('The quotation counter did not return a number.');
      const number = `QT-${counter.number.padStart(6, '0')}`;
      const { rows: [created] } = await client.query<{ id: string }>(`
        INSERT INTO quotations (business_id, branch_id, warehouse_id, customer_id, customer_name,
          quotation_number, number, currency, discount_minor, tax_rate_bps, valid_until, notes, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id
      `, [businessId, branchId, warehouseId, input.customerId.toLowerCase(), customerName, counter.number, number,
        scope.currency, discountMinor.toString(), scope.taxRateBps, input.validUntil,
        input.notes ?? null, identity.id]);
      if (!created) throw new Error('The quotation was not created.');
      await this.insertItems(client, businessId, created.id, lines);
      await audit(client, {
        businessId, actorId: identity.id, action: 'create', entityType: 'quotation',
        entityId: created.id, details: { number, itemCount: lines.length },
      });
      return this.detail(client, businessId, created.id);
    });
  }

  list(identity: Identity, businessId: string, query: z.output<typeof quotationQuery>) {
    return this.workspace.inBusiness(identity, businessId, ['sales.read', 'sales.write'], async (client) => {
      if (query.branchId) await assertLocation(client, businessId, 'branches', query.branchId.toLowerCase());
      const params = [businessId, query.branchId?.toLowerCase() ?? null,
        query.customerId?.toLowerCase() ?? null, query.status ?? null];
      // The status filter matches the effective status, so "expired" selects
      // open quotations past their validity date.
      const filter = `q.business_id = $1
        AND ($2::uuid IS NULL OR q.branch_id = $2)
        AND ($3::uuid IS NULL OR q.customer_id = $3)
        AND ($4::text IS NULL OR CASE
          WHEN q.status IN ('draft', 'sent', 'accepted')
            AND q.valid_until < (now() AT TIME ZONE b.time_zone)::date THEN 'expired'
          ELSE q.status END = $4)`;
      const { rows: [counts] } = await client.query<{ total: number }>(
        `SELECT count(*)::int AS total ${quotationFrom} WHERE ${filter}`, params);
      const { rows } = await client.query<QuotationRow>(`
        SELECT ${quotationColumns} ${quotationFrom} WHERE ${filter}
        ORDER BY q.created_at DESC, q.id DESC LIMIT $5 OFFSET $6
      `, [...params, query.limit, (query.page - 1) * query.limit]);
      return { items: rows.map(asQuotation), total: counts?.total ?? 0, page: query.page, limit: query.limit };
    });
  }

  get(identity: Identity, businessId: string, quotationId: string) {
    return this.workspace.inBusiness(identity, businessId, ['sales.read', 'sales.write'],
      (client) => this.detail(client, businessId, quotationId.toLowerCase()));
  }

  update(identity: Identity, businessId: string, quotationId: string, input: z.output<typeof quotationUpdate>) {
    return this.workspace.inBusiness(identity, businessId, 'sales.write', async (client, membership) => {
      const id = quotationId.toLowerCase();
      const { rows: [existing] } = await client.query<{ status: QuotationStatus; today: string }>(`
        SELECT q.status, (now() AT TIME ZONE b.time_zone)::date::text AS today
        FROM quotations q JOIN businesses b ON b.id = q.business_id
        WHERE q.business_id = $1 AND q.id = $2 FOR UPDATE OF q
      `, [businessId, id]);
      if (!existing) missing('Quotation not found.');
      if (existing.status !== 'draft' && existing.status !== 'sent') {
        conflict('QUOTATION_LOCKED', 'Only draft or sent quotations can be edited.');
      }
      if (input.validUntil < existing.today) {
        throw new ApiError(400, 'INVALID_VALIDITY', 'The validity date cannot be in the past.');
      }
      const { lines, discountMinor, customerName } = await this.prepare(client, businessId, membership.permissions, input);
      const { rows: [scope] } = await client.query<{ taxRateBps: number }>(
        'SELECT tax_rate_bps AS "taxRateBps" FROM businesses WHERE id = $1', [businessId]);
      // Editing refreshes the quoted tax rate to the current checkout rate.
      await client.query(`
        UPDATE quotations SET customer_id = $3, customer_name = $4, discount_minor = $5,
          tax_rate_bps = $6, valid_until = $7, notes = $8, updated_at = now()
        WHERE business_id = $1 AND id = $2
      `, [businessId, id, input.customerId.toLowerCase(), customerName, discountMinor.toString(),
        scope?.taxRateBps ?? 0, input.validUntil, input.notes ?? null]);
      await client.query(
        'DELETE FROM quotation_items WHERE business_id = $1 AND quotation_id = $2', [businessId, id]);
      await this.insertItems(client, businessId, id, lines);
      await audit(client, {
        businessId, actorId: identity.id, action: 'update', entityType: 'quotation', entityId: id,
        details: { itemCount: lines.length },
      });
      return this.detail(client, businessId, id);
    });
  }

  setStatus(identity: Identity, businessId: string, quotationId: string,
    input: z.output<typeof quotationStatusUpdate>) {
    return this.workspace.inBusiness(identity, businessId, 'sales.write', async (client) => {
      const id = quotationId.toLowerCase();
      const { rows: [existing] } = await client.query<{
        status: QuotationStatus; validUntil: string; today: string;
      }>(`
        SELECT q.status, q.valid_until::text AS "validUntil",
          (now() AT TIME ZONE b.time_zone)::date::text AS today
        FROM quotations q JOIN businesses b ON b.id = q.business_id
        WHERE q.business_id = $1 AND q.id = $2 FOR UPDATE OF q
      `, [businessId, id]);
      if (!existing) missing('Quotation not found.');
      if (!canTransition(existing.status, input.status, existing.validUntil, existing.today)) {
        conflict('QUOTATION_STATUS', effectiveStatus(existing.status, existing.validUntil, existing.today) === 'expired'
          ? 'This quotation has expired. Extend its validity date or cancel it.'
          : `A ${existing.status} quotation cannot become ${input.status}.`);
      }
      await client.query(
        'UPDATE quotations SET status = $3, updated_at = now() WHERE business_id = $1 AND id = $2',
        [businessId, id, input.status]);
      await audit(client, {
        businessId, actorId: identity.id, action: input.status, entityType: 'quotation', entityId: id,
        details: { from: existing.status },
      });
      return this.detail(client, businessId, id);
    });
  }

  remove(identity: Identity, businessId: string, quotationId: string) {
    return this.workspace.inBusiness(identity, businessId, 'sales.write', async (client) => {
      const id = quotationId.toLowerCase();
      const { rows: [existing] } = await client.query<{ status: QuotationStatus }>(
        'SELECT status FROM quotations WHERE business_id = $1 AND id = $2 FOR UPDATE',
        [businessId, id]);
      if (!existing) missing('Quotation not found.');
      if (existing.status !== 'draft' && existing.status !== 'cancelled') {
        conflict('QUOTATION_LOCKED', 'Only draft or cancelled quotations can be deleted.');
      }
      await client.query('DELETE FROM quotations WHERE business_id = $1 AND id = $2', [businessId, id]);
      await audit(client, {
        businessId, actorId: identity.id, action: 'delete', entityType: 'quotation', entityId: id,
      });
      return { deleted: true };
    });
  }
}

@ApiTags('Quotations')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/quotations')
export class QuotationController {
  constructor(@Inject(QuotationService) private readonly quotations: QuotationService) {}

  @Get()
  @ApiOperation({ summary: 'List quotations, newest first, with effective status' })
  @ApiQuery({ name: 'branchId', required: false })
  @ApiQuery({ name: 'customerId', required: false })
  @ApiQuery({ name: 'status', required: false })
  async list(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string, @Query() query: unknown) {
    return { data: await this.quotations.list(user, parse(id, businessId), parse(quotationQuery, query)) };
  }

  @Post()
  @ApiOperation({ summary: 'Create a quotation for a customer without posting stock or journal entries' })
  @describeBody(quotationCreate)
  async create(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string, @Body() body: unknown) {
    return { data: await this.quotations.create(user, parse(id, businessId), parse(quotationCreate, body)) };
  }

  @Get(':quotationId')
  @ApiOperation({ summary: 'Read a quotation with quoted prices, current prices, and sellable stock' })
  async get(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string,
    @Param('quotationId') quotationId: string) {
    return { data: await this.quotations.get(user, parse(id, businessId), parse(id, quotationId)) };
  }

  @Put(':quotationId')
  @ApiOperation({ summary: 'Replace a draft or sent quotation' })
  @describeBody(quotationUpdate)
  async update(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string,
    @Param('quotationId') quotationId: string, @Body() body: unknown) {
    return { data: await this.quotations.update(user, parse(id, businessId), parse(id, quotationId), parse(quotationUpdate, body)) };
  }

  @Post(':quotationId/status')
  @ApiOperation({ summary: 'Mark a quotation sent, accepted, or cancelled' })
  @describeBody(quotationStatusUpdate)
  async setStatus(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string,
    @Param('quotationId') quotationId: string, @Body() body: unknown) {
    return { data: await this.quotations.setStatus(user, parse(id, businessId), parse(id, quotationId), parse(quotationStatusUpdate, body)) };
  }

  @Delete(':quotationId')
  @ApiOperation({ summary: 'Delete a draft or cancelled quotation' })
  async remove(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string,
    @Param('quotationId') quotationId: string) {
    return { data: await this.quotations.remove(user, parse(id, businessId), parse(id, quotationId)) };
  }
}
