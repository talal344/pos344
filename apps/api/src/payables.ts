import { Body, Controller, Get, Inject, Injectable, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { amount, id, limit, page } from './contracts.js';
import { describeBody } from './controllers.js';
import { ApiError, conflict, missing, parse } from './errors.js';
import { amountFromMinor, decimalToInteger, WorkspaceService } from './workspace.js';

const listQuery = z.strictObject({ page, limit, q: z.string().trim().max(120).default('') });
const invoiceBody = z.strictObject({
  clientId: id, receiptIds: z.array(id).min(1).max(50), reference: z.string().trim().min(1).max(80),
  dueOn: z.iso.date(), note: z.string().trim().max(500).default(''),
});
const paymentBody = z.strictObject({
  clientId: id, amount, method: z.enum(['cash', 'bank_transfer']),
  reference: z.string().trim().min(1).max(80).optional(), note: z.string().trim().max(500).default(''),
}).refine((body) => (body.method === 'bank_transfer') === !!body.reference, 'Enter a transaction reference for bank transfers.');
const reversalBody = z.strictObject({ clientId: id, note: z.string().trim().min(1).max(500) });
type Command = {
  clientId: string; action: 'invoice' | 'payment' | 'reversal'; note: string;
  target?: string; receiptIds?: string[]; amount?: string; method?: string; reference?: string; dueOn?: string;
};
type Invoice = { id: string; supplier: string; reference: string; amount: string; balance: string; dueOn: string; createdAt: string; reversed: boolean };
type Payment = { id: string; kind: 'payment' | 'reversal'; targetId: string; amount: string; reference: string | null;
  method: 'cash' | 'bank_transfer' | null; note: string; createdAt: string; reversed: boolean };

const invoiceColumns = `
  i.id, i.supplier_name AS supplier, i.reference, i.amount_minor AS amount, i.due_on::text AS "dueOn",
  i.created_at AS "createdAt", supplier_invoice_balance(i.business_id, i.id) AS balance,
  EXISTS (SELECT 1 FROM payable_documents r WHERE (r.business_id, r.target_id) = (i.business_id, i.id) AND r.kind = 'reversal') AS reversed
`;
const asInvoice = (invoice: Invoice) => ({ ...invoice, amount: amountFromMinor(invoice.amount), balance: amountFromMinor(invoice.balance) });

@Injectable()
export class PayablesService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  list(user: Identity, business: string, filters: z.output<typeof listQuery>) {
    return this.workspace.inBusiness(user, business, 'accounting.read', async (client) => {
      const result = await client.query<Invoice>(`
        SELECT ${invoiceColumns} FROM payable_documents i
        WHERE i.business_id = $1 AND i.kind = 'invoice'
          AND ($2 = '' OR strpos(lower(i.supplier_name), lower($2)) > 0 OR strpos(lower(i.reference), lower($2)) > 0)
        ORDER BY i.created_at DESC, i.id LIMIT $3 OFFSET $4
      `, [business, filters.q, filters.limit, (filters.page - 1) * filters.limit]);
      const { rows: [count] } = await client.query<{ total: number }>(`
        SELECT count(*)::integer AS total FROM payable_documents i
        WHERE i.business_id = $1 AND i.kind = 'invoice'
          AND ($2 = '' OR strpos(lower(i.supplier_name), lower($2)) > 0 OR strpos(lower(i.reference), lower($2)) > 0)
      `, [business, filters.q]);
      return { items: result.rows.map(asInvoice), total: count?.total ?? 0, page: filters.page, limit: filters.limit };
    });
  }

  receipts(user: Identity, business: string, filters: z.output<typeof listQuery>) {
    return this.workspace.inBusiness(user, business, 'accounting.read', async (client) => {
      const { rows } = await client.query<{ id: string; supplierId: string; supplier: string; number: string; amount: string }>(`
        SELECT id, number, supplier_id AS "supplierId", supplier_name AS supplier, amount_minor AS amount
        FROM open_supplier_receipts($1)
        WHERE $2 = '' OR strpos(lower(supplier_name), lower($2)) > 0 OR strpos(lower(number), lower($2)) > 0
        ORDER BY created_at DESC, id LIMIT $3 OFFSET $4
      `, [business, filters.q, filters.limit, (filters.page - 1) * filters.limit]);
      return rows.map((receipt) => ({ ...receipt, amount: amountFromMinor(receipt.amount) }));
    });
  }

  detail(user: Identity, business: string, invoiceId: string) {
    return this.workspace.inBusiness(user, business, 'accounting.read', async (client) => {
      const { rows: [invoice] } = await client.query<Invoice & { note: string }>(`
        SELECT ${invoiceColumns}, i.note FROM payable_documents i
        WHERE (i.business_id, i.id) = ($1, $2) AND i.kind = 'invoice'
      `, [business, invoiceId]);
      if (!invoice) missing('Supplier invoice not found.');
      const { rows: receipts } = await client.query<{ id: string; number: string }>(`
        SELECT receipt.id, receipt.number FROM payable_invoice_receipts link
        JOIN inventory_documents receipt ON (receipt.business_id, receipt.id) = (link.business_id, link.receipt_id)
        WHERE (link.business_id, link.invoice_id) = ($1, $2) ORDER BY receipt.number
      `, [business, invoiceId]);
      const { rows: entries } = await client.query<Payment>(`
        SELECT d.id, d.kind, d.target_id AS "targetId", d.amount_minor AS amount, d.reference, d.method, d.note,
          d.created_at AS "createdAt", EXISTS (
            SELECT 1 FROM payable_documents r WHERE (r.business_id, r.target_id) = (d.business_id, d.id) AND r.kind = 'reversal'
          ) AS reversed
        FROM payable_documents d LEFT JOIN payable_documents target ON (target.business_id, target.id) = (d.business_id, d.target_id)
        WHERE d.business_id = $1 AND (d.target_id = $2 OR (d.kind = 'reversal' AND target.target_id = $2))
        ORDER BY d.created_at, d.id
      `, [business, invoiceId]);
      return { ...asInvoice(invoice), note: invoice.note, receipts,
        activity: entries.map((entry) => ({ ...entry, amount: amountFromMinor(entry.amount) })) };
    });
  }

  post(user: Identity, business: string, command: Command) {
    return this.workspace.inBusiness(user, business, 'accounting.write', async (client) => {
      const units = command.amount === undefined ? null : decimalToInteger(command.amount, 2).toString();
      try {
        const { rows: [result] } = await client.query<{ id: string }>(`
          SELECT post_payable($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS id
        `, [business, command.clientId, command.action, command.target ?? null, command.receiptIds?.slice().sort() ?? null,
          units, command.method ?? null, command.reference ?? null, command.dueOn ?? null, command.note]);
        return result;
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (code === 'P0410') conflict('COMMAND_ID_REUSED', 'This command already has a different payload.');
        if (code === 'P0411') conflict('RECEIPTS_UNAVAILABLE', 'Choose unbilled receipts for the same supplier.');
        if (code === 'P0412') missing('Payable document not found.');
        if (code === 'P0413') conflict('DOCUMENT_REVERSED', 'This document has already been reversed.');
        if (code === 'P0414') conflict('PAYMENT_EXCEEDS_BALANCE', 'The payment exceeds the invoice balance.');
        if (code === 'P0415') conflict('PAYMENTS_REMAIN', 'Reverse the invoice payments before reversing the invoice.');
        if (code === '22023') throw new ApiError(400, 'INVALID_PAYABLE', 'Review the payable document fields.');
        throw error;
      }
    });
  }
}

@ApiTags('Payables')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@Controller('businesses/:businessId/payables')
export class PayablesController {
  constructor(@Inject(PayablesService) private readonly payables: PayablesService) {}

  @Get('invoices')
  async invoices(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    return { data: await this.payables.list(user, parse(id, business), parse(listQuery, query)) };
  }

  @Get('receipts')
  async receipts(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    return { data: await this.payables.receipts(user, parse(id, business), parse(listQuery, query)) };
  }

  @Get('invoices/:invoiceId')
  async detail(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('invoiceId') invoice: string) {
    return { data: await this.payables.detail(user, parse(id, business), parse(id, invoice)) };
  }

  @Post('invoices')
  @describeBody(invoiceBody)
  async invoice(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() body: unknown) {
    return { data: await this.payables.post(user, parse(id, business), { ...parse(invoiceBody, body), action: 'invoice' }) };
  }

  @Post('invoices/:invoiceId/payments')
  @describeBody(paymentBody)
  async pay(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('invoiceId') invoice: string, @Body() body: unknown) {
    return { data: await this.payables.post(user, parse(id, business), { ...parse(paymentBody, body), action: 'payment', target: parse(id, invoice) }) };
  }

  @Post('documents/:documentId/reverse')
  @describeBody(reversalBody)
  async reverse(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('documentId') document: string, @Body() body: unknown) {
    return { data: await this.payables.post(user, parse(id, business), { ...parse(reversalBody, body), action: 'reversal', target: parse(id, document) }) };
  }
}
