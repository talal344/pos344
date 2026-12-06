import { Pool, type PoolClient } from 'pg';

export type BusinessMembership = { roleName: string; permissions: string[] };

export class Database {
  private readonly pool: Pool;

  constructor(connectionString: string) {
    let connection: URL;
    let role: string;
    try {
      connection = new URL(connectionString);
      role = decodeURIComponent(connection.username);
    } catch {
      throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
    }
    if (!['postgres:', 'postgresql:'].includes(connection.protocol) || role !== 'pos_runtime') {
      throw new Error('DATABASE_URL must connect as the PostgreSQL pos_runtime role.');
    }
    this.pool = new Pool({ connectionString, application_name: 'pos-pro-api', connectionTimeoutMillis: 5000 });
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
