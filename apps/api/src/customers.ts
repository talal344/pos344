import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import type { Identity } from './auth.js';
import type { customerQuery, customerUpdate, customerWrite } from './contracts.js';
import { conflict, missing } from './errors.js';
import { lockTransactionKey } from './stock.js';
import { audit, WorkspaceService } from './workspace.js';

type CustomerRow = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  taxNumber: string | null;
  notes: string | null;
  status: 'active' | 'archived';
  version: number;
  createdAt: Date;
  updatedAt: Date;
};
type CustomerWrite = z.output<typeof customerWrite>;
const customerColumns = `id, name, phone, email, address, tax_number AS "taxNumber", notes, status, version,
  created_at AS "createdAt", updated_at AS "updatedAt"`;

function present(customer: CustomerRow, canEdit: boolean) {
  return canEdit ? customer : { ...customer, address: null, taxNumber: null, notes: null };
}

@Injectable()
export class CustomerService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  list(identity: Identity, businessId: string, query: z.output<typeof customerQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'customers.read', async (client, membership) => {
      const filter = `business_id = $1 AND ($2 = 'all' OR status = $2)
        AND ($3 = '' OR name ILIKE '%' || $3 || '%' OR phone ILIKE '%' || $3 || '%' OR email ILIKE '%' || $3 || '%')`;
      const filters = [businessId, query.status, query.q.replace(/[\\%_]/g, '\\$&')];
      const { rows: [counts] } = await client.query<{ total: number }>(`SELECT count(*)::int AS total FROM customers WHERE ${filter}`, filters);
      const { rows } = await client.query<CustomerRow>(`
        SELECT ${customerColumns} FROM customers WHERE ${filter} ORDER BY name, id LIMIT $4 OFFSET $5
      `, [...filters, query.limit, (query.page - 1) * query.limit]);
      const canEdit = membership.permissions.includes('customers.write');
      return { items: rows.map((row) => present(row, canEdit)), total: counts?.total ?? 0, page: query.page, limit: query.limit };
    });
  }

  get(identity: Identity, businessId: string, customerId: string) {
    return this.workspace.inBusiness(identity, businessId, 'customers.read', async (client, membership) => {
      const { rows: [row] } = await client.query<CustomerRow>(`SELECT ${customerColumns} FROM customers WHERE business_id = $1 AND id = $2`,
        [businessId, customerId]);
      if (!row) missing('Customer not found.');
      return present(row, membership.permissions.includes('customers.write'));
    });
  }

  create(identity: Identity, businessId: string, body: CustomerWrite) {
    return this.workspace.inBusiness(identity, businessId, 'customers.write', async (client) => {
      const { rows: [row] } = await client.query<CustomerRow>(`
        INSERT INTO customers (business_id, created_by, name, phone, email, address, tax_number, notes)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${customerColumns}
      `, [businessId, identity.id, body.name, body.phone ?? null, body.email ?? null, body.address ?? null, body.taxNumber ?? null, body.notes ?? null]);
      if (!row) throw new Error('Customer creation did not return a record.');
      await audit(client, { businessId, actorId: identity.id, action: 'create', entityType: 'customer', entityId: row.id });
      return row;
    });
  }

  update(identity: Identity, businessId: string, customerId: string, body: z.output<typeof customerUpdate>) {
    return this.workspace.inBusiness(identity, businessId, 'customers.write', async (client) => {
      await lockTransactionKey(client, businessId, 'customer', customerId);
      const { rows: [row] } = await client.query<CustomerRow>(`
        UPDATE customers SET name = $4, phone = $5, email = $6, address = $7, tax_number = $8, notes = $9,
          version = version + 1, updated_at = now()
        WHERE business_id = $1 AND id = $2 AND version = $3 AND status = 'active' RETURNING ${customerColumns}
      `, [businessId, customerId, body.version, body.name, body.phone, body.email, body.address, body.taxNumber, body.notes]);
      if (!row) return this.rejectChange(client, businessId, customerId);
      await audit(client, { businessId, actorId: identity.id, action: 'update', entityType: 'customer', entityId: customerId });
      return row;
    });
  }

  archive(identity: Identity, businessId: string, customerId: string, version: number) {
    return this.workspace.inBusiness(identity, businessId, 'customers.write', async (client) => {
      await lockTransactionKey(client, businessId, 'customer', customerId);
      const { rows: [row] } = await client.query<CustomerRow>(`
        UPDATE customers SET status = 'archived', version = version + 1, updated_at = now()
        WHERE business_id = $1 AND id = $2 AND version = $3 AND status = 'active' RETURNING ${customerColumns}
      `, [businessId, customerId, version]);
      if (!row) return this.rejectChange(client, businessId, customerId);
      await audit(client, { businessId, actorId: identity.id, action: 'archive', entityType: 'customer', entityId: customerId });
      return row;
    });
  }

  private async rejectChange(client: PoolClient, businessId: string, customerId: string): Promise<never> {
    const { rows: [row] } = await client.query<{ status: string }>(
      'SELECT status FROM customers WHERE business_id = $1 AND id = $2', [businessId, customerId]);
    if (!row) missing('Customer not found.');
    if (row.status === 'archived') conflict('ARCHIVED_CUSTOMER', 'This customer is archived.');
    return conflict('STALE_VERSION', 'The customer changed. Reopen the record before saving.');
  }
}
