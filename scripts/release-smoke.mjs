import assert from 'node:assert/strict';

function localUrl(value, name) {
  if (!value) throw new Error(`Set ${name} for the isolated release check.`);
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error(`${name} must be a loopback HTTP URL.`);
  }
  return url.href.replace(/\/$/u, '');
}

const base = localUrl(process.env.POS_RELEASE_API_URL, 'POS_RELEASE_API_URL');
const auth = localUrl(process.env.SUPABASE_URL, 'SUPABASE_URL');
const { DEMO_OWNER_EMAIL: email, DEMO_PASSWORD: password } = process.env;
const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
assert.ok(email && password && key, 'Set the local demo owner account and Auth publishable key.');
const get = (path, headers) => fetch(base + path, { headers, redirect: 'error', signal: AbortSignal.timeout(8000) });
const login = await fetch(`${auth}/auth/v1/token?grant_type=password`, {
  method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
  redirect: 'error', signal: AbortSignal.timeout(8000),
});
assert.equal(login.status, 200, 'The isolated demo account could not sign in.');
const { access_token: token } = await login.json();
assert.ok(token, 'The isolated Auth server did not return a token.');
const headers = { Authorization: `Bearer ${token}` };
const health = await get('/health', { Origin: 'https://disallowed.example' });
assert.equal(health.status, 200);
assert.equal(health.headers.get('access-control-allow-origin'), null);
assert.equal(health.headers.get('cache-control'), 'no-store');
assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
assert.equal((await get('/docs-json')).status, 404, 'Run the API with NODE_ENV=production.');
assert.equal((await get('/me')).status, 401);
const profile = await get('/me', headers);
assert.equal(profile.status, 200);
const { data: { businesses } } = await profile.json();
const business = businesses.find((item) => item.permissions.includes('dashboard.read') && item.permissions.includes('sales.read'));
assert.ok(business?.branches[0], 'The test account needs a seeded branch with dashboard and sales access.');
const branch = business.branches[0].id;
const history = await get(`/businesses/${business.id}/dashboard/sales-forecast?branchId=${branch}`, headers);
assert.equal(history.status, 200);
const { data: { history: days } } = await history.json();
assert.ok(days.length && days[0].date && days.at(-1).date);
const query = `branchId=${branch}&from=${days[0].date}&through=${days.at(-1).date}`;
assert.equal((await get(`/businesses/00000000-0000-4000-8000-000000000000/reports/sales?${query}`, headers)).status, 404);

const scenarios = [
  `dashboard?branchId=${branch}&days=30`,
  `dashboard/sales-forecast?branchId=${branch}&days=14`,
  `reports/sales?${query}&groupBy=week`,
  `reports/transactions?${query}&limit=25`,
];
const concurrency = 8;
const perWorker = 20;
const results = await Promise.allSettled(Array.from({ length: concurrency }, async (_, worker) => {
  const samples = [];
  for (let step = 0; step < perWorker; step++) {
    const path = scenarios[(worker + step) % scenarios.length];
    const start = performance.now();
    const response = await get(`/businesses/${business.id}/${path}`, headers);
    assert.equal(response.status, 200, `Read scenario ${path.split('?')[0]} failed.`);
    assert.ok((await response.json()).data);
    samples.push(performance.now() - start);
  }
  return samples;
}));
const failures = results.filter(({ status }) => status === 'rejected');
if (failures.length) throw failures[0].reason;
const samples = results.flatMap(({ value }) => value).sort((left, right) => left - right);
const p95 = samples[Math.ceil(samples.length * 0.95) - 1];
console.log(`Verified security headers, production Swagger behavior and authenticated isolation. ${samples.length} reads across ${concurrency} workers, p95 ${p95.toFixed(1)} ms.`);
assert.ok(p95 <= 2000, 'The local load smoke check expects p95 to stay below two seconds.');
