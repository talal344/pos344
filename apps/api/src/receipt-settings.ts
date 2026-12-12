import { Body, Controller, Get, Inject, Param, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id } from './contracts.js';
import { describeBody } from './controllers.js';
import { conflict, missing, parse } from './errors.js';
import { audit, WorkspaceService } from './workspace.js';

const optionalText = (max: number) => z.string().trim().max(max).nullable()
  .transform((value) => value || null);

export const receiptSettingsUpdate = z.strictObject({
  header: optionalText(200),
  footer: optionalText(500),
  showContact: z.boolean(),
  paperWidth: z.union([z.literal(58), z.literal(80)]),
  version: z.number().int().min(0).max(2_147_483_646),
});

const receiptColumns = `receipt_header AS header, receipt_footer AS footer,
  receipt_show_contact AS "showContact", receipt_paper_width AS "paperWidth",
  receipt_version AS version`;

@ApiTags('Receipt settings')
@ApiBearerAuth()
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/receipt-settings')
export class ReceiptSettingsController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get()
  @ApiOperation({ summary: 'Read invoice and receipt settings' })
  read(@CurrentIdentity() user: Identity, @Param('businessId') business: string) {
    const scope = parse(id, business);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      const { rows: [data] } = await client.query(`SELECT ${receiptColumns} FROM businesses WHERE id = $1`, [scope]);
      if (!data) missing('Business not found.');
      return { data };
    });
  }

  @Put()
  @ApiOperation({ summary: 'Update invoice and receipt settings at their current version' })
  @describeBody(receiptSettingsUpdate)
  save(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() input: unknown) {
    const scope = parse(id, business);
    const body = parse(receiptSettingsUpdate, input);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      const { rows: [data] } = await client.query(`
        UPDATE businesses SET receipt_header = $2, receipt_footer = $3, receipt_show_contact = $4,
          receipt_paper_width = $5, receipt_version = receipt_version + 1, updated_at = now()
        WHERE id = $1 AND receipt_version = $6
        RETURNING ${receiptColumns}`,
      [scope, body.header, body.footer, body.showContact, body.paperWidth, body.version]);
      if (!data) conflict('RECEIPT_SETTINGS_CHANGED', 'Receipt settings changed. Reload them before saving.');
      await audit(client, { businessId: scope, actorId: user.id, action: 'update', entityType: 'receipt_settings',
        entityId: scope, details: { receiptVersion: data.version } });
      return { data };
    });
  }
}
