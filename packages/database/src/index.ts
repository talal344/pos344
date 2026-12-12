import { rootCertificates } from 'node:tls';
import { Pool, type PoolClient } from 'pg';

export type BusinessMembership = { roleName: string; permissions: string[] };
export type DatabaseOptions = { poolMax?: number; caCert?: string };

// Hosting dashboards often mangle multi-line environment values: newlines may
// arrive escaped as literal "\n", or the operator may paste the certificate
// base64-encoded to keep it on one line. Accept all three forms so TLS
// verification does not silently break on a formatting detail.
export function normalizeCaCert(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('-----BEGIN')) return trimmed.replaceAll('\\n', '\n');
  const decoded = Buffer.from(trimmed, 'base64').toString('utf8').trim();
  return decoded.startsWith('-----BEGIN') ? decoded : trimmed;
}

export class Database {
  private readonly pool: Pool;

  constructor(connectionString: string, options: DatabaseOptions = {}) {
    let connection: URL;
    let role: string;
    try {
      connection = new URL(connectionString);
      role = decodeURIComponent(connection.username);
    } catch {
      throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
    }
    // Supabase's shared pooler routes by a `role.project-ref` username; the
    // database role itself is still pos_runtime.
    if (!['postgres:', 'postgresql:'].includes(connection.protocol) || !/^pos_runtime(\.[a-z0-9]+)?$/u.test(role)) {
      throw new Error('DATABASE_URL must connect as the PostgreSQL pos_runtime role.');
    }
    // Hosted Supabase signs database certificates with its own root CA, which
    // Node does not bundle. When the operator supplies that CA, strip any
    // ssl* URL parameters (node-postgres would let them replace this config)
    // and verify the server properly instead of disabling verification.
    let ssl: { ca: string[]; rejectUnauthorized: true } | undefined;
    if (options.caCert) {
      for (const name of [...connection.searchParams.keys()]) {
        if (name.startsWith('ssl')) connection.searchParams.delete(name);
      }
      ssl = { ca: [...rootCertificates, normalizeCaCert(options.caCert)], rejectUnauthorized: true };
    }
    this.pool = new Pool({
      connectionString: connection.toString(),
      application_name: 'pos-pro-api',
      connectionTimeoutMillis: 5000,
      ...(options.poolMax ? { max: options.poolMax } : {}),
      ...(ssl ? { ssl } : {}),
    });
    this.pool.on('error', (error) => {
      console.error('An idle PostgreSQL connection closed unexpectedly.', error.name);
    });
  }

  async health(): Promise<void> {
    const runtime = await this.pool.query(`SELECT current_user FROM pg_catalog.pg_roles
      WHERE rolname = current_user AND rolname = 'pos_runtime' AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb)
        AND EXISTS (SELECT 1 FROM pos.permissions)`);
    if (runtime.rowCount !== 1) throw new Error('The PostgreSQL runtime role or foundation schema is unavailable.');
  }

  close(): Promise<void> {
    return this.pool.end();
  }

  asUser<T>(userId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.transaction(userId, '', work);
  }

  asBusiness<T>(
    userId: string,
    businessId: string,
    work: (client: PoolClient, membership: BusinessMembership) => Promise<T>,
  ): Promise<T | null> {
    return this.transaction(userId, businessId, async (client) => {
      const result = await client.query<BusinessMembership>(`
        SELECT role.name AS "roleName",
            ARRAY(SELECT permission_key FROM role_permissions
                WHERE (business_id, role_id) = (member.business_id, member.role_id)
                ORDER BY permission_key) AS permissions
        FROM business_memberships AS member
        JOIN roles AS role ON (role.business_id, role.id) = (member.business_id, member.role_id)
        WHERE member.business_id = $1 AND member.user_id = $2 AND member.status = 'active'`, [businessId, userId]);
      const membership = result.rows[0];
      return membership ? work(client, membership) : null;
    });
  }

  private async transaction<T>(userId: string, businessId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let discardConnection = false;
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL search_path = pg_catalog, pos, pg_temp');
      await client.query('SET LOCAL row_security = on');
      await client.query('SET LOCAL statement_timeout = 15000');
      await client.query("SELECT set_config('pos.user_id', $1, true), set_config('pos.business_id', $2, true)", [userId, businessId]);
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discardConnection = true;
      }
      throw error;
    } finally {
      client.release(discardConnection);
    }
  }
}
