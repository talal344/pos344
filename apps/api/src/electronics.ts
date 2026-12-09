import { Controller, Get, Inject, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id, label, page } from './contracts.js';
import { missing, parse } from './errors.js';
import { WorkspaceService } from './workspace.js';

const lookup = z.strictObject({ serial: label.max(80), page });
const pageSize = 20;

export async function assertElectronics(client: PoolClient, business: string) {
  const { rows: [scope] } = await client.query<{ electronics: boolean }>('SELECT is_electronics_business($1) AS electronics', [business]);
  if (!scope?.electronics) missing('Warranty tools are available for electronics businesses.');
}

@ApiTags('Electronics')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/electronics/warranties')
export class ElectronicsController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get()
  lookup(@CurrentIdentity() user: Identity, @Param('businessId') target: string, @Query() query: unknown) {
    const businessId = parse(id, target);
    const { serial, page } = parse(lookup, query);
    return this.workspace.inBusiness(user, businessId, 'sales.read', async (client) => {
      await assertElectronics(client, businessId);
      const { rows } = await client.query(`
        SELECT sale_id AS "saleId", receipt_number AS "receiptNumber", product_name AS "productName",
          sku, serial, sold_on AS "soldOn", covered_through AS "coveredThrough", warranty_days AS "warrantyDays", status
        FROM lookup_electronics_warranties($1,$2,$3)
      `, [businessId, serial, (page - 1) * pageSize]);
      return { data: { items: rows.slice(0, pageSize), hasMore: rows.length > pageSize } };
    });
  }
}
