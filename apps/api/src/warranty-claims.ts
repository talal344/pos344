import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id, label, page } from './contracts.js';
import { assertElectronics } from './electronics.js';
import { missing, parse } from './errors.js';
import { WorkspaceService } from './workspace.js';

const listQuery = z.strictObject({
  q: z.string().trim().max(80).default(''),
  state: z.enum(['all', 'open', 'resolved', 'rejected']).default('open'),
  page,
});
const intake = z.strictObject({ saleId: id, sku: label.max(64), serial: label.max(80), clientId: id,
  reason: z.string().trim().min(1).max(500) });
const transition = z.strictObject({ version: z.number().int().min(1).max(2_147_483_646),
  status: z.enum(['in_repair', 'resolved', 'rejected']), note: z.string().trim().min(1).max(500) });
const pageSize = 20;
const claimColumns = `c.id, c.sale_id AS "saleId", s.number AS "receiptNumber", c.sku, c.serial,
  c.product_name AS "productName", c.status, c.version, c.updated_at AS "updatedAt"`;
const claimTable = `FROM warranty_claims c JOIN sales s ON (s.business_id, s.id) = (c.business_id, c.sale_id)`;

@ApiTags('Warranty claims')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/electronics/claims')
export class WarrantyClaimsController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get()
  list(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Query() input: unknown) {
    const business = parse(id, target);
    const { q, state, page: number } = parse(listQuery, input);
    return this.workspace.inBusiness(user, business, 'sales.read', async (client) => {
      await assertElectronics(client, business);
      const { rows } = await client.query(`
        SELECT ${claimColumns} ${claimTable}
        WHERE c.business_id = $1 AND ($2 = '' OR lower(c.serial) = lower($2) OR lower(s.number) = lower($2))
          AND ($3 = 'all' OR c.status = $3 OR ($3 = 'open' AND c.status IN ('received', 'in_repair')))
        ORDER BY c.updated_at DESC, c.id DESC LIMIT $4 OFFSET $5
      `, [business, q, state, pageSize + 1, (number - 1) * pageSize]);
      return { data: { items: rows.slice(0, pageSize), hasMore: rows.length > pageSize } };
    });
  }

  @Get(':claimId')
  get(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Param('claimId') claim: string) {
    const business = parse(id, target);
    const claimId = parse(id, claim);
    return this.workspace.inBusiness(user, business, 'sales.read', async (client) => {
      await assertElectronics(client, business);
      const { rows: [row] } = await client.query(`
        SELECT ${claimColumns}, (SELECT jsonb_agg(jsonb_build_object('version', e.version, 'status', e.status,
          'note', e.note, 'createdAt', e.created_at) ORDER BY e.version)
          FROM warranty_claim_events e WHERE (e.business_id,e.claim_id) = (c.business_id,c.id)) AS events
        ${claimTable} WHERE (c.business_id,c.id) = ($1,$2)
      `, [business, claimId]);
      if (!row) missing('Warranty claim not found.');
      return { data: row };
    });
  }

  @Post()
  open(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Body() input: unknown) {
    const business = parse(id, target);
    const { saleId, sku, serial, clientId, reason } = parse(intake, input);
    return this.workspace.inBusiness(user, business, 'sales.write', async (client) => {
      const { rows: [record] } = await client.query<{ id: string }>(
        'SELECT open_warranty_claim($1,$2,$3,$4,$5,$6) AS id', [business, saleId, sku, serial, clientId, reason]);
      return { data: record };
    });
  }

  @Post(':claimId/status')
  @HttpCode(200)
  change(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Param('claimId') claim: string, @Body() input: unknown) {
    const business = parse(id, target);
    const claimId = parse(id, claim);
    const { version, status, note } = parse(transition, input);
    return this.workspace.inBusiness(user, business, 'sales.write', async (client) => {
      await client.query('SELECT update_warranty_claim($1,$2,$3,$4,$5)', [business, claimId, version, status, note]);
      return { data: { id: claimId } };
    });
  }
}
