import { Inject, Injectable } from '@nestjs/common';
import { Database } from '@pos-pro/database';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import type { Identity } from './auth.js';
import type { onboarding } from './contracts.js';
import { ApiError, missing } from './errors.js';

export type LocationOption = { id: string; name: string; code: string };
export type BusinessScope = {
  id: string;
  name: string;
  category: string;
  country: string;
  currency: string;
  timeZone: string;
  role: string;
  permissions: string[];
  branches: Array<LocationOption & { warehouses: LocationOption[] }>;
};
export type Membership = { roleName: string; permissions: string[] };

export function amountFromMinor(input: string | bigint): string {
  const minor = BigInt(input);
  const magnitude = minor < 0n ? -minor : minor;
  return `${minor < 0n ? '-' : ''}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, '0')}`;
}

export function decimalToInteger(input: string, scale: number): bigint {
  const [integer, fraction = ''] = input.split('.');
  if (!integer) throw new Error('Expected a validated decimal string.');
  return BigInt(integer + fraction.padEnd(scale, '0'));
}

export async function assertLocation(client: PoolClient, businessId: string, table: 'branches' | 'warehouses', id: string): Promise<void> {
  const { rowCount } = await client.query(`SELECT id FROM ${table} WHERE business_id = $1 AND id = $2`, [businessId, id]);
  if (!rowCount) missing(table === 'branches' ? 'Branch not found.' : 'Warehouse not found.');
}

async function saveUser(client: PoolClient, identity: Identity): Promise<void> {
  await client.query(`
    INSERT INTO users (id, email, full_name) VALUES ($1, $2, $3)
    ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, full_name = EXCLUDED.full_name, updated_at = now()
    WHERE (users.email, users.full_name) IS DISTINCT FROM (EXCLUDED.email, EXCLUDED.full_name)
  `, [identity.id, identity.email, identity.fullName]);
}

async function listBusinesses(client: PoolClient, userId: string, businessId: string | null = null): Promise<BusinessScope[]> {
  const { rows } = await client.query<BusinessScope>(`
    SELECT b.id, b.name, b.industry AS category, b.country, b.currency, b.time_zone AS "timeZone", r.name AS role,
      ARRAY(SELECT rp.permission_key FROM role_permissions rp
            WHERE rp.business_id = b.id AND rp.role_id = r.id ORDER BY rp.permission_key) AS permissions,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', br.id, 'name', br.name, 'code', br.code, 'warehouses',
        COALESCE((SELECT jsonb_agg(jsonb_build_object('id', wh.id, 'name', wh.name, 'code', wh.code) ORDER BY wh.created_at, wh.id)
                 FROM warehouses wh WHERE wh.business_id = b.id AND wh.branch_id = br.id), '[]'::jsonb)) ORDER BY br.created_at, br.id)
        FROM branches br WHERE br.business_id = b.id), '[]'::jsonb) AS branches
    FROM business_memberships bm
    JOIN businesses b ON b.id = bm.business_id
    JOIN roles r ON r.business_id = b.id AND r.id = bm.role_id
    WHERE bm.user_id = $1 AND bm.status = 'active' AND ($2::uuid IS NULL OR b.id = $2)
    ORDER BY b.created_at, b.id
  `, [userId, businessId]);
  return rows;
}

@Injectable()
export class WorkspaceService {
  constructor(@Inject(Database) private readonly database: Database) {}

  profile(identity: Identity) {
    return this.database.asUser(identity.id, async (client) => ({ ...identity, businesses: await listBusinesses(client, identity.id) }));
  }

  register(identity: Identity, input: z.output<typeof onboarding>) {
    return this.database.asUser(identity.id, async (client) => {
      await saveUser(client, identity);
      const { rows: [created] } = await client.query<{ id: string }>(`
        SELECT create_business($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) AS id
      `, [input.name, input.country, input.currency, input.timeZone, input.category, input.branchName, input.warehouseName,
        input.address ?? null, input.phone ?? null, input.email ?? null, input.taxNumber ?? null, input.invoicePrefix]);
      if (!created) throw new Error('Onboarding did not return a business.');
      const [business] = await listBusinesses(client, identity.id, created.id);
      if (!business) throw new Error('Onboarding did not establish owner access.');
      return business;
    });
  }

  async inBusiness<T>(identity: Identity, businessId: string, permission: string,
    work: (client: PoolClient, membership: Membership) => Promise<T>): Promise<T> {
    const result = await this.database.asBusiness(identity.id, businessId, async (client, membership) => {
      if (!membership.permissions.includes(permission)) throw new ApiError(403, 'PERMISSION_REQUIRED', 'Your role does not allow this action.');
      return work(client, membership);
    });
    if (result === null) missing('Business not found.');
    return result;
  }
}

export async function audit(client: PoolClient, event: {
  businessId: string; actorId: string; action: string; entityType: string; entityId: string; details?: Record<string, unknown>;
}): Promise<void> {
  await client.query(`INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details) VALUES ($1,$2,$3,$4,$5,$6)`,
    [event.businessId, event.actorId, event.action, event.entityType, event.entityId, event.details ?? {}]);
}
