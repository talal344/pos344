import { Body, Controller, Get, Inject, Injectable, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { amount, id, limit, page } from './contracts.js';
import { describeBody } from './controllers.js';
import { conflict, missing, parse } from './errors.js';
import { amountFromMinor, decimalToInteger, WorkspaceService } from './workspace.js';

const queryFields = z.strictObject({ page, limit, q: z.string().trim().max(120).default('') });
const collectBody = z.strictObject({
  clientId: id, amount, method: z.enum(['cash', 'bank_transfer']), reference: z.string().trim().min(1).max(80).optional(),
  note: z.string().trim().max(500).default(''),
}).refine(({ method, reference }) => (method === 'bank_transfer') === !!reference, 'Enter a transaction reference for bank transfers.');
const reverseBody = z.strictObject({ clientId: id, note: z.string().trim().min(1).max(500) });
type Invoice = { id: string; number: string; customer: string; amount: string; balance: string; createdAt: string };
type Payment = { id: string; amount: string; method: 'cash' | 'bank_transfer'; reference: string | null;
  note: string; reverses: string | null; reversed: boolean; createdAt: string };
const creditSales = `FROM sales s JOIN sale_payments p ON (p.business_id, p.sale_id) = (s.business_id, s.id) AND p.method = 'on_account'`;
const creditProjection = `SELECT s.id, s.number, s.customer_name AS customer, p.amount_minor AS amount, s.created_at AS "createdAt",
  customer_receivable_balance(s.business_id, s.id) AS balance ${creditSales}`;
const asInvoice = (row: Invoice) => ({ ...row, amount: amountFromMinor(row.amount), balance: amountFromMinor(row.balance) });

@Injectable()
export class ReceivablesService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  list(user: Identity, business: string, filters: z.output<typeof queryFields>) {
    return this.workspace.inBusiness(user, business, 'accounting.read', async (client) => {
      const predicate = `s.business_id = $1 AND ($2 = '' OR strpos(lower(s.customer_name), lower($2)) > 0
        OR strpos(lower(s.number), lower($2)) > 0)`;
      const { rows: [count] } = await client.query<{ total: number }>(
        `SELECT count(*)::int AS total ${creditSales} WHERE ${predicate}`, [business, filters.q]);
      const { rows } = await client.query<Invoice>(`${creditProjection} WHERE ${predicate}
        ORDER BY s.created_at DESC, s.id LIMIT $3 OFFSET $4`, [business, filters.q, filters.limit, (filters.page - 1) * filters.limit]);
      return { items: rows.map(asInvoice), total: count?.total ?? 0, page: filters.page, limit: filters.limit };
    });
  }

  details(user: Identity, business: string, sale: string) {
    return this.workspace.inBusiness(user, business, 'accounting.read', async (client) => {
      const { rows: [invoice] } = await client.query<Invoice>(`${creditProjection} WHERE (s.business_id, s.id) = ($1, $2)`, [business, sale]);
      if (!invoice) missing('Credit sale not found.');
      const { rows: activity } = await client.query<Payment>(`
        SELECT p.id, p.amount_minor AS amount, p.method, p.reference, p.note, p.reversed_payment_id AS reverses, p.created_at AS "createdAt",
          EXISTS (SELECT 1 FROM receivable_documents r WHERE (r.business_id, r.reversed_payment_id) = (p.business_id, p.id)) AS reversed
        FROM receivable_documents p WHERE (p.business_id, p.sale_id) = ($1,$2)
        ORDER BY p.created_at, p.id
      `, [business, sale]);
      const { rows: [credits] } = await client.query<{ amount: string }>(`
        SELECT COALESCE(sum(COALESCE(r.amount_minor, p.amount_minor)), 0)::text AS amount
        FROM sale_return_payments r
        JOIN sale_payments p ON (p.business_id, p.sale_id, p.id) = (r.business_id, r.sale_id, r.payment_id)
        WHERE (r.business_id, r.sale_id) = ($1, $2) AND r.method = 'on_account'
      `, [business, sale]);
      return { ...asInvoice(invoice), credits: amountFromMinor(credits?.amount ?? '0'),
        activity: activity.map((entry) => ({ ...entry, amount: amountFromMinor(entry.amount) })) };
    });
  }

  post(user: Identity, business: string, command: z.output<typeof collectBody> | z.output<typeof reverseBody>,
    target: { sale: string } | { reversal: string }) {
    return this.workspace.inBusiness(user, business, 'accounting.write', async (client) => {
      try {
        const { rows: [posted] } = await client.query<{ id: string }>(
          'SELECT post_receivable_payment($1,$2,$3,$4,$5,$6,$7,$8) AS id',
          [business, 'sale' in target ? target.sale : null, 'reversal' in target ? target.reversal : null, command.clientId,
            'amount' in command ? decimalToInteger(command.amount, 2).toString() : null,
            'method' in command ? command.method : null, 'reference' in command ? command.reference ?? null : null, command.note]);
        return posted;
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (code === 'P0441') missing('Credit sale or payment not found.');
        if (code === 'P0442') conflict('COMMAND_ID_REUSED', 'This payment command already has different details.');
        if (code === 'P0443') conflict('PAYMENT_EXCEEDS_BALANCE', 'The payment exceeds the outstanding balance.');
        throw error;
      }
    });
  }
}

@ApiTags('Receivables')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/receivables')
export class ReceivablesController {
  constructor(@Inject(ReceivablesService) private readonly receivables: ReceivablesService) {}

  @Get('sales')
  async list(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    return { data: await this.receivables.list(user, parse(id, business), parse(queryFields, query)) };
  }

  @Get('sales/:saleId')
  async details(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('saleId') sale: string) {
    return { data: await this.receivables.details(user, parse(id, business), parse(id, sale)) };
  }

  @Post('sales/:saleId/payments')
  @describeBody(collectBody)
  async collect(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('saleId') sale: string, @Body() body: unknown) {
    return { data: await this.receivables.post(user, parse(id, business), parse(collectBody, body), { sale: parse(id, sale) }) };
  }

  @Post('payments/:paymentId/reverse')
  @describeBody(reverseBody)
  async reverse(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('paymentId') reversal: string, @Body() body: unknown) {
    return { data: await this.receivables.post(user, parse(id, business), parse(reverseBody, body), { reversal: parse(id, reversal) }) };
  }
}
