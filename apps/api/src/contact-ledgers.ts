import { Controller, Get, Inject, Injectable, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id, limit, page } from './contracts.js';
import { ApiError, missing, parse } from './errors.js';
import { amountFromMinor, WorkspaceService } from './workspace.js';

const day = z.iso.date().refine((value) => value >= '0001-01-01');
const statementDates = { from: day, through: day, page, limit };
const validStatementRange = ({ from, through }: { from: string; through: string }) =>
  through >= from && Date.parse(through) - Date.parse(from) < 366 * 86_400_000;
export const contactLedgerListQuery = z.strictObject({
  q: z.string().trim().max(120).default(''), page, limit,
});
export const customerLedgerQuery = z.strictObject({ ...statementDates, branchId: id.optional() })
  .refine(validStatementRange, 'Choose up to 366 business dates.');
export const supplierLedgerQuery = z.strictObject(statementDates)
  .refine(validStatementRange, 'Choose up to 366 business dates.');

type ContactKind = 'customer' | 'supplier';
type Contact = { id: string; name: string; phone: string | null; email: string | null; status: string };
type ContactBalance = Contact & { balanceMinor: string; lastActivityAt: string | null };
type StatementEntry = {
  id: string; postedAt: string; description: string; source: string; reference: string | null;
  branchName: string | null; debitMinor: string; creditMinor: string; balanceMinor: string;
};
type Statement = {
  contact: Contact; total: number; openingMinor: string; debitMinor: string;
  creditMinor: string; balanceMinor: string; items: StatementEntry[];
};

@Injectable()
export class ContactLedgersService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  list(user: Identity, business: string, kind: ContactKind, filters: z.output<typeof contactLedgerListQuery>) {
    return this.workspace.inBusiness(user, business, 'accounting.read', async (client) => {
      try {
        const { rows: [row] } = await client.query<{
          data: { total: number; outstandingMinor: string; items: ContactBalance[] };
        }>('SELECT pos.list_contact_ledgers($1, $2, $3, $4, $5) AS data',
          [business, kind, filters.q, filters.limit, (filters.page - 1) * filters.limit]);
        if (!row) throw new Error('Contact ledger list did not return a result.');
        const { data } = row;
        return {
          ...filters, total: data.total, outstanding: amountFromMinor(data.outstandingMinor),
          items: data.items.map(({ balanceMinor, ...contact }) => ({
            ...contact, balance: amountFromMinor(balanceMinor),
          })),
        };
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === '22023') {
          throw new ApiError(400, 'INVALID_LEDGER_FILTERS', 'Review the ledger filters.');
        }
        throw error;
      }
    });
  }

  statement(user: Identity, business: string, kind: ContactKind, contact: string,
    filters: z.output<typeof customerLedgerQuery>) {
    return this.workspace.inBusiness(user, business, 'accounting.read', async (client) => {
      try {
        const { rows: [row] } = await client.query<{ data: Statement | null }>(
          'SELECT pos.read_contact_ledger($1, $2, $3, $4, $5, $6, $7, $8) AS data',
          [business, kind, contact, filters.from, filters.through, filters.branchId ?? null,
            filters.limit, (filters.page - 1) * filters.limit]);
        const data = row?.data;
        if (!data) missing(kind === 'customer' ? 'Customer not found.' : 'Supplier not found.');
        const { contact: details, total, openingMinor, debitMinor, creditMinor, balanceMinor, items } = data;
        return {
          ...filters, contact: details, total,
          opening: amountFromMinor(openingMinor), debit: amountFromMinor(debitMinor),
          credit: amountFromMinor(creditMinor), balance: amountFromMinor(balanceMinor),
          items: items.map(({ debitMinor: debit, creditMinor: credit, balanceMinor: balance, ...entry }) => ({
            ...entry, debit: amountFromMinor(debit), credit: amountFromMinor(credit),
            balance: amountFromMinor(balance),
          })),
        };
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === '22023') {
          throw new ApiError(400, 'INVALID_LEDGER_FILTERS', 'Choose up to 366 business dates.');
        }
        throw error;
      }
    });
  }
}

@ApiTags('Customer Ledger')
@ApiBearerAuth()
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/accounting/customer-ledger')
export class CustomerLedgerController {
  constructor(@Inject(ContactLedgersService) private readonly ledgers: ContactLedgersService) {}

  @Get()
  @ApiOperation({ summary: 'List customers with their outstanding credit balances' })
  async list(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    return { data: await this.ledgers.list(user, parse(id, business), 'customer', parse(contactLedgerListQuery, query)) };
  }

  @Get(':customerId')
  @ApiParam({ name: 'customerId', type: String, format: 'uuid' })
  @ApiOperation({ summary: 'Read a customer statement and its running balance' })
  async statement(@CurrentIdentity() user: Identity, @Param('businessId') business: string,
    @Param('customerId') customer: string, @Query() query: unknown) {
    return {
      data: await this.ledgers.statement(user, parse(id, business), 'customer',
        parse(id, customer), parse(customerLedgerQuery, query)),
    };
  }
}

@ApiTags('Supplier Ledger')
@ApiBearerAuth()
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/accounting/supplier-ledger')
export class SupplierLedgerController {
  constructor(@Inject(ContactLedgersService) private readonly ledgers: ContactLedgersService) {}

  @Get()
  @ApiOperation({ summary: 'List suppliers with their outstanding payable balances' })
  async list(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    return { data: await this.ledgers.list(user, parse(id, business), 'supplier', parse(contactLedgerListQuery, query)) };
  }

  @Get(':supplierId')
  @ApiParam({ name: 'supplierId', type: String, format: 'uuid' })
  @ApiOperation({ summary: 'Read a supplier statement and its running balance' })
  async statement(@CurrentIdentity() user: Identity, @Param('businessId') business: string,
    @Param('supplierId') supplier: string, @Query() query: unknown) {
    return {
      data: await this.ledgers.statement(user, parse(id, business), 'supplier',
        parse(id, supplier), parse(supplierLedgerQuery, query)),
    };
  }
}
