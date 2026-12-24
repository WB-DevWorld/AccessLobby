#!/usr/bin/env node
/** Signed-in load test (EA-009): real API and website builds, a private
 * PostgreSQL schema with a realistic amount of synthetic data, and many people
 * opening pages at once. Loopback only; never point it at staging or
 * production. It measures this machine, so compare runs, not absolute times.
 * With UI_BROWSER_EXECUTABLE it also times first visits on an emulated slow phone.
 * Needs TEST_DATABASE_URL and `pnpm build` in apps/api and apps/web. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const api = resolve(root, 'apps/api'), web = resolve(root, 'apps/web');
const requireApi = createRequire(resolve(api, 'package.json'));
const { Pool } = requireApi('pg');
const { EncryptJWT, SignJWT, generateKeyPair, exportJWK } = await import(pathToFileURL(requireApi.resolve('jose')).href);
const { migrationFiles } = await import(pathToFileURL(resolve(api, 'dist/migration-files.js')).href);

if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL is required');
const database = new URL(process.env.TEST_DATABASE_URL);
if (!['127.0.0.1', 'localhost'].includes(database.hostname)) throw new Error('TEST_DATABASE_URL must be on this machine');
const SIZE = { people: 5000, organizations: 400, bigOrganization: 1500, applications: 300, visitors: 200 };
const STEPS = (process.env.LOAD_STEPS ?? '1,10,25,50').split(',').map(Number), SECONDS = Number(process.env.LOAD_SECONDS ?? 12);
// Ten people at once must get 95% of their pages within this time (EA-009).
const BUDGET = { workers: 10, p95: Number(process.env.LOAD_BUDGET_MS ?? 500) };
const schema = `alload_${randomBytes(8).toString('hex')}`;
const admin = new Pool({ connectionString: database.href, max: 1 });
database.searchParams.set('options', `-c search_path=${schema}`);
const pool = new Pool({ connectionString: database.href, max: 2 });
const children = [], sessionKey = randomBytes(32);
let issuerServer, created = false;

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1'); await once(server, 'listening');
  const { port } = server.address(); await new Promise(done => server.close(done)); return port;
}
async function start(script, cwd, env, readyUrl) {
  const child = spawn(process.execPath, [script], { cwd, env: { PATH: process.env.PATH, TZ: 'UTC', NODE_ENV: 'production', ...env }, stdio: ['ignore', 'ignore', 'inherit'] });
  children.push(child);
  for (let attempt = 0; attempt < 200; attempt++) {
    if (child.exitCode !== null) throw new Error(`${script} stopped before it was ready`);
    try { if ((await fetch(readyUrl, { signal: AbortSignal.timeout(1000) })).ok) return; } catch { /* starting */ }
    await new Promise(done => setTimeout(done, 100));
  }
  throw new Error(`${script} was not ready in time`);
}

async function seed(issuer) {
  for (const file of migrationFiles) await pool.query(readFileSync(resolve(api, 'migrations', file), 'utf8'));
  await pool.query(`CREATE TEMP TABLE p AS SELECT n, gen_random_uuid() AS id FROM generate_series(1,${SIZE.people}) n`);
  await pool.query("INSERT INTO persons(id,status) SELECT id,'active' FROM p");
  await pool.query("INSERT INTO iam_subject_links(issuer,subject,person_id) SELECT $1,'load-'||n,id FROM p", [issuer]);
  await pool.query(`CREATE TEMP TABLE o AS SELECT n, gen_random_uuid() AS id FROM generate_series(1,${SIZE.organizations}) n`);
  await pool.query("INSERT INTO organizations(id,name,created_by) SELECT o.id,'Load organization '||o.n,p.id FROM o JOIN p USING (n)");
  await pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status) SELECT o.id,p.id,'owner','active' FROM o JOIN p USING (n)`);
  // Organization 1 is large; everyone also belongs to two smaller ones.
  await pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status)
    SELECT o.id,p.id,'member','active' FROM p JOIN o ON (o.n=1 AND p.n<=${SIZE.bigOrganization}) OR o.n IN (1+p.n%${SIZE.organizations},1+(p.n*7)%${SIZE.organizations}) ON CONFLICT DO NOTHING`);
  await pool.query(`CREATE TEMP TABLE a AS SELECT n, gen_random_uuid() AS id FROM generate_series(1,${SIZE.applications}) n`);
  await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,trust_class,status,activated_at,origin_challenge,origin_verified_at)
    SELECT a.id,'load-app-'||a.n,'Load app '||a.n,p.id,'https://a'||a.n||'.example.test/callback','https://a'||a.n||'.example.test/',
      CASE WHEN a.n%3=0 THEN 'hidden' ELSE 'discoverable' END, CASE WHEN a.n%2=0 THEN 'grant_required' ELSE 'authenticated_open' END,
      'first_party','active',now(),md5(a.n::text)||md5(a.id::text),now() FROM a JOIN p ON p.n=1+a.n%40`);
  await pool.query(`INSERT INTO application_grants(application_id,person_id,status,granted_by) SELECT a.id,p.id,'active',p.id FROM p JOIN a ON (a.n+p.n)%30=0`);
  await pool.query('ANALYZE');
  const people = (await pool.query('SELECT p.n,p.id FROM p WHERE n<=$1 ORDER BY n', [SIZE.visitors])).rows;
  const own = Object.fromEntries((await pool.query('SELECT n,id FROM o')).rows.map(row => [row.n, row.id]));
  const apps = Object.fromEntries((await pool.query('SELECT 1+n%40 AS owner,id FROM a ORDER BY n DESC')).rows.map(row => [row.owner, row.id]));
  return { people, own, apps };
}

const percentile = (sorted, share) => sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]) : null;
async function step(origin, visitors, pathFor, workers) {
  const times = [], statuses = {}, end = performance.now() + SECONDS * 1000;
  let turn = 0;
  await Promise.all(Array.from({ length: workers }, async () => {
    while (performance.now() < end) {
      const visitor = visitors[turn++ % visitors.length], began = performance.now();
      try {
        const response = await fetch(origin + pathFor(visitor), { headers: visitor.headers, redirect: 'manual', signal: AbortSignal.timeout(30_000) });
        const body = await response.text();
        // A page can answer 200 and still say that part of it could not be loaded.
        const outcome = response.status === 200 && /could not be (checked|loaded|confirmed)|cannot be checked/.test(body) ? 'incomplete' : String(response.status);
        statuses[outcome] = (statuses[outcome] ?? 0) + 1;
      } catch { statuses.failed = (statuses.failed ?? 0) + 1; }
      times.push(performance.now() - began);
    }
  }));
  times.sort((a, b) => a - b);
  return { workers, requests: times.length, perSecond: Math.round(times.length / SECONDS * 10) / 10, p50: percentile(times, .5), p95: percentile(times, .95), max: Math.round(times.at(-1)), statuses };
}

/** First visits on a mid-range phone and a slow 4G connection, as Lighthouse emulates them. A lab figure, not real visitors (EA-006). */
async function paint(origin, visitor) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ executablePath: process.env.UI_BROWSER_EXECUTABLE, args: ['--no-sandbox', '--disable-dev-shm-usage'] }), results = {};
  try {
    for (const [path, signedIn] of [['/', false], ['/directory', false], ['/help', false], ['/account', true], ['/apps', true], ['/security', true]]) {
      const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
      if (signedIn) await context.addCookies([{ name: 'al-session', value: visitor.headers.cookie.slice('al-session='.length), url: origin, httpOnly: true, sameSite: 'Lax' }]);
      await context.addInitScript(() => {
        window.paint = { largest: 0, shift: 0 };
        new PerformanceObserver(list => { for (const entry of list.getEntries()) window.paint.largest = Math.round(entry.startTime); }).observe({ type: 'largest-contentful-paint', buffered: true });
        new PerformanceObserver(list => { for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.paint.shift += entry.value; }).observe({ type: 'layout-shift', buffered: true });
      });
      const page = await context.newPage(), devtools = await context.newCDPSession(page);
      await devtools.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 });
      await devtools.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      await page.goto(origin + path, { waitUntil: 'networkidle' });
      results[path] = await page.evaluate(() => ({ largestPaintMs: window.paint.largest, layoutShift: Math.round(window.paint.shift * 1000) / 1000 }));
      console.log(`${path} | largest paint ${results[path].largestPaintMs} ms | layout shift ${results[path].layoutShift}`);
      await context.close();
    }
  } finally { await browser.close(); }
  return results;
}

try {
  await admin.query(`CREATE SCHEMA ${schema}`); created = true;
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'load', alg: 'RS256', use: 'sig' };
  let issuer;
  issuerServer = createServer((req, res) => { res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url.endsWith('/certs') ? { keys: [jwk] } : { issuer, jwks_uri: `${issuer}/certs`,
      authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, end_session_endpoint: `${issuer}/logout` }));
  }).listen(0, '127.0.0.1');
  await once(issuerServer, 'listening');
  issuer = `http://127.0.0.1:${issuerServer.address().port}/realms/accesslobby-first-party`;
  const { people, own, apps } = await seed(issuer);
  const apiPort = await freePort(), webPort = await freePort(), apiOrigin = `http://127.0.0.1:${apiPort}`, origin = `http://127.0.0.1:${webPort}`;
  await start(resolve(api, 'dist/main.js'), api, { DATABASE_URL: database.href, OIDC_ISSUER: issuer, OIDC_API_AUDIENCE: 'accesslobby-api',
    ALLOWED_CLIENT_IDS: 'accesslobby-web', PORT: String(apiPort),
    // A few synthetic people stand in for many, so the per-person limits (docs/runbooks/request-budgets.md) are raised.
    REQUEST_BUDGET_PRIVATE_READ_CAPACITY: '10000', REQUEST_BUDGET_PRIVATE_READ_REFILL_PER_MINUTE: '60000',
    REQUEST_BUDGET_AUTH_RESOLUTION_CAPACITY: '10000', REQUEST_BUDGET_AUTH_RESOLUTION_REFILL_PER_MINUTE: '60000' }, `${apiOrigin}/health/ready`);
  const standalone = resolve(web, '.next/standalone/apps/web');
  cpSync(resolve(web, '.next/static'), resolve(standalone, '.next/static'), { recursive: true });
  await start(resolve(standalone, 'server.js'), root, { WEB_BASE_URL: origin, API_INTERNAL_URL: apiOrigin, OIDC_ISSUER: issuer, OIDC_CLIENT_ID: 'accesslobby-web',
    SESSION_SECRET: sessionKey.toString('base64url'), PUBLIC_REGISTRATION_ENABLED: 'false', HOSTNAME: '127.0.0.1', PORT: String(webPort) }, `${origin}/help`);
  const visitors = await Promise.all(people.map(async person => {
    const token = await new SignJWT({ azp: 'accesslobby-web', sid: randomUUID() }).setProtectedHeader({ alg: 'RS256', kid: 'load' }).setIssuer(issuer)
      .setSubject(`load-${person.n}`).setAudience('accesslobby-api').setIssuedAt().setExpirationTime('60m').sign(privateKey);
    const cookie = await new EncryptJWT({ accessToken: token }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setIssuedAt().setExpirationTime('60m').encrypt(sessionKey);
    return { ...person, headers: { cookie: `al-session=${cookie}`, accept: 'text/html' } };
  }));
  const owners = visitors.filter(visitor => apps[visitor.n]);
  const pages = {
    'Home /account': [visitors, () => '/account'], 'Apps /apps': [visitors, () => '/apps'], 'Switch /switch': [visitors, () => '/switch'],
    'Identity /identity': [visitors, () => '/identity'], 'Security history': [visitors, () => '/security/history'], 'Organizations /contexts': [visitors, () => '/contexts'],
    'Own organization': [visitors, visitor => `/organizations/${own[visitor.n]}`],
    'Large organization, 1,500 people': [visitors, () => `/organizations/${own[1]}`],
    'Large organization, structure': [visitors, () => `/organizations/${own[1]}/structure`],
    'Developer tools /apps/manage': [owners, () => '/apps/manage'], 'One managed app': [owners, visitor => `/apps/manage/${apps[visitor.n]}`],
    'App usage totals': [owners, visitor => `/apps/manage/${apps[visitor.n]}/insights`],
  };
  const report = { source: process.env.GIT_SHA ?? 'local', at: new Date().toISOString(), size: SIZE, secondsPerStep: SECONDS, pages: {} };
  for (const [name, [who, path]] of Object.entries(pages)) {
    await (await fetch(origin + path(who[0]), { headers: who[0].headers })).text(); // the first request loads the page's code
    report.pages[name] = [];
    for (const workers of STEPS) {
      const result = await step(origin, who, path, workers); report.pages[name].push(result);
      console.log(`${name} | ${workers} at a time | ${result.perSecond}/s | median ${result.p50} ms | p95 ${result.p95} ms | max ${result.max} ms | ${JSON.stringify(result.statuses)}`);
    }
  }
  if (process.env.UI_BROWSER_EXECUTABLE) report.paint = await paint(origin, visitors[0]);
  mkdirSync(resolve(root, 'artifacts/signed-in-load'), { recursive: true });
  writeFileSync(resolve(root, 'artifacts/signed-in-load/report.json'), JSON.stringify(report, null, 2));
  assert(Object.values(report.pages).flat().every(result => Object.keys(result.statuses).every(status => status === '200')), 'Some pages failed or were incomplete under load');
  const slow = Object.entries(report.pages).filter(([, results]) => results.some(result => result.workers === BUDGET.workers && result.p95 > BUDGET.p95)).map(([name]) => name);
  assert.deepEqual(slow, [], `Slower than ${BUDGET.p95} ms at ${BUDGET.workers} at a time`);
} finally {
  for (const child of children) if (child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
  issuerServer?.close();
  await pool.end();
  if (created) await admin.query(`DROP SCHEMA ${schema} CASCADE`);
  await admin.end();
}
