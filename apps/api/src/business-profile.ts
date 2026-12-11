import { Body, Controller, Get, Inject, Param, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { countryCode, id, label, timeZone } from './contracts.js';
import { describeBody } from './controllers.js';
import { conflict, missing, parse } from './errors.js';
import { audit, WorkspaceService } from './workspace.js';

const optionalText = (max: number) => z.string().trim().max(max).nullable()
  .transform((value) => value || null);

export const businessProfileUpdate = z.strictObject({
  name: label,
  country: countryCode,
  timeZone,
  address: optionalText(500),
  phone: optionalText(40),
  email: z.email().max(254).nullable(),
  taxNumber: optionalText(120),
  invoicePrefix: z.string().trim().regex(/^[A-Z0-9][A-Z0-9-]{0,11}$/),
  version: z.number().int().min(0).max(2_147_483_646),
});

const profileColumns = `name, country, currency, time_zone AS "timeZone", address, phone, email,
  tax_number AS "taxNumber", invoice_prefix AS "invoicePrefix", profile_version AS version`;

@ApiTags('Business profile')
@ApiBearerAuth()
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/profile')
export class BusinessProfileController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get()
  @ApiOperation({ summary: 'Read the editable business profile' })
  read(@CurrentIdentity() user: Identity, @Param('businessId') business: string) {
    const scope = parse(id, business);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      const { rows: [data] } = await client.query(`SELECT ${profileColumns} FROM businesses WHERE id = $1`, [scope]);
      if (!data) missing('Business not found.');
      return { data };
    });
  }

  @Put()
  @ApiOperation({ summary: 'Update the business profile at its current version' })
  @describeBody(businessProfileUpdate)
  save(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() input: unknown) {
    const scope = parse(id, business);
    const body = parse(businessProfileUpdate, input);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      const { rows: [data] } = await client.query(`
        UPDATE businesses SET name = $2, country = $3, time_zone = $4, address = $5, phone = $6,
          email = $7, tax_number = $8, invoice_prefix = $9,
          profile_version = profile_version + 1, updated_at = now()
        WHERE id = $1 AND profile_version = $10
        RETURNING ${profileColumns}`,
      [scope, body.name, body.country, body.timeZone, body.address, body.phone, body.email,
        body.taxNumber, body.invoicePrefix, body.version]);
      if (!data) conflict('PROFILE_CHANGED', 'The business profile changed. Reload it before saving.');
      await audit(client, { businessId: scope, actorId: user.id, action: 'update', entityType: 'business',
        entityId: scope, details: { profileVersion: data.version } });
      return { data };
    });
  }
}
