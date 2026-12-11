import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id, label } from './contracts.js';
import { describeBody } from './controllers.js';
import { ApiError, conflict, missing, parse } from './errors.js';
import { WorkspaceService } from './workspace.js';

export const memberCreate = z.strictObject({
  email: z.email().max(254),
  roleId: id,
});
export const memberUpdate = z.strictObject({
  roleId: id.optional(),
  status: z.enum(['active', 'suspended']).optional(),
}).refine((input) => input.roleId !== undefined || input.status !== undefined,
  'Choose a role or status change.');
const permissionKeys = z.array(z.string().regex(/^[a-z]+\.[a-z]+$/)).max(32)
  .refine((values) => new Set(values).size === values.length, 'Choose each permission once.');
export const roleCreate = z.strictObject({ name: label, permissions: permissionKeys });
export const roleUpdate = z.strictObject({
  name: label.optional(),
  permissions: permissionKeys.optional(),
}).refine((input) => input.name !== undefined || input.permissions !== undefined,
  'Enter a name or permission change.');

function mapMemberError(error: unknown): never {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  if (code === 'P0611') {
    throw new ApiError(404, 'USER_NOT_FOUND',
      'No POS Pro account exists for this email. Ask them to create an account first, then add them.');
  }
  if (code === 'P0612' || code === 'P0622') missing('Role not found.');
  if (code === 'P0613') conflict('ALREADY_MEMBER', 'This user is already a member. Reactivate them instead if suspended.');
  if (code === 'P0614') missing('Member not found.');
  if (code === 'P0615') throw new ApiError(400, 'CANNOT_SUSPEND_SELF', 'You cannot suspend your own membership.');
  if (code === 'P0616') {
    conflict('LAST_SETTINGS_ADMIN', 'The business must keep at least one active member who can manage settings.');
  }
  if (code === 'P0621') throw new ApiError(400, 'UNKNOWN_PERMISSION', 'Choose permissions from the catalog.');
  if (code === 'P0623') {
    throw new ApiError(400, 'OWNER_PERMISSION_REQUIRED', 'Business Owner must keep the settings permission.');
  }
  if (code === 'P0625') conflict('SYSTEM_ROLE', 'Built-in roles cannot be renamed or deleted.');
  if (code === 'P0626') conflict('ROLE_IN_USE', 'This role still has members. Move them to another role first.');
  if (code === '23505') conflict('ROLE_NAME_USED', 'Another role already uses this name.');
  throw error;
}

@ApiTags('Users and roles')
@ApiBearerAuth()
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@UseGuards(AuthGuard)
@Controller('businesses/:businessId')
export class MembersController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get('members')
  @ApiOperation({ summary: 'List business members with roles and status' })
  members(@CurrentIdentity() user: Identity, @Param('businessId') business: string) {
    const scope = parse(id, business);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      const { rows: [row] } = await client.query<{ data: unknown }>(
        'SELECT pos.list_business_members($1) AS data', [scope]);
      return { data: row?.data ?? [] };
    });
  }

  @Post('members')
  @ApiOperation({ summary: 'Add an existing POS Pro user to the business by email' })
  @describeBody(memberCreate)
  addMember(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() input: unknown) {
    const scope = parse(id, business);
    const body = parse(memberCreate, input);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      try {
        const { rows: [row] } = await client.query<{ userId: string }>(
          'SELECT pos.add_business_member($1,$2,$3) AS "userId"', [scope, body.email, body.roleId]);
        return { data: row };
      } catch (error) {
        return mapMemberError(error);
      }
    });
  }

  @Patch('members/:userId')
  @ApiParam({ name: 'userId', type: String, format: 'uuid' })
  @ApiOperation({ summary: 'Change a member role or suspend/reactivate the membership' })
  @describeBody(memberUpdate)
  updateMember(@CurrentIdentity() user: Identity, @Param('businessId') business: string,
    @Param('userId') member: string, @Body() input: unknown) {
    const scope = parse(id, business);
    const body = parse(memberUpdate, input);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      try {
        await client.query('SELECT pos.update_business_member($1,$2,$3,$4)',
          [scope, parse(id, member), body.roleId ?? null, body.status ?? null]);
        return { data: { userId: member } };
      } catch (error) {
        return mapMemberError(error);
      }
    });
  }

  @Get('roles')
  @ApiOperation({ summary: 'List roles, their permissions and the permission catalog' })
  roles(@CurrentIdentity() user: Identity, @Param('businessId') business: string) {
    const scope = parse(id, business);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      const { rows: [row] } = await client.query<{ data: unknown }>(
        'SELECT pos.list_business_roles($1) AS data', [scope]);
      return { data: row?.data ?? { roles: [], permissions: [] } };
    });
  }

  @Post('roles')
  @ApiOperation({ summary: 'Create a custom role' })
  @describeBody(roleCreate)
  createRole(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() input: unknown) {
    const scope = parse(id, business);
    const body = parse(roleCreate, input);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      try {
        const { rows: [row] } = await client.query<{ id: string }>(
          'SELECT pos.create_business_role($1,$2,$3) AS id', [scope, body.name, body.permissions]);
        return { data: row };
      } catch (error) {
        return mapMemberError(error);
      }
    });
  }

  @Patch('roles/:roleId')
  @ApiParam({ name: 'roleId', type: String, format: 'uuid' })
  @ApiOperation({ summary: 'Rename a custom role or replace its permissions' })
  @describeBody(roleUpdate)
  updateRole(@CurrentIdentity() user: Identity, @Param('businessId') business: string,
    @Param('roleId') role: string, @Body() input: unknown) {
    const scope = parse(id, business);
    const body = parse(roleUpdate, input);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      try {
        await client.query('SELECT pos.update_business_role($1,$2,$3,$4)',
          [scope, parse(id, role), body.name ?? null, body.permissions ?? null]);
        return { data: { id: role } };
      } catch (error) {
        return mapMemberError(error);
      }
    });
  }

  @Delete('roles/:roleId')
  @ApiParam({ name: 'roleId', type: String, format: 'uuid' })
  @ApiOperation({ summary: 'Delete an unused custom role' })
  deleteRole(@CurrentIdentity() user: Identity, @Param('businessId') business: string,
    @Param('roleId') role: string) {
    const scope = parse(id, business);
    return this.workspace.inBusiness(user, scope, 'settings.manage', async (client) => {
      try {
        await client.query('SELECT pos.delete_business_role($1,$2)', [scope, parse(id, role)]);
        return { data: { id: role } };
      } catch (error) {
        return mapMemberError(error);
      }
    });
  }
}
