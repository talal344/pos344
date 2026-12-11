import { Controller, Get, Inject, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id, limit, page } from './contracts.js';
import { parse } from './errors.js';
import { WorkspaceService } from './workspace.js';

const day = z.iso.date().refine((value) => value >= '0001-01-01');
export const auditLogQuery = z.strictObject({
  from: day,
  through: day,
  actorId: id.optional(),
  action: z.string().trim().min(1).max(80).optional(),
  entityType: z.string().trim().min(1).max(80).optional(),
  page,
  limit,
}).refine(({ from, through }) => through >= from && Date.parse(through) - Date.parse(from) < 366 * 86_400_000,
  'Choose up to 366 business dates.');

@ApiTags('Audit logs')
@ApiBearerAuth()
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/audit-logs')
export class AuditLogsController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get()
  @ApiOperation({ summary: 'List audit log entries in the business period' })
  list(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    const scope = parse(id, business);
    const filters = parse(auditLogQuery, query);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      const { rows: [row] } = await client.query<{ data: Record<string, unknown> }>(
        'SELECT pos.list_audit_logs($1,$2,$3,$4,$5,$6,$7,$8) AS data',
        [scope, filters.from, filters.through, filters.actorId ?? null, filters.action ?? null,
          filters.entityType ?? null, filters.limit, (filters.page - 1) * filters.limit]);
      if (!row) throw new Error('Audit log list did not return a result.');
      return { data: { ...filters, ...row.data } };
    });
  }
}
