import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { Body, Controller, Get, Inject, Injectable, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { offlineSalePayload } from '@pos-pro/sync-engine';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { id, page, type saleCreate } from './contracts.js';
import { describeBody } from './controllers.js';
import { ApiError, conflict, missing, parse } from './errors.js';
import { readOfflineCatalog } from './products.js';
import { amountFromMinor, decimalToInteger, WorkspaceService } from './workspace.js';

const register = z.strictObject({ id, label: z.string().trim().min(1).max(60), publicKey: z.string().regex(/^[A-Za-z0-9+/=]{100,160}$/) });
const change = z.strictObject({ approve: z.boolean() });
const prepare = z.strictObject({ deviceId: id, warehouseId: id });
const conflictReport = z.strictObject({ clientId: id, reason: z.string().trim().min(1).max(500),
  total: z.string().regex(/^\d{1,17}\.\d{2}$/).refine((value) => /[1-9]/.test(value)) });
const resolve = z.strictObject({ resolution: z.string().trim().min(1).max(500) });
const conflictQuery = z.strictObject({ clientId: id.optional(), page });
type Lease = { id: string; branchId: string; warehouseId: string; issuedAt: Date; expiresAt: Date };
type ConflictRow = { clientId: string; reason: string; total: string; createdAt: string; resolution: string | null };

function keyFromBrowser(value: string) {
  const key = createPublicKey({ key: Buffer.from(value, 'base64'), format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('Invalid device key.');
  return key;
}

function syncFailure(error: unknown): never {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  if (code === 'P0451') conflict('DEVICE_ID_CONFLICT', 'This device registration already has a different identity.');
  if (code === 'P0452') missing('Device, warehouse or review record is unavailable.');
  if (code === 'P0453') conflict('DEVICE_APPROVAL_REQUIRED', 'A manager must approve this browser before offline checkout.');
  if (code === 'P0454') conflict('SALE_REVIEWED', 'This sale has already posted or been resolved.');
  throw error;
}

export async function assertOfflineSale(client: PoolClient, businessId: string, sale: z.output<typeof saleCreate>) {
  if (!sale.offline) return;
  const proof = sale.offline;
  const { rows: [device] } = await client.query<{ key: string | null }>(
    'SELECT offline_lease_device_key($1,$2,$3,$4) AS key', [businessId, proof.leaseId, sale.warehouseId, proof.signedAt]);
  if (!device?.key) conflict('OFFLINE_LEASE_UNAVAILABLE', 'The offline authorization expired or this device is no longer approved.');
  if (!('payment' in sale) || sale.payment.method !== 'cash') throw new Error('Expected a validated cash command.');
  const message = offlineSalePayload(businessId.toLowerCase(), proof, sale, sale.payment.amount);
  const valid = verify('sha256', Buffer.from(message), { key: keyFromBrowser(device.key), dsaEncoding: 'ieee-p1363' },
    Buffer.from(proof.signature, 'base64'));
  if (!valid) conflict('OFFLINE_SIGNATURE_INVALID', 'The offline checkout signature could not be verified.');
}

@Injectable()
export class OfflineSyncService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  devices(user: Identity, business: string) {
    return this.workspace.inBusiness(user, business, ['sales.write', 'settings.manage'], async (client) => {
      const { rows } = await client.query(`
        SELECT id, user_id AS "userId", label, registered_at AS "registeredAt", approved_at AS "approvedAt", revoked_at AS "revokedAt"
        FROM offline_devices WHERE business_id = $1 ORDER BY revoked_at NULLS FIRST, registered_at DESC, id`, [business]);
      return rows;
    });
  }

  register(user: Identity, business: string, body: z.output<typeof register>) {
    return this.workspace.inBusiness(user, business, 'sales.write', async (client) => {
      try { keyFromBrowser(body.publicKey); }
      catch { throw new ApiError(400, 'INVALID_DEVICE_KEY', 'Generate a valid browser device key.'); }
      try {
        await client.query('SELECT register_offline_device($1,$2,$3,$4)', [business, body.id, body.label, body.publicKey]);
        return { id: body.id };
      } catch (error) { syncFailure(error); }
    });
  }

  change(user: Identity, business: string, device: string, approve: boolean) {
    return this.workspace.inBusiness(user, business, 'settings.manage', async (client) => {
      try {
        await client.query('SELECT set_offline_device_status($1,$2,$3)', [business, device, approve]);
        return { id: device };
      } catch (error) { syncFailure(error); }
    });
  }

  prepare(user: Identity, businessId: string, body: z.output<typeof prepare>) {
    return this.workspace.inBusiness(user, businessId, 'sales.write', async (client) => {
      await client.query('SELECT require_checkout_access($1, true)', [businessId]);
      const encoded = process.env.POS_OFFLINE_SIGNING_KEY;
      if (!encoded) throw new ApiError(503, 'OFFLINE_SIGNING_UNAVAILABLE', 'The server needs an offline signing key before preparing a device.');
      const privateKey = createPrivateKey({ key: Buffer.from(encoded, 'base64'), format: 'der', type: 'pkcs8' });
      if (privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('Invalid offline signing key configuration.');
      const publicKey = createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).toString('base64');
      try {
        const { rows: [lease] } = await client.query<Lease>(`
          SELECT id, branch_id AS "branchId", warehouse_id AS "warehouseId", issued_at AS "issuedAt", expires_at AS "expiresAt"
          FROM issue_offline_lease($1,$2,$3)`, [businessId, body.deviceId, body.warehouseId]);
        if (!lease) throw new Error('Offline authorization did not return a lease.');
        const { rows: [details] } = await client.query(`
          SELECT b.id, b.name, b.industry AS category, business_enabled_modules(b.id) AS modules,
            b.country, b.currency, b.time_zone AS "timeZone", b.tax_rate_bps AS "taxRateBps",
            json_build_object('id', site.id, 'name', site.name, 'code', site.code) AS branch,
            json_build_object('id', w.id, 'name', w.name, 'code', w.code) AS warehouse
          FROM warehouses w JOIN businesses b ON b.id = w.business_id
          JOIN branches site ON (site.business_id, site.id) = (w.business_id, w.branch_id)
          WHERE (w.business_id, w.id) = ($1,$2)`, [businessId, body.warehouseId]);
        const { branch, warehouse, ...business } = details;
        const catalog = await readOfflineCatalog(client, businessId, body.warehouseId);
        const payload = JSON.stringify({ version: 1, ...lease, userId: user.id, deviceId: body.deviceId,
          scope: { business, branch, warehouse }, catalog });
        const signature = sign('sha256', Buffer.from(payload), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
        return { payload, publicKey, signature };
      } catch (error) { syncFailure(error); }
    });
  }

  conflicts(user: Identity, business: string, query: z.output<typeof conflictQuery>) {
    return this.workspace.inBusiness(user, business, ['sales.write', 'settings.manage'], async (client) => {
      const { rows } = await client.query<ConflictRow>(`
        SELECT client_id AS "clientId", reason, amount_minor AS total, created_at AS "createdAt", resolution
        FROM sale_sync_conflicts WHERE business_id = $1 AND ($2::uuid IS NULL OR client_id = $2)
        ORDER BY resolved_at NULLS FIRST, created_at DESC, client_id LIMIT 20 OFFSET $3`, [business, query.clientId ?? null, (query.page - 1) * 20]);
      return rows.map(({ total, ...row }) => ({ ...row, total: amountFromMinor(total) }));
    });
  }

  report(user: Identity, business: string, body: z.output<typeof conflictReport>) {
    return this.workspace.inBusiness(user, business, 'sales.write', async (client) => {
      await client.query('SELECT report_sale_sync_conflict($1,$2,$3,$4)',
        [business, body.clientId, body.reason, decimalToInteger(body.total, 2).toString()]);
      return { id: body.clientId };
    });
  }

  resolve(user: Identity, business: string, command: string, note: string) {
    return this.workspace.inBusiness(user, business, 'settings.manage', async (client) => {
      try {
        await client.query('SELECT resolve_sale_sync_conflict($1,$2,$3)', [business, command, note]);
        return { id: command };
      } catch (error) { syncFailure(error); }
    });
  }
}

@ApiTags('Offline synchronization')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/offline-sync')
export class OfflineSyncController {
  constructor(@Inject(OfflineSyncService) private readonly sync: OfflineSyncService) {}

  @Get('devices')
  async devices(@CurrentIdentity() user: Identity, @Param('businessId') business: string) {
    return { data: await this.sync.devices(user, parse(id, business)) };
  }

  @Post('devices')
  @describeBody(register)
  async register(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() body: unknown) {
    return { data: await this.sync.register(user, parse(id, business), parse(register, body)) };
  }

  @Put('devices/:deviceId')
  async change(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('deviceId') device: string, @Body() body: unknown) {
    return { data: await this.sync.change(user, parse(id, business), parse(id, device), parse(change, body).approve) };
  }

  @Post('prepare')
  @describeBody(prepare)
  async prepare(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() body: unknown) {
    return { data: await this.sync.prepare(user, parse(id, business), parse(prepare, body)) };
  }

  @Get('conflicts')
  async conflicts(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    return { data: await this.sync.conflicts(user, parse(id, business), parse(conflictQuery, query)) };
  }

  @Post('conflicts')
  @describeBody(conflictReport)
  async report(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() body: unknown) {
    return { data: await this.sync.report(user, parse(id, business), parse(conflictReport, body)) };
  }

  @Put('conflicts/:commandId')
  async resolve(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('commandId') command: string, @Body() body: unknown) {
    return { data: await this.sync.resolve(user, parse(id, business), parse(id, command), parse(resolve, body).resolution) };
  }
}
