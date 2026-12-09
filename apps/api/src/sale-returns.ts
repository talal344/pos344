import { Body, Controller, Get, Inject, Injectable, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity } from './auth.js';
import type { Identity } from './auth.js';
import { id, limit, page, positiveQuantity } from './contracts.js';
import { describeBody } from './controllers.js';
import { ApiError, conflict, missing, parse } from './errors.js';
import { amountFromMinor, assertLocation, WorkspaceService } from './workspace.js';

const returnQuery = z.strictObject({ branchId: id.optional(), page, limit });
const returnCommand = z.strictObject({
  clientId: id,
  reason: z.string().trim().min(1).max(500),
  refunds: z.array(z.strictObject({
    paymentId: id, reference: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/, 'Enter a valid refund reference.'),
  })).max(10).default([]),
}).refine(({ refunds }) => new Set(refunds.map(({ paymentId }) => paymentId.toLowerCase())).size === refunds.length,
  'Enter one refund reference per original payment.');

const partialSelection = z.strictObject({
  items: z.array(z.strictObject({
    productId: id, quantity: positiveQuantity,
    tags: z.array(z.strictObject({ tagId: id, quantity: positiveQuantity })).max(100).default([]),
  })).min(1).max(100),
});
const partialCommand = partialSelection.extend({
  clientId: id, reason: z.string().trim().min(1).max(500), version: z.number().int().nonnegative(),
  refunds: z.array(z.strictObject({
    paymentId: id, reference: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/),
  })).max(10).default([]),
}).refine(({ refunds }) => new Set(refunds.map(({ paymentId }) => paymentId.toLowerCase())).size === refunds.length,
  'Enter one refund reference per original payment.');

function selectionPayload(input: z.output<typeof partialSelection>) {
  return JSON.stringify(input.items.map(({ productId, quantity, tags }) => ({
    product: productId.toLowerCase(), quantity, tags: tags.map(({ tagId, quantity }) => ({ tag: tagId.toLowerCase(), quantity }))
      .sort((a, b) => a.tag.localeCompare(b.tag)),
  })).sort((a, b) => a.product.localeCompare(b.product)));
}

function returnFailure(error: unknown): never {
  if (error && typeof error === 'object') {
    const code = 'code' in error ? error.code : undefined;
    if (code === 'P0002') missing('Sale not found.');
    if (code === 'P0431') conflict('SALE_ALREADY_RETURNED', 'All items from this sale have been returned.');
    if (code === 'P0432') conflict('RETURN_QUANTITY_UNAVAILABLE', 'Choose quantities still available to return.');
    if (code === 'P0433') conflict('ARCHIVED_PRODUCT', 'A selected product is archived.');
    if (code === 'P0434') conflict('RETURN_TRACKING_REQUIRED', 'Review the original batch and serial quantities for the items being returned.');
    if (code === 'P0435') conflict('RETURN_QUOTE_CHANGED', 'The sale changed after the refund quote. Review the amounts again.');
    if (code === 'P0444') conflict('RECEIVABLE_SETTLED', 'The return exceeds the unpaid amount. Reverse the applicable customer payments first.');
    const constraint = 'constraint' in error ? error.constraint : null;
    if (constraint === 'sale_return_command_conflict') conflict('IDEMPOTENCY_CONFLICT', 'This return command already has different details.');
    if (constraint === 'sale_already_returned') conflict('SALE_ALREADY_RETURNED', 'This sale already has a return.');
    if (constraint === 'sale_return_reference_idx') conflict('REFUND_REFERENCE_USED', 'A refund reference is already recorded for its method.');
    if (constraint === 'sale_return_archived_product') conflict('ARCHIVED_PRODUCT', 'This sale includes an archived product.');
    if (constraint === 'sale_return_serial_in_stock') conflict('SERIAL_ALREADY_IN_STOCK', 'A serial from this sale is already in stock.');
    if (constraint === 'sale_return_refund_references') throw new ApiError(400, 'REFUND_REFERENCES_REQUIRED', 'Enter a refund reference for each noncash refund.');
  }
  throw error;
}

type ReturnSummary = { id: string; saleId: string; saleNumber: string; warehouseName: string; reason: string;
  currency: string; totalMinor: string; taxMinor: string; createdAt: Date };
const returnSummary = `
  SELECT r.id, s.id AS "saleId", s.number AS "saleNumber", w.name AS "warehouseName", r.reason,
    s.currency, COALESCE(r.total_minor, s.total_minor) AS "totalMinor", COALESCE(r.tax_minor, s.tax_minor) AS "taxMinor", r.created_at AS "createdAt"
  FROM sale_returns r JOIN sales s ON (s.business_id, s.id) = (r.business_id, r.sale_id)
  JOIN warehouses w ON (w.business_id, w.id) = (r.business_id, r.warehouse_id)
`;
const asReturn = ({ totalMinor, taxMinor, ...summary }: ReturnSummary) => ({
  ...summary, total: amountFromMinor(totalMinor), tax: amountFromMinor(taxMinor),
});

async function readReturn(client: PoolClient, businessId: string, returnId: string) {
  const { rows: [summary] } = await client.query<ReturnSummary>(`${returnSummary} WHERE (r.business_id, r.id) = ($1, $2)`, [businessId, returnId]);
  if (!summary) missing('Sale return not found.');
  const { rows: items } = await client.query<{ productName: string; sku: string; quantity: string; productId: string }>(`
    SELECT line.product_id AS "productId", line.product_name AS "productName", line.product_sku AS sku, m.quantity_delta::text AS quantity
    FROM inventory_movements m JOIN sale_items line ON (line.business_id, line.sale_id, line.product_id) = (m.business_id, $2, m.product_id)
    WHERE (m.business_id, m.sale_return_id) = ($1, $3) ORDER BY line.product_name, line.product_id
  `, [businessId, summary.saleId, returnId]);
  const { rows: refunds } = await client.query<{ id: string; method: string; amount: string; reference: string | null }>(`
    SELECT p.id, p.method, COALESCE(r.amount_minor, p.amount_minor) AS amount, r.reference FROM sale_return_payments r
    JOIN sale_payments p ON (p.business_id, p.sale_id, p.id) = (r.business_id, r.sale_id, r.payment_id)
    WHERE (r.business_id, r.return_id) = ($1, $2) ORDER BY p.method, p.id
  `, [businessId, returnId]);
  return { ...asReturn(summary), items, refunds: refunds.map(({ amount, ...payment }) => ({ ...payment, amount: amountFromMinor(amount) })) };
}

@Injectable()
export class SaleReturnService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  list(identity: Identity, businessId: string, query: z.output<typeof returnQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'sales.read', async (client) => {
      if (query.branchId) await assertLocation(client, businessId, 'branches', query.branchId);
      const params = [businessId, query.branchId ?? null];
      const filter = 'r.business_id = $1 AND ($2::uuid IS NULL OR s.branch_id = $2)';
      const { rows: [count] } = await client.query<{ total: number }>(`
        SELECT count(*)::int AS total FROM sale_returns r JOIN sales s ON (s.business_id, s.id) = (r.business_id, r.sale_id)
        WHERE ${filter}
      `, params);
      const { rows } = await client.query<ReturnSummary>(`${returnSummary} WHERE ${filter} ORDER BY r.created_at DESC, r.id DESC LIMIT $3 OFFSET $4`,
        [...params, query.limit, (query.page - 1) * query.limit]);
      return { items: rows.map(asReturn), total: count?.total ?? 0, page: query.page, limit: query.limit };
    });
  }

  get(identity: Identity, businessId: string, returnId: string) {
    return this.workspace.inBusiness(identity, businessId, 'sales.read', (client) => readReturn(client, businessId, returnId));
  }

  preview(identity: Identity, businessId: string, saleId: string) {
    return this.workspace.inBusiness(identity, businessId, 'sales.return', async (client) => {
      const { rows: [sale] } = await client.query<{ warehouseName: string; blocked: string | null; returnId: string | null }>(`
        SELECT w.name AS "warehouseName", r.id AS "returnId", CASE
          WHEN EXISTS (
            SELECT 1 FROM sale_items i JOIN products p ON (p.business_id, p.id) = (i.business_id, i.product_id)
            WHERE (i.business_id, i.sale_id) = (s.business_id, s.id) AND p.status = 'archived'
          ) THEN 'This sale includes an archived product.'
          WHEN EXISTS (
            SELECT 1 FROM inventory_movements m
            JOIN stock_tag_movements a ON (a.business_id, a.movement_id) = (m.business_id, m.id)
            JOIN stock_tags t ON (t.business_id, t.product_id, t.id) = (a.business_id, a.product_id, a.tag_id)
            JOIN stock_tag_balances b ON (b.business_id, b.product_id, b.tag_id) = (t.business_id, t.product_id, t.id)
            WHERE (m.business_id, m.sale_id) = (s.business_id, s.id) AND t.kind = 'serial' AND b.quantity > 0
          ) THEN 'A serial from this sale is already in stock.'
        END AS blocked
        FROM sales s JOIN warehouses w ON (w.business_id, w.id) = (s.business_id, s.warehouse_id)
        LEFT JOIN LATERAL (
          SELECT id FROM sale_returns WHERE (business_id, sale_id) = (s.business_id, s.id)
          ORDER BY created_at DESC, id DESC LIMIT 1
        ) r ON true
        WHERE (s.business_id, s.id) = ($1, $2)
      `, [businessId, saleId]);
      if (!sale) missing('Sale not found.');
      const { rows } = await client.query<{ id: string; method: string; amount: string; reference: string | null }>(`
        SELECT id, method, amount_minor AS amount, reference FROM sale_payments
        WHERE (business_id, sale_id) = ($1, $2) ORDER BY method, id
      `, [businessId, saleId]);
      return { ...sale, payments: rows.map(({ amount, ...payment }) => ({ ...payment, amount: amountFromMinor(amount) })) };
    });
  }

  post(identity: Identity, businessId: string, saleId: string, input: z.output<typeof returnCommand>) {
    return this.workspace.inBusiness(identity, businessId, 'sales.return', async (client) => {
      const references = Object.fromEntries(input.refunds.map(({ paymentId, reference }) => [paymentId.toLowerCase(), reference]));
      try {
        const { rows: [result] } = await client.query<{ id: string }>(
          'SELECT pos.post_sale_return($1, $2, $3, $4, $5::jsonb) AS id', [businessId, saleId, input.clientId, input.reason, JSON.stringify(references)]);
        if (!result) throw new Error('Sale return did not return an ID.');
        return readReturn(client, businessId, result.id);
      } catch (error) {
        returnFailure(error);
      }
    });
  }

  remaining(identity: Identity, businessId: string, saleId: string) {
    return this.workspace.inBusiness(identity, businessId, 'sales.return', async (client) => {
      const { rows: items } = await client.query<{ productId: string; name: string; quantity: string }>(`
        SELECT line.product_id AS "productId", line.product_name AS name,
          (line.quantity - COALESCE(used.units, 0))::text AS quantity
        FROM sale_items line
        LEFT JOIN LATERAL (
          SELECT sum(m.quantity_delta) AS units FROM sale_returns r
          JOIN inventory_movements m ON (m.business_id, m.sale_return_id) = (r.business_id, r.id)
          WHERE (r.business_id, r.sale_id, m.product_id) = (line.business_id, line.sale_id, line.product_id)
        ) used ON true
        WHERE (line.business_id, line.sale_id) = ($1,$2) AND line.quantity > COALESCE(used.units, 0)
        ORDER BY line.product_name, line.product_id
      `, [businessId, saleId]);
      const { rows: tags } = await client.query<{ productId: string; id: string; code: string; kind: string; quantity: string }>(`
        SELECT t.product_id AS "productId", t.id, t.code, t.kind, (-a.quantity_delta - COALESCE(used.units, 0))::text AS quantity
        FROM inventory_movements m JOIN stock_tag_movements a ON (a.business_id, a.movement_id) = (m.business_id, m.id)
        JOIN stock_tags t ON (t.business_id, t.product_id, t.id) = (a.business_id, a.product_id, a.tag_id)
        LEFT JOIN LATERAL (
          SELECT sum(back.quantity_delta) AS units FROM sale_returns r
          JOIN inventory_movements i ON (i.business_id, i.sale_return_id) = (r.business_id, r.id)
          JOIN stock_tag_movements back ON (back.business_id, back.movement_id) = (i.business_id, i.id)
          WHERE (r.business_id, r.sale_id, back.tag_id) = (m.business_id, m.sale_id, t.id)
        ) used ON true
        WHERE (m.business_id, m.sale_id) = ($1,$2) AND -a.quantity_delta > COALESCE(used.units, 0)
        ORDER BY t.code, t.id
      `, [businessId, saleId]);
      return items.map((item) => ({ ...item, tags: tags.filter(({ productId }) => productId === item.productId) }));
    });
  }

  quote(identity: Identity, businessId: string, saleId: string, input: z.output<typeof partialSelection>) {
    return this.workspace.inBusiness(identity, businessId, 'sales.return', async (client) => {
      try {
        const { rows: [result] } = await client.query<{ quote: { version: number; total: string; tax: string;
          refunds: Array<{ id: string; method: string; amount: string; reference: string | null }> } }>(
          'SELECT pos.quote_partial_return($1, $2, $3::jsonb) AS quote', [businessId, saleId, selectionPayload(input)]);
        if (!result) throw new Error('Return quote is missing.');
        const { version, total, tax, refunds } = result.quote;
        return { version, total: amountFromMinor(total), tax: amountFromMinor(tax),
          refunds: refunds.map(({ amount, ...refund }) => ({ ...refund, amount: amountFromMinor(amount) })) };
      } catch (error) {
        returnFailure(error);
      }
    });
  }

  partial(identity: Identity, businessId: string, saleId: string, input: z.output<typeof partialCommand>) {
    return this.workspace.inBusiness(identity, businessId, 'sales.return', async (client) => {
      const references = Object.fromEntries(input.refunds.map(({ paymentId, reference }) => [paymentId.toLowerCase(), reference]));
      try {
        const { rows: [result] } = await client.query<{ id: string }>(
          'SELECT pos.post_partial_return($1,$2,$3,$4,$5::jsonb,$6,$7::jsonb) AS id',
          [businessId, saleId, input.clientId, input.reason, selectionPayload(input), input.version, JSON.stringify(references)]);
        if (!result) throw new Error('Partial return did not return an ID.');
        return readReturn(client, businessId, result.id);
      } catch (error) {
        returnFailure(error);
      }
    });
  }
}

@ApiTags('Sale returns')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/sale-returns')
export class SaleReturnController {
  constructor(@Inject(SaleReturnService) private readonly returns: SaleReturnService) {}

  @Get()
  async list(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string, @Query() query: unknown) {
    return { data: await this.returns.list(user, parse(id, businessId), parse(returnQuery, query)) };
  }

  @Get('preview/:saleId')
  async preview(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string, @Param('saleId') saleId: string) {
    return { data: await this.returns.preview(user, parse(id, businessId), parse(id, saleId)) };
  }

  @Get('sales/:saleId/remaining')
  async remaining(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('saleId') sale: string) {
    return { data: await this.returns.remaining(user, parse(id, business), parse(id, sale)) };
  }

  @Post('sales/:saleId/partial/quote')
  @describeBody(partialSelection)
  async quote(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('saleId') sale: string, @Body() body: unknown) {
    return { data: await this.returns.quote(user, parse(id, business), parse(id, sale), parse(partialSelection, body)) };
  }

  @Post('sales/:saleId/partial')
  @describeBody(partialCommand)
  async partial(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('saleId') sale: string, @Body() body: unknown) {
    return { data: await this.returns.partial(user, parse(id, business), parse(id, sale), parse(partialCommand, body)) };
  }

  @Get(':returnId')
  async get(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string, @Param('returnId') returnId: string) {
    return { data: await this.returns.get(user, parse(id, businessId), parse(id, returnId)) };
  }

  @Post('sales/:saleId')
  @describeBody(returnCommand)
  async post(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string, @Param('saleId') saleId: string, @Body() body: unknown) {
    return { data: await this.returns.post(user, parse(id, businessId), parse(id, saleId), parse(returnCommand, body)) };
  }
}
