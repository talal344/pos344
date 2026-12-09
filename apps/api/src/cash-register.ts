import { Body, Controller, Get, Inject, Injectable, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiParam, ApiTags } from '@nestjs/swagger';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { amount, id, limit, page } from './contracts.js';
import { describeBody } from './controllers.js';
import { conflict, missing, parse } from './errors.js';
import { amountFromMinor, assertLocation, decimalToInteger, WorkspaceService } from './workspace.js';

const registerQuery = z.strictObject({ branchId: id, page, limit, active: z.enum(['true']).optional(),
  mine: z.enum(['true']).optional(), closedOn: z.iso.date().optional() });
const openShift = z.strictObject({ branchId: id, label: z.string().trim().min(1).max(60), opening: amount, clientId: id });
const closeShift = z.strictObject({ counted: amount, clientId: id });
const transfersQuery = z.strictObject({ page, limit });
const transferReason = z.string().trim().min(1).max(250);
const newTransfer = z.strictObject({ direction: z.enum(['in', 'out']),
  amount: amount.refine((value) => /[1-9]/.test(value), 'Enter a positive amount.'), reason: transferReason, clientId: id });
const reverseTransfer = z.strictObject({ reason: transferReason, clientId: id });
type Shift = { id: string; label: string; cashierId: string; opening: string; expected: string; received: string; refunded: string; cashIn: string; cashOut: string;
  counted: string | null; openedAt: string; closedAt: string | null };
type Transfer = { id: string; direction: 'in' | 'out'; amountMinor: string; reason: string; createdAt: string;
  reversesId: string | null; reversed: boolean };

const transferProjection = `SELECT t.id, t.direction, t.amount_minor::text AS "amountMinor", t.reason,
  t.created_at AS "createdAt", t.reverses_id AS "reversesId", EXISTS (
    SELECT 1 FROM cash_register_transfers r WHERE (r.business_id, r.reverses_id) = (t.business_id, t.id)
  ) AS reversed FROM cash_register_transfers t`;

function asTransfer({ amountMinor, ...transfer }: Transfer) {
  return { ...transfer, amount: amountFromMinor(amountMinor) };
}

const shiftProjection = `
  SELECT shift.id, shift.label, shift.cashier_id AS "cashierId", shift.opening_minor AS opening,
    shift.counted_minor AS counted, shift.opened_at AS "openedAt", shift.closed_at AS "closedAt",
    COALESCE(shift.expected_minor, shift.opening_minor + totals.received - totals.refunded + transfers.cash_in - transfers.cash_out)::text AS expected,
    totals.received::text, totals.refunded::text, transfers.cash_in::text AS "cashIn", transfers.cash_out::text AS "cashOut"
  FROM cash_register_shifts shift
  CROSS JOIN LATERAL cash_register_totals(shift.business_id, shift.id) AS totals
  CROSS JOIN LATERAL cash_register_transfer_totals(shift.business_id, shift.id) AS transfers
`;

function asShift({ opening, expected, received, refunded, counted, cashIn, cashOut, ...shift }: Shift) {
  return { ...shift, opening: amountFromMinor(opening), expected: amountFromMinor(expected), received: amountFromMinor(received),
    refunded: amountFromMinor(refunded), cashIn: amountFromMinor(cashIn), cashOut: amountFromMinor(cashOut),
    counted: counted === null ? null : amountFromMinor(counted),
    variance: counted === null ? null : amountFromMinor(BigInt(counted) - BigInt(expected)) };
}

function registerError(error: unknown): never {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  if (code === 'P0421') conflict('COMMAND_ID_REUSED', 'This register command already has different details.');
  if (code === 'P0422') missing('Register shift not found.');
  if (code === 'P0423') conflict('SHIFT_CLOSED', 'This register shift has already been closed.');
  if (code === 'P0424') missing('Cash transfer not found.');
  if (code === 'P0425') conflict('TRANSFER_NOT_REVERSIBLE', 'This transfer cannot be reversed again.');
  if (code === 'P0426') conflict('INSUFFICIENT_DRAWER_CASH', 'The amount exceeds the expected cash in this drawer.');
  throw error;
}

async function postedShift(client: PoolClient, business: string, statement: string, values: unknown[]) {
  try {
    const { rows: [posted] } = await client.query<{ id: string }>(statement, values);
    if (!posted) throw new Error('Cash register did not return a shift.');
    const { rows: [shift] } = await client.query<Shift>(`${shiftProjection} WHERE (shift.business_id, shift.id) = ($1, $2)`, [business, posted.id]);
    if (!shift) missing('Register shift not found.');
    return asShift(shift);
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code === '23505') conflict('REGISTER_IN_USE', 'Close your active shift or choose a drawer that is available.');
    return registerError(error);
  }
}

@Injectable()
export class CashRegisterService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  list(user: Identity, business: string, filters: z.output<typeof registerQuery>) {
    return this.workspace.inBusiness(user, business, ['cash.register', 'accounting.read'], async (client) => {
      await assertLocation(client, business, 'branches', filters.branchId);
      const where = `WHERE (shift.business_id, shift.branch_id) = ($1, $2)
        AND (NOT $3::boolean OR shift.closed_at IS NULL)
        AND (NOT $4::boolean OR shift.cashier_id = pos.context_user_id())
        AND ($5::date IS NULL OR shift.closed_at >= ($5::date::timestamp AT TIME ZONE
          (SELECT time_zone FROM businesses WHERE id = $1))
          AND shift.closed_at < (($5::date + 1)::timestamp AT TIME ZONE (SELECT time_zone FROM businesses WHERE id = $1)))`;
      const params = [business, filters.branchId, !!filters.active, !!filters.mine, filters.closedOn ?? null];
      const { rows: [count] } = await client.query<{ total: number; hasOpenShift: boolean }>(`
        SELECT count(*)::int AS total, EXISTS (
          SELECT FROM cash_register_shifts own WHERE (own.business_id, own.branch_id, own.cashier_id) =
            ($1, $2, pos.context_user_id()) AND own.closed_at IS NULL
        ) AS "hasOpenShift"
        FROM cash_register_shifts shift ${where}
      `, params);
      const { rows } = await client.query<Shift>(`${shiftProjection} ${where}
        ORDER BY (shift.closed_at IS NULL) DESC, shift.opened_at DESC, shift.id LIMIT $6 OFFSET $7
      `, [...params, filters.limit, (filters.page - 1) * filters.limit]);
      return { items: rows.map(asShift), total: count?.total ?? 0, hasOpenShift: count?.hasOpenShift ?? false,
        page: filters.page, limit: filters.limit };
    });
  }

  open(user: Identity, business: string, body: z.output<typeof openShift>) {
    return this.workspace.inBusiness(user, business, 'cash.register', async (client) => {
      await assertLocation(client, business, 'branches', body.branchId);
      return postedShift(client, business, 'SELECT open_cash_register($1,$2,$3,$4,$5) AS id',
        [business, body.branchId, body.label, decimalToInteger(body.opening, 2).toString(), body.clientId]);
    });
  }

  close(user: Identity, business: string, shift: string, body: z.output<typeof closeShift>) {
    return this.workspace.inBusiness(user, business, 'cash.register', (client) =>
      postedShift(client, business, 'SELECT close_cash_register($1,$2,$3,$4) AS id',
        [business, shift, decimalToInteger(body.counted, 2).toString(), body.clientId]));
  }

  transfers(user: Identity, business: string, shift: string, filters: z.output<typeof transfersQuery>) {
    return this.workspace.inBusiness(user, business, ['cash.register', 'accounting.read'], async (client) => {
      const scope = [business, shift];
      const { rowCount } = await client.query('SELECT 1 FROM cash_register_shifts WHERE (business_id, id) = ($1, $2)', scope);
      if (!rowCount) missing('Register shift not found.');
      const { rows: [count] } = await client.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM cash_register_transfers WHERE (business_id, shift_id) = ($1, $2)', scope);
      const { rows } = await client.query<Transfer>(`${transferProjection} WHERE (t.business_id, t.shift_id) = ($1, $2)
        ORDER BY t.created_at DESC, t.id DESC LIMIT $3 OFFSET $4`, [...scope, filters.limit, (filters.page - 1) * filters.limit]);
      return { items: rows.map(asTransfer), total: count?.total ?? 0, ...filters };
    });
  }

  postTransfer(user: Identity, business: string, shift: string, body: z.output<typeof newTransfer> | z.output<typeof reverseTransfer>, reverse?: string) {
    return this.workspace.inBusiness(user, business, 'cash.register', async (client) => {
      try {
        const { rows: [saved] } = await client.query<{ id: string }>('SELECT post_cash_register_transfer($1,$2,$3,$4,$5,$6,$7) AS id',
          [business, shift, 'direction' in body ? body.direction : null,
            'amount' in body ? decimalToInteger(body.amount, 2).toString() : null, body.reason, body.clientId, reverse ?? null]);
        const { rows: [transfer] } = await client.query<Transfer>(`${transferProjection} WHERE (t.business_id, t.id) = ($1, $2)`,
          [business, saved?.id]);
        if (!transfer) throw new Error('Cash transfer did not return a record.');
        return asTransfer(transfer);
      } catch (error) {
        return registerError(error);
      }
    });
  }
}

@ApiTags('Cash registers')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@Controller('businesses/:businessId/cash-registers')
export class CashRegisterController {
  constructor(@Inject(CashRegisterService) private readonly registers: CashRegisterService) {}

  @Get('shifts')
  async list(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    return { data: await this.registers.list(user, parse(id, business), parse(registerQuery, query)) };
  }

  @Post('shifts')
  @describeBody(openShift)
  async open(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() body: unknown) {
    return { data: await this.registers.open(user, parse(id, business), parse(openShift, body)) };
  }

  @Post('shifts/:shiftId/close')
  @describeBody(closeShift)
  async close(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('shiftId') shift: string, @Body() body: unknown) {
    return { data: await this.registers.close(user, parse(id, business), parse(id, shift), parse(closeShift, body)) };
  }

  @Get('shifts/:shiftId/transfers')
  async transfers(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('shiftId') shift: string, @Query() query: unknown) {
    return { data: await this.registers.transfers(user, parse(id, business), parse(id, shift), parse(transfersQuery, query)) };
  }

  @Post('shifts/:shiftId/transfers')
  @describeBody(newTransfer)
  async transfer(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('shiftId') shift: string, @Body() body: unknown) {
    return { data: await this.registers.postTransfer(user, parse(id, business), parse(id, shift), parse(newTransfer, body)) };
  }

  @Post('shifts/:shiftId/transfers/:transferId/reverse')
  @describeBody(reverseTransfer)
  async reverse(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('shiftId') shift: string,
    @Param('transferId') transfer: string, @Body() body: unknown) {
    return { data: await this.registers.postTransfer(user, parse(id, business), parse(id, shift), parse(reverseTransfer, body), parse(id, transfer)) };
  }
}
