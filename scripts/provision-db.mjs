import { Client } from 'pg';

const { DATABASE_MIGRATION_URL, DATABASE_URL } = process.env;
if (!DATABASE_MIGRATION_URL || !DATABASE_URL) {
  throw new Error('Set DATABASE_MIGRATION_URL and DATABASE_URL before provisioning.');
}

const migration = new URL(DATABASE_MIGRATION_URL);
const runtime = new URL(DATABASE_URL);
const password = decodeURIComponent(runtime.password);
if (decodeURIComponent(runtime.username) !== 'pos_runtime' || !password) {
  throw new Error('DATABASE_URL must identify pos_runtime with a password.');
}
if (migration.host !== runtime.host || migration.pathname !== runtime.pathname) {
  throw new Error('Provision with matching direct connections for the same database.');
}
if (!['localhost', '127.0.0.1', '[::1]'].includes(runtime.hostname) && password.length < 24) {
  throw new Error('Use a randomly generated runtime password of at least 24 characters for remote databases.');
}

const administrator = new Client({ connectionString: DATABASE_MIGRATION_URL });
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

const application = new Client({ connectionString: DATABASE_URL });
await application.connect();
await application.end();
console.log('PostgreSQL runtime role is available.');
