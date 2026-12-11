import { Body, Controller, Get, Inject, Param, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id } from './contracts.js';
import { describeBody } from './controllers.js';
import { missing, parse } from './errors.js';
import { audit, WorkspaceService } from './workspace.js';

export const paymentMethodsUpdate = z.strictObject({
  card: z.boolean(),
  bankTransfer: z.boolean(),
  onAccount: z.boolean(),
});

const methodOrder = ['cash', 'card', 'bank_transfer', 'on_account'];

@ApiTags('Payment methods')
@ApiBearerAuth()
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/payment-methods')
export class PaymentMethodsController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get()
  @ApiOperation({ summary: 'Read which checkout payment methods are enabled' })
  read(@CurrentIdentity() user: Identity, @Param('businessId') business: string) {
    const scope = parse(id, business);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      const { rows } = await client.query<{ method: string; enabled: boolean }>(
        'SELECT method, enabled FROM business_payment_methods WHERE business_id = $1', [scope]);
      if (!rows.length) missing('Business not found.');
      const enabled = new Map(rows.map((row) => [row.method, row.enabled]));
      return { data: { methods: methodOrder.map((method) => ({ method, enabled: enabled.get(method) ?? true })) } };
    });
  }

  @Put()
  @ApiOperation({ summary: 'Enable or disable card, bank transfer and on-account checkout' })
  @describeBody(paymentMethodsUpdate)
  save(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() input: unknown) {
    const scope = parse(id, business);
    const body = parse(paymentMethodsUpdate, input);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      const { rows } = await client.query<{ method: string; enabled: boolean }>(`
        UPDATE business_payment_methods SET enabled = CASE method
          WHEN 'card' THEN $2 WHEN 'bank_transfer' THEN $3 WHEN 'on_account' THEN $4 ELSE enabled END
        WHERE business_id = $1 RETURNING method, enabled`,
      [scope, body.card, body.bankTransfer, body.onAccount]);
      if (!rows.length) missing('Business not found.');
      await audit(client, { businessId: scope, actorId: user.id, action: 'update', entityType: 'payment_methods',
        entityId: scope, details: { ...body } });
      const enabled = new Map(rows.map((row) => [row.method, row.enabled]));
      return { data: { methods: methodOrder.map((method) => ({ method, enabled: enabled.get(method) ?? true })) } };
    });
  }
}
