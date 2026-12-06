import { createServer } from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const fixtureKeys = {
  owner: '17269cb5-6ed8-4221-b635-48f4b1c3b8f9',
  cashier: 'aa4d2dc3-e648-4a4f-b6bf-8fb8979605a9',
  publishable: 'pospro-test-auth-fixture',
};

export async function startAuthFixture(port = 0) {
  if (process.env.POS_API_AUTH_FIXTURE !== '1' || process.env.NODE_ENV === 'production') throw new Error('The Auth HTTP fixture is disabled.');
  const password = process.env.DEMO_PASSWORD ?? 'PosPro-local-2026!';
  const now = new Date().toISOString();
  const users = [
    { id: fixtureKeys.owner, email: process.env.DEMO_OWNER_EMAIL ?? 'owner@pos-pro.test', name: 'Ayesha Khan' },
    { id: fixtureKeys.cashier, email: process.env.DEMO_CASHIER_EMAIL ?? 'cashier@pos-pro.test', name: 'Bilal Ahmed' },
  ].map(({ id, email, name }) => ({ id, email, aud: 'authenticated', role: 'authenticated', email_confirmed_at: now,
    confirmed_at: now, created_at: now, updated_at: now, app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: { full_name: name }, identities: [] }));
  const secret = randomBytes(32);
  const tokens = new Map();
  const json64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const decodeUser = (header) => {
    const session = tokens.get(header?.replace(/^Bearer /i, ''));
    return Date.now() < (session?.expires_at ?? 0) * 1000 ? session.user : null;
  };
  const respond = (res, status, value) => {
    res.statusCode = status;
    if (value === undefined) return res.end();
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify(value));
  };
  const server = createServer(async (req, res) => {
    try {
      const origin = req.headers.origin;
      if (origin && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, apikey, X-Client-Info, X-Supabase-API-Version');
        res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
      }
      if (req.method === 'OPTIONS') return respond(res, 204);
      if (req.headers.apikey !== fixtureKeys.publishable) return respond(res, 401, { message: 'Invalid fixture key' });
      const path = new URL(req.url, 'http://localhost');
      if (path.pathname === '/auth/v1/token' && req.method === 'POST' && path.searchParams.get('grant_type') === 'password') {
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 8192) return respond(res, 413, { message: 'Request too large' });
        }
        const input = JSON.parse(body);
        const user = users.find((candidate) => candidate.email === input.email && input.password === password);
        if (!user) return respond(res, 400, { error_code: 'invalid_credentials', message: 'Invalid fixture credentials' });
        const expiresAt = Math.floor(Date.now() / 1000) + 3600;
        const jwt = `${json64({ alg: 'HS256', typ: 'JWT' })}.${json64({ sub: user.id, aud: user.aud, email: user.email, exp: expiresAt, jti: randomBytes(12).toString('hex') })}`;
        const accessToken = `${jwt}.${createHmac('sha256', secret).update(jwt).digest('base64url')}`;
        const session = { access_token: accessToken, refresh_token: randomBytes(32).toString('hex'), token_type: 'bearer', expires_in: 3600, expires_at: expiresAt, user };
        tokens.set(accessToken, session);
        return respond(res, 200, session);
      }
      if (path.pathname === '/auth/v1/user' && req.method === 'GET') {
        const user = decodeUser(req.headers.authorization);
        return user ? respond(res, 200, user) : respond(res, 401, { error_code: 'bad_jwt', message: 'Invalid fixture session' });
      }
      if (path.pathname === '/auth/v1/logout' && req.method === 'POST') {
        tokens.delete(req.headers.authorization?.replace(/^Bearer /i, ''));
        return respond(res, 204);
      }
      return respond(res, 404, { error_code: 'not_found', message: 'Fixture route unavailable' });
    } catch {
      return respond(res, 400, { error_code: 'bad_request', message: 'Invalid fixture request' });
    }
  });
  await new Promise((resolve, reject) => server.listen(port, '127.0.0.1', resolve).once('error', reject));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await startAuthFixture(Number(process.env.POS_API_AUTH_FIXTURE_PORT ?? '54321'));
  console.log(`Test-only Auth HTTP fixture listening at ${server.url}`);
}
