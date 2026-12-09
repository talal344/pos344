import { Client } from 'pg';

const [action, userId, ...other] = process.argv.slice(2);
if (!['grant', 'revoke'].includes(action) || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(userId ?? '') || other.length) {
  throw new Error('Usage: pnpm platform:admin grant|revoke <verified Supabase user UUID>');
}
const connectionString = process.env.DATABASE_MIGRATION_URL;
if (!connectionString) throw new Error('Set DATABASE_MIGRATION_URL to an authorized administrative connection.');

const client = new Client({ connectionString });
await client.connect();
try {
  const { rowCount } = action === 'grant'
    ? await client.query('INSERT INTO pos.platform_administrators (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [userId])
    : await client.query('DELETE FROM pos.platform_administrators WHERE user_id = $1', [userId]);
  console.log(rowCount ? `Platform administrator access: ${action} succeeded.` : 'Platform administrator access already matches the request.');
} finally {
  await client.end();
}
