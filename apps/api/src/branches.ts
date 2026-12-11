import { Body, Controller, Get, Inject, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id, label } from './contracts.js';
import { describeBody } from './controllers.js';
import { conflict, missing, parse } from './errors.js';
import { audit, WorkspaceService } from './workspace.js';

const branchCode = z.string().trim().regex(/^[A-Z0-9][A-Z0-9-]{0,15}$/,
  'Use up to 16 uppercase letters, digits, or hyphens.');
const optionalText = (max: number) => z.string().trim().max(max).nullable()
  .transform((value) => value || null);

export const branchCreate = z.strictObject({
  name: label,
  code: branchCode,
  address: optionalText(500),
  phone: optionalText(40),
  warehouseName: label.default('Main Warehouse'),
});
export const branchUpdate = z.strictObject({
  name: label,
  code: branchCode,
  address: optionalText(500),
  phone: optionalText(40),
});

const branchColumns = `branch.id, branch.name, branch.code, branch.address, branch.phone,
  (SELECT count(*)::integer FROM warehouses warehouse
   WHERE (warehouse.business_id, warehouse.branch_id) = (branch.business_id, branch.id)) AS warehouses`;

function duplicateCode(error: unknown): never {
  if (error && typeof error === 'object' && 'code' in error && error.code === '23505') {
    conflict('BRANCH_CODE_USED', 'Another branch already uses this code.');
  }
  throw error;
}

@ApiTags('Branches')
@ApiBearerAuth()
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/branches')
export class BranchesController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get()
  @ApiOperation({ summary: 'List branches with contact details and warehouse counts' })
  list(@CurrentIdentity() user: Identity, @Param('businessId') business: string) {
    const scope = parse(id, business);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      const { rows } = await client.query(
        `SELECT ${branchColumns} FROM branches branch WHERE branch.business_id = $1
         ORDER BY branch.created_at, branch.id`, [scope]);
      return { data: rows };
    });
  }

  @Post()
  @ApiOperation({ summary: 'Create a branch with its first warehouse' })
  @describeBody(branchCreate)
  create(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() input: unknown) {
    const scope = parse(id, business);
    const body = parse(branchCreate, input);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      try {
        const { rows: [branch] } = await client.query<{ id: string }>(`
          INSERT INTO branches (business_id, name, code, address, phone)
          VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [scope, body.name, body.code, body.address, body.phone]);
        if (!branch) throw new Error('Branch creation did not return an ID.');
        // Warehouse codes are unique per business, so the first warehouse
        // takes the branch code (suffixing if a warehouse already uses it).
        let warehouseCode = body.code;
        for (let suffix = 2; ; suffix += 1) {
          const { rowCount } = await client.query(
            'SELECT id FROM warehouses WHERE business_id = $1 AND code = $2', [scope, warehouseCode]);
          if (!rowCount) break;
          warehouseCode = `${body.code}-${suffix}`;
        }
        await client.query(`
          INSERT INTO warehouses (business_id, branch_id, name, code) VALUES ($1,$2,$3,$4)`,
        [scope, branch.id, body.warehouseName, warehouseCode]);
        await audit(client, { businessId: scope, actorId: user.id, action: 'create', entityType: 'branch',
          entityId: branch.id, details: { code: body.code } });
        const { rows: [data] } = await client.query(
          `SELECT ${branchColumns} FROM branches branch WHERE (branch.business_id, branch.id) = ($1,$2)`,
          [scope, branch.id]);
        return { data };
      } catch (error) {
        return duplicateCode(error);
      }
    });
  }

  @Patch(':branchId')
  @ApiParam({ name: 'branchId', type: String, format: 'uuid' })
  @ApiOperation({ summary: 'Update branch name, code and contact details' })
  @describeBody(branchUpdate)
  update(@CurrentIdentity() user: Identity, @Param('businessId') business: string,
    @Param('branchId') branch: string, @Body() input: unknown) {
    const scope = parse(id, business);
    const branchId = parse(id, branch);
    const body = parse(branchUpdate, input);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      try {
        const { rows: [updated] } = await client.query<{ id: string }>(`
          UPDATE branches SET name = $3, code = $4, address = $5, phone = $6
          WHERE business_id = $1 AND id = $2 RETURNING id`,
        [scope, branchId, body.name, body.code, body.address, body.phone]);
        if (!updated) missing('Branch not found.');
        await audit(client, { businessId: scope, actorId: user.id, action: 'update', entityType: 'branch',
          entityId: branchId, details: { code: body.code } });
        const { rows: [data] } = await client.query(
          `SELECT ${branchColumns} FROM branches branch WHERE (branch.business_id, branch.id) = ($1,$2)`,
          [scope, branchId]);
        return { data };
      } catch (error) {
        return duplicateCode(error);
      }
    });
  }
}
