import { Body, Controller, Get, Inject, Param, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id, industryConfiguration } from './contracts.js';
import { describeBody } from './controllers.js';
import { ApiError, conflict, missing, parse } from './errors.js';
import { WorkspaceService } from './workspace.js';

@ApiTags('Industry configuration')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller()
export class IndustrySettingsController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get('industry-presets')
  async presets(@CurrentIdentity() user: Identity) {
    return { data: await this.workspace.industryPresets(user) };
  }

  @Get('businesses/:businessId/industry')
  settings(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string) {
    const scope = parse(id, businessId);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      const { rows: [data] } = await client.query(`
        SELECT industry AS category, industry_preset_key(industry) AS preset,
          industry_version AS version, business_enabled_modules(id) AS modules FROM businesses WHERE id = $1
      `, [scope]);
      if (!data) missing('Business not found.');
      return { data };
    });
  }

  @Put('businesses/:businessId/industry')
  @describeBody(industryConfiguration)
  save(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string, @Body() input: unknown) {
    const scope = parse(id, businessId);
    const body = parse(industryConfiguration, input);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      try {
        const { rows: [data] } = await client.query('SELECT set_business_industry_configuration($1,$2,$3,$4) AS version',
          [scope, body.preset, body.modules, body.version]);
        return { data };
      } catch (error) {
        const state = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (state === 'P0501') conflict('INDUSTRY_SETTINGS_CHANGED', 'Industry settings changed. Reload before saving.');
        if (state === 'P0502') throw new ApiError(400, 'UNKNOWN_INDUSTRY_MODULE', 'Choose a listed preset and modules.');
        if (state === 'P0503') conflict('INDUSTRY_DEPENDENCY', error instanceof Error ? error.message : 'Resolve the module’s active records first.');
        throw error;
      }
    });
  }
}
