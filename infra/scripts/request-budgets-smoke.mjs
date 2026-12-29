/** Small functional HTTP proof against the compiled candidate API.
 * Own loopback synthetic JWT issuer, schema and API children only. Never an IAM
 * credential/login, load/stress, staging or production qualification. */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { POSTGRES_VERSION, POSTGRES_VERSION_NUM } from './postgres-image.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const apiRoot = realpathSync(process.env.ACCESSLOBBY_BUDGET_SMOKE_API_ROOT ?? root);
const requireApi = createRequire(join(apiRoot, 'apps/api/package.json'));
const { Pool } = requireApi('pg');
const { SignJWT, generateKeyPair, exportJWK } = await import(pathToFileURL(requireApi.resolve('jose')).href);
const { migrationFiles } = await import(pathToFileURL(join(apiRoot, 'apps/api/dist/migration-files.js')).href);
const hash = value => createHash('sha256').update(value).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: apiRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const wait = ms => new Promise(done => setTimeout(done, ms));
const startedAt = new Date().toISOString();
const runId = startedAt.replace(/[^0-9TZ]/g, '') + '-' + randomBytes(4).toString('hex');
const report = { contract: 'accesslobby.request-budgets-smoke.v1', result: 'FAIL', startedAt,
  scope: 'small functional local HTTP requests; actual compiled candidate; owned synthetic RS256 issuer and schema',
  issuerScope: 'loopback discovery/JWKS and directly signed 300-second fixture JWTs; no live issuer or Code+PKCE',
  staging: 'NOT RUN', production: 'NOT RUN', iamLoginRegistrationResetDelivery: 'NOT RUN', stress: 'NOT RUN',
  limitsUnderTest: { capacity: 2, refillPerMinute: 1 }, checks: [], requests: 0,
  cleanup: { apiChildrenExited: false, issuerClosed: false, schemaAbsent: false, poolsClosed: false } };
const secrets = new Set(), children = [];
let phase = 'preflight', issuerServer, issuer, admin, pool, schemaCreated = false, baseline;
const schema = 'albudget_' + randomBytes(8).toString('hex');
let discoveryRequests = 0, jwksRequests = 0;

function treeHash(folder) {
  const entries = [];
  function walk(path, prefix = '') {
    for (const item of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.isDirectory()) walk(join(path, item.name), prefix + item.name + '/');
      else { assert(item.isFile(), 'Candidate tree must contain only regular files'); entries.push([prefix + item.name, hash(readFileSync(join(path, item.name)))]); }
    }
  }
  walk(folder); return hash(JSON.stringify(entries));
}
function sourceIdentity() {
  return { commit: git('rev-parse', 'HEAD'), dirtyCandidate: Boolean(git('status', '--porcelain')),
    helperSha256: hash(readFileSync(fileURLToPath(import.meta.url))),
    mainSourceSha256: hash(readFileSync(join(apiRoot, 'apps/api/src/main.ts'))),
    budgetSourceSha256: hash(readFileSync(join(apiRoot, 'apps/api/src/request-budget.ts'))),
    mainCompiledSha256: hash(readFileSync(join(apiRoot, 'apps/api/dist/main.js'))),
    budgetCompiledSha256: hash(readFileSync(join(apiRoot, 'apps/api/dist/request-budget.js'))),
    apiSourceTreeSha256: treeHash(join(apiRoot, 'apps/api/src')),
    apiCompiledTreeSha256: treeHash(join(apiRoot, 'apps/api/dist')),
    lockSha256: hash(readFileSync(join(apiRoot, 'pnpm-lock.yaml'))) };
}
function privateAbsent(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of secrets) assert(!text.includes(secret), 'Private fixture material must not enter output');
}
async function check(name, work) {
  phase = name;
  try { const value = await work(); report.checks.push({ name, result: 'PASS', ...value }); }
  catch { report.checks.push({ name, result: 'FAIL' }); throw new Error('functional_check_failed'); }
}
async function request(origin, path, { token, status, headers = {}, csv = false } = {}) {
  const response = await fetch(origin + path, { redirect: 'error', headers: {
    ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers,
  }, signal: AbortSignal.timeout(6000) });
  report.requests++;
  const chunks = []; let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length; assert(bytes <= 128 * 1024, 'Response exceeded functional-fixture bound'); chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8'); privateAbsent(text);
  assert.equal(response.status, status, 'Unexpected functional HTTP status');
  if (!path.startsWith('/health/')) assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  if (csv) {
    assert.match(response.headers.get('content-type') ?? '', /^text\/csv;/);
    assert.equal(response.headers.get('content-disposition'), 'attachment; filename="accesslobby-operator-history.csv"');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-accesslobby-export-count'), '1');
    assert.equal(response.headers.get('x-accesslobby-export-truncated'), 'false');
    assert(text.startsWith('"id","occurredAt","action","actorPersonId","targetType","targetId","reference","actorName","targetName"\r\n'));
    assert(text.includes('operator.budget_fixture') && text.includes('request-budget-functional-fixture'));
    return { status: response.status, text };
  }
  assert.equal(response.headers.get('content-type')?.split(';')[0], 'application/json');
  const value = JSON.parse(text);
  assert.equal(response.headers.get('content-disposition'), null);
  if (status === 429) {
    assert.equal(value.error, 'request_budget_exceeded');
    assert.deepEqual(Object.keys(value).filter(key => key !== 'requestId'), ['error']);
    assert.match(response.headers.get('retry-after') ?? '', /^[1-9][0-9]*$/);
    const seconds = Number(response.headers.get('retry-after'));
    assert(seconds >= 1 && seconds <= 60, 'Retry-After must be bounded decimal seconds');
    assert.equal(response.headers.get('x-accesslobby-export-count'), null);
    assert.equal(response.headers.get('x-accesslobby-export-truncated'), null);
  }
  return { status: response.status, value };
}
async function freePort() {
  const server = createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = server.address().port; await new Promise(done => server.close(done)); return port;
}
async function startApi(databaseUrl, budgets) {
  const port = await freePort(), origin = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, [join(apiRoot, 'apps/api/dist/main.js')], {
    cwd: join(apiRoot, 'apps/api'), env: { PATH: process.env.PATH ?? '/usr/bin:/bin', TZ: 'UTC', NODE_ENV: 'test',
      DATABASE_URL: databaseUrl, OIDC_ISSUER: issuer, OIDC_API_AUDIENCE: 'accesslobby-api',
      ALLOWED_CLIENT_IDS: 'accesslobby-web', PORT: String(port), GIT_SHA: report.source.commit,
      OPERATOR_MFA_REQUIRED: 'true', ...budgets }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const entry = { child, spawnError: false }; children.push(entry);
  child.on('error', () => { entry.spawnError = true; });
  // Never retain runtime output, which may include authentication/private details.
  child.stdout.resume(); child.stderr.resume();
  for (let attempt = 0; attempt < 100; attempt++) {
    assert(!entry.spawnError && child.exitCode === null && child.signalCode === null,
      'Owned candidate API exited before readiness');
    try {
      const response = await fetch(origin + '/health/ready', { signal: AbortSignal.timeout(500) });
      report.requests++;
      const value = await response.json();
      if (response.status === 200 && value.status === 'ready' && value.version === report.source.commit) return origin;
    } catch { /* Only loopback startup, bounded below. */ }
    await wait(50);
  }
  throw new Error('owned_api_startup_timeout');
}
async function stopApi(entry) {
  assert(!entry.spawnError && Number.isInteger(entry.child.pid), 'Owned API must have actually started');
  if (entry.child.exitCode !== null || entry.child.signalCode !== null) {
    assert(entry.child.exitCode === 0 || entry.child.signalCode === 'SIGTERM', 'Owned API exited unexpectedly');
    return;
  }
  const exit = once(entry.child, 'exit');
  entry.child.kill('SIGTERM');
  let timer;
  const clean = await Promise.race([exit.then(() => true), new Promise(done => { timer = setTimeout(() => done(false), 5000); })]);
  clearTimeout(timer);
  if (!clean) {
    entry.child.kill('SIGKILL');
    let forcedTimer;
    await Promise.race([exit.catch(() => {}), new Promise(done => { forcedTimer = setTimeout(done, 1000); })]);
    clearTimeout(forcedTimer);
    throw new Error('owned_api_forced_termination');
  }
  assert(entry.child.exitCode === 0 || entry.child.signalCode === 'SIGTERM', 'Owned API must complete normal shutdown');
}
async function dataSnapshot() {
  const tables = (await pool.query('SELECT tablename FROM pg_tables WHERE schemaname=$1 ORDER BY tablename', [schema])).rows;
  const entries = [];
  for (const { tablename } of tables) {
    assert(/^[a-z][a-z0-9_]*$/.test(tablename));
    const rows = (await pool.query(`SELECT to_jsonb(t) AS value FROM ${schema}.${tablename} t`)).rows
      .map(row => JSON.stringify(row.value)).sort();
    entries.push([tablename, rows]);
  }
  const sequences = (await pool.query('SELECT sequencename,last_value FROM pg_sequences WHERE schemaname=$1 ORDER BY sequencename', [schema])).rows;
  return { tableCount: entries.length, rowCount: entries.reduce((sum, [, rows]) => sum + rows.length, 0),
    sha256: hash(JSON.stringify([entries, sequences])) };
}

try {
  assert(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL must identify disposable local PostgreSQL');
  const database = new URL(process.env.TEST_DATABASE_URL);
  assert(['postgres:', 'postgresql:'].includes(database.protocol)
    && ['127.0.0.1', 'localhost'].includes(database.hostname) && !database.search && !database.hash,
  'Fixture requires an unscoped disposable loopback PostgreSQL connection');
  assert(/^albudget_[a-f0-9]{16}$/.test(schema));
  report.source = sourceIdentity();
  assert.equal(report.source.budgetSourceSha256, 'cec607120e2169680483f2b2fddfd7bd36be7525f01efd08c1b3745deb308e12',
    'Expected the reviewed request-budget module');
  assert(readFileSync(join(apiRoot, 'apps/api/dist/controllers/public.js'), 'utf8').includes('decideAnonymous'),
    'Compiled candidate lacks request-budget wiring');
  phase = 'schema_setup';
  admin = new Pool({ connectionString: database.href, max: 1 });
  admin.on('error', () => {});
  assert.equal((await admin.query('SHOW server_version_num')).rows[0].server_version_num, String(POSTGRES_VERSION_NUM));
  report.postgresVersion = POSTGRES_VERSION;
  await admin.query('CREATE SCHEMA ' + schema); schemaCreated = true;
  database.searchParams.set('options', '-c search_path=' + schema);
  pool = new Pool({ connectionString: database.href, max: 2 }); pool.on('error', () => {});
  assert.equal((await pool.query('SELECT current_schema() AS value')).rows[0].value, schema);
  phase = 'migration_apply';
  assert(migrationFiles.length >= 20); // The manifest is the source; no fixed count to edit per migration.
  for (const file of migrationFiles) {
    assert(/^(?!00[078]_)[0-9]{3}_[a-z_]+\.sql$/.test(file), 'Expected current retained migration manifest');
    await pool.query(readFileSync(join(apiRoot, 'apps/api/migrations', file), 'utf8'));
  }
  report.migrationsApplied = migrationFiles.length;
  phase = 'issuer_fixture';
  const keys = await generateKeyPair('RS256'), kid = 'owned-request-budget-functional';
  const jwk = { ...await exportJWK(keys.publicKey), kid, alg: 'RS256', use: 'sig' };
  issuerServer = createServer((req, res) => {
    if (req.url === '/.well-known/openid-configuration') {
      discoveryRequests++; res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ issuer, jwks_uri: issuer + '/jwks' }));
    }
    if (req.url === '/jwks') {
      jwksRequests++; res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ keys: [jwk] }));
    }
    res.writeHead(404); res.end();
  });
  issuerServer.listen(0, '127.0.0.1'); await once(issuerServer, 'listening');
  issuer = 'http://127.0.0.1:' + issuerServer.address().port;
  phase = 'actor_fixture';
  const actors = Array.from({ length: 2 }, () => ({ id: randomUUID(), sub: 'private-budget-sub-' + randomUUID(), sid: randomUUID() }));
  for (const actor of actors) {
    secrets.add(actor.sub); secrets.add(actor.sid);
    await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [actor.id]);
    await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [issuer, actor.sub, actor.id]);
    actor.token = await new SignJWT({ azp: 'accesslobby-web', sid: actor.sid, acr: '2' })
      .setProtectedHeader({ alg: 'RS256', kid }).setIssuer(issuer).setSubject(actor.sub).setAudience('accesslobby-api')
      .setIssuedAt().setExpirationTime(Math.floor(Date.now() / 1000) + 300).sign(keys.privateKey);
    secrets.add(actor.token);
  }
  await pool.query("INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES($1,'support_reader','request-budget-functional-fixture')", [actors[0].id]);
  await pool.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
    VALUES($1,'operator.budget_fixture','person',$2,'request-budget-functional-fixture')`, [actors[0].id, actors[0].id]);
  phase = 'baseline_snapshot';
  baseline = await dataSnapshot();
  report.fixture = { prelinkedActivePersons: 2, supportReaderGrants: 1, auditRows: 1, tokenLifetimeSeconds: 300,
    operatorAssurance: 'synthetic signed acr2; no live MFA qualification' };
  phase = 'candidate_api_start';
  const origin = await startApi(database.href, {
    REQUEST_BUDGET_CAPABILITY_CAPACITY: '2', REQUEST_BUDGET_CAPABILITY_REFILL_PER_MINUTE: '1',
    REQUEST_BUDGET_PRIVATE_READ_CAPACITY: '2', REQUEST_BUDGET_PRIVATE_READ_REFILL_PER_MINUTE: '1',
    REQUEST_BUDGET_EXPENSIVE_EXPORT_CAPACITY: '2', REQUEST_BUDGET_EXPENSIVE_EXPORT_REFILL_PER_MINUTE: '1',
  });
  await check('public capability allows exactly two then safe429 despite changed forwarding headers', async () => {
    const statuses = [];
    for (let index = 0; index < 3; index++) {
      const result = await request(origin, '/v1/consumer-capabilities', { status: index < 2 ? 200 : 429,
        headers: { 'x-forwarded-for': `192.0.2.${index + 1}`, forwarded: `for=198.51.100.${index + 1}` } });
      if (index < 2) assert.equal(result.value.contract, 'accesslobby.consumer-capabilities.v0.1');
      statuses.push(result.status);
    }
    assert.equal((await request(origin, '/health/live', { status: 200 })).value.status, 'ok');
    return { statuses, forwardingHeadersCannotCreateNewBuckets: true, healthLiveStatus: 200 };
  });
  await check('verified person private reads allow two then429 while independent person stays200', async () => {
    const statuses = [];
    for (let index = 0; index < 3; index++) {
      const result = await request(origin, '/v1/me', { token: actors[0].token, status: index < 2 ? 200 : 429 });
      if (index < 2) { assert.equal(result.value.contract, 'accesslobby.identity.v0.1'); assert.equal(result.value.person.id, actors[0].id); }
      statuses.push(result.status);
    }
    const control = await request(origin, '/v1/me', { token: actors[1].token, status: 200 });
    assert.equal(control.value.person.id, actors[1].id);
    return { statuses, independentPersonStatus: control.status };
  });
  await check('authorized audit export allows two CSVs then429JSON without attachment or records', async () => {
    const csvs = [];
    for (let index = 0; index < 2; index++) {
      csvs.push((await request(origin, '/v1/admin/audit/export', { token: actors[0].token, status: 200, csv: true })).text);
    }
    assert.equal(csvs[0], csvs[1]);
    await request(origin, '/v1/admin/audit/export', { token: actors[0].token, status: 429 });
    assert.equal((await request(origin, '/health/ready', { status: 200 })).value.status, 'ready');
    return { statuses: [200, 200, 429], deniedResponseJsonOnly: true, healthReadyStatus: 200 };
  });
  await stopApi(children[0]);
  const authOrigin = await startApi(database.href, {
    REQUEST_BUDGET_AUTH_RESOLUTION_CAPACITY: '2', REQUEST_BUDGET_AUTH_RESOLUTION_REFILL_PER_MINUTE: '1',
  });
  await check('preverification auth-resolution allows two invalid-token401 then429', async () => {
    const statuses = [];
    for (let index = 0; index < 3; index++) {
      const result = await request(authOrigin, '/v1/me', { token: 'private-invalid-fixture-bearer-' + index,
        status: index < 2 ? 401 : 429, headers: { 'x-forwarded-for': `203.0.113.${index + 1}` } });
      if (index < 2) assert.equal(result.value.error, 'unauthorized');
      statuses.push(result.status);
    }
    assert.equal((await request(authOrigin, '/health/live', { status: 200 })).value.status, 'ok');
    return { statuses, healthLiveStatus: 200 };
  });
  await check('all fixture records and sequences unchanged by HTTP budgets and read-only exports', async () => {
    const after = await dataSnapshot(); assert.deepEqual(after, baseline);
    report.records = { before: baseline, after, unchanged: true };
    return { unchanged: true };
  });
  assert(discoveryRequests === 2 && jwksRequests >= 1);
  report.issuerRequests = { discovery: discoveryRequests, jwks: jwksRequests };
  assert.deepEqual(sourceIdentity(), report.source, 'Candidate source or compiled files changed during fixture');
  report.candidateUnchanged = true;
} catch (error) {
  report.failureStage = phase;
  report.failureCategory = error?.code === 'ERR_ASSERTION' ? 'assertion'
    : typeof error?.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code)
      ? 'postgresql_' + error.code : 'fixture_or_runtime_failure';
} finally {
  phase = 'cleanup';
  // A failed child stop must not prevent independent issuer/pool/schema cleanup.
  const attemptCleanup = async work => { try { await work(); } catch { report.cleanup.failed = true; } };
  for (const entry of children) await attemptCleanup(() => stopApi(entry));
  report.cleanup.apiChildrenExited = children.every(entry => !entry.spawnError
    && (entry.child.exitCode !== null || entry.child.signalCode !== null));
  await attemptCleanup(async () => {
    if (issuerServer?.listening) { issuerServer.closeAllConnections(); await new Promise(done => issuerServer.close(done)); }
    report.cleanup.issuerClosed = !issuerServer?.listening;
  });
  let scopedPoolClosed = !pool, adminPoolClosed = !admin;
  await attemptCleanup(async () => { if (pool) await pool.end(); scopedPoolClosed = true; });
  await attemptCleanup(async () => { if (schemaCreated) await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); });
  await attemptCleanup(async () => {
    if (admin) report.cleanup.schemaAbsent = (await admin.query(
      'SELECT count(*)::int AS value FROM pg_namespace WHERE nspname=$1', [schema])).rows[0].value === 0;
  });
  await attemptCleanup(async () => { if (admin) await admin.end(); adminPoolClosed = true; });
  report.cleanup.poolsClosed = scopedPoolClosed && adminPoolClosed;
  report.completedAt = new Date().toISOString();
  report.result = !report.failureStage && report.checks.length === 5
    && report.checks.every(check => check.result === 'PASS') && !report.cleanup.failed
    && Object.values(report.cleanup).every(value => value === true) ? 'PASS' : 'FAIL';
  privateAbsent(report);
  const directory = join(root, 'artifacts/request-budgets-smoke'); mkdirSync(join(directory, 'runs'), { recursive: true });
  const json = JSON.stringify(report, null, 2) + '\n';
  writeFileSync(join(directory, 'runs', runId + '.json'), json, { mode: 0o600 });
  writeFileSync(join(directory, 'report.json'), json, { mode: 0o600 });
  console.log(JSON.stringify({ contract: report.contract, result: report.result,
    checks: report.checks.length, requests: report.requests, failureStage: report.failureStage ?? null, cleanup: report.cleanup }));
  process.exitCode = report.result === 'PASS' ? 0 : 1;
}
