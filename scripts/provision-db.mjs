import { rootCertificates } from 'node:tls';
import { Client } from 'pg';

const { DATABASE_MIGRATION_URL, DATABASE_URL, DATABASE_CA_CERT } = process.env;
if (!DATABASE_MIGRATION_URL || !DATABASE_URL) {
  throw new Error('Set DATABASE_MIGRATION_URL and DATABASE_URL before provisioning.');
}

// Hosted Supabase signs database certificates with its own root CA. When the
// operator supplies it via DATABASE_CA_CERT, verify properly; strip ssl*
// URL parameters so node-postgres does not replace this configuration.
function clientConfig(rawConnectionString) {
  const connection = new URL(rawConnectionString);
  if (!DATABASE_CA_CERT) return { connectionString: rawConnectionString };
  for (const name of [...connection.searchParams.keys()]) {
    if (name.startsWith('ssl')) connection.searchParams.delete(name);
  }
  return {
    connectionString: connection.toString(),
    ssl: { ca: [...rootCertificates, DATABASE_CA_CERT], rejectUnauthorized: true },
  };
}

const migration = new URL(DATABASE_MIGRATION_URL);
const runtime = new URL(DATABASE_URL);
const password = decodeURIComponent(runtime.password);
// Supabase's shared pooler routes by a `role.project-ref` username; the
// database role itself is still pos_runtime. Provision through the session
// pooler (port 5432) or a direct connection, not transaction mode.
if (!/^pos_runtime(\.[a-z0-9]+)?$/u.test(decodeURIComponent(runtime.username)) || !password) {
  throw new Error('DATABASE_URL must identify pos_runtime with a password.');
}
if (migration.host !== runtime.host || migration.pathname !== runtime.pathname) {
  throw new Error('Provision with matching connections for the same database.');
}
if (!['localhost', '127.0.0.1', '[::1]'].includes(runtime.hostname) && password.length < 24) {
  throw new Error('Use a randomly generated runtime password of at least 24 characters for remote databases.');
}

const administrator = new Client(clientConfig(DATABASE_MIGRATION_URL));
await administrator.connect();
try {
  const result = await administrator.query(
    'SELECT rolcanlogin, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb, rolinherit ' +
    'FROM pg_catalog.pg_roles WHERE rolname = $1',
    ['pos_runtime'],
  );
  const role = result.rows[0];
  if (!role) {
    const statement = await administrator.query(
      "SELECT format('CREATE ROLE pos_runtime LOGIN NOINHERIT NOBYPASSRLS PASSWORD %L', $1::text) AS ddl",
      [password],
    );
    await administrator.query(statement.rows[0].ddl);
  } else if (!role.rolcanlogin || role.rolbypassrls || role.rolsuper ||
             role.rolcreaterole || role.rolcreatedb || role.rolinherit) {
    throw new Error('Existing pos_runtime role has unexpected privileges.');
  }
} finally {
  await administrator.end();
}

const application = new Client(clientConfig(DATABASE_URL));
await application.connect();
await application.end();
console.log('PostgreSQL runtime role is available.');
