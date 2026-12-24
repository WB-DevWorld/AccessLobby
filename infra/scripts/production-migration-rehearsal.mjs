#!/usr/bin/env node
/** Isolated local migration/binary rollback rehearsal. Never a deployment,
 * image rollback, live restore, IAM login or permission to run against live DBs.
 * Run in an owned disposable cluster of the pinned PostgreSQL with TEST_DATABASE_URL. */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dependencyManifests, installPreviousDependencies } from './previous-release-dependencies.mjs';
import { POSTGRES_VERSION, POSTGRES_VERSION_NUM } from './postgres-image.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..'), api = join(root, 'apps/api');
const requireApi = createRequire(join(api, 'package.json'));
const { Pool } = requireApi('pg');
const { generateKeyPair, exportJWK, SignJWT } = await import(pathToFileURL(requireApi.resolve('jose')).href);
const hash = value => createHash('sha256').update(value).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const selectedPrevious = process.env.MIGRATION_PREVIOUS_SOURCE ?? '8f63578deb485a9457522f2b8ff0d4b89bb2c588';
let previousSource;
const report = { contract: 'accesslobby.production-migration-rehearsal.v0.1', result: 'FAIL', startedAt: new Date().toISOString(),
  source: null, dirtyWorktree: null, previousSource: null,
  rehearsalSha256: hash(readFileSync(fileURLToPath(import.meta.url))),
  scope: 'owned local PostgreSQL' + POSTGRES_VERSION + '; actual source-compiled previous and candidate API binaries; synthetic signed local issuer',
  syntheticTokenLifetimeSeconds: 300,
  liveMigration: 'NOT RUN', imageRollback: 'NOT RUN', liveRestore: 'NOT RUN', liveIam: 'NOT RUN', productionPromotion: 'NOT RUN',
  downMigration: false, checks: [] };
const output = join(root, 'artifacts/production-migration/report.json');
const children = [], secrets = new Set();
let pool, admin, schema, issuerServer, work, phase = 'preflight', schemaCreated = false;
let running;
const check = async (name, fn) => {
  phase = name;
  const started = performance.now();
  try { const detail = await fn(); report.checks.push({ name, result: 'PASS', durationMs: Math.round(performance.now() - started), ...(detail ? { detail } : {}) }); console.log('PASS ' + name); }
  catch (error) { report.checks.push({ name, result: 'FAIL', durationMs: Math.round(performance.now() - started) }); throw error; }
};
async function command(args, cwd, env = {}) {
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = ''; child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-200000); }); child.stderr.resume();
  const [code] = await once(child, 'exit'); return { code, stdout };
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const exited = once(child, 'exit').catch(() => {}); child.kill('SIGTERM'); let timer;
  await Promise.race([exited, new Promise(resolve => { timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000); })]); clearTimeout(timer);
}
async function port() {
  const server = createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening'); const value = server.address().port;
  await new Promise(resolve => server.close(resolve)); return value;
}
function treeDigest(directory) {
  const entries = [];
  function walk(path, relative = '') {
    for (const entry of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = relative + entry.name;
      if (entry.isDirectory()) walk(join(path, entry.name), name + '/');
      else if (entry.isFile()) entries.push([name, hash(readFileSync(join(path, entry.name)))]);
    }
  }
  walk(directory); return hash(JSON.stringify(entries));
}
/** With `previous`, project the current data onto the previous release's
 * tables, columns and ledger versions; appended migrations may only add. */
async function snapshot(previous) {
  const tables = (await pool.query("SELECT tablename FROM pg_tables WHERE schemaname=current_schema() ORDER BY tablename")).rows;
  const rows = [];
  const { columns, indexes, constraints, triggers, functions } = await schemaObjects();
  for (const { tablename } of tables) {
    assert(/^[a-z][a-z0-9_]*$/.test(tablename));
    if (previous && !previous.columns.has(tablename)) continue;
    const added = previous ? columns.filter(row => row.table_name === tablename && !previous.columns.get(tablename).has(row.column_name)).map(row => row.column_name) : [];
    const ledger = previous && tablename === 'schema_migrations' ? 'WHERE version = ANY($2::text[])' : '';
    const result = await pool.query(`SELECT count(*)::int AS count,COALESCE(jsonb_agg(p ORDER BY p::text),'[]')::text AS body
      FROM (SELECT to_jsonb(r) - $1::text[] AS p FROM ${tablename} r ${ledger}) x`, ledger ? [added, previous.versions] : [added]);
    rows.push({ table: tablename, count: result.rows[0].count, sha256: hash(result.rows[0].body) });
  }
  const sequences = (await pool.query('SELECT sequencename,last_value FROM pg_sequences WHERE schemaname=current_schema() ORDER BY sequencename')).rows;
  return { dataSha256: hash(JSON.stringify({ rows, sequences })), schemaSha256: hash(JSON.stringify({ columns, indexes, constraints, triggers, functions })), tables: rows.map(({ table, count }) => ({ table, count })) };
}
async function schemaObjects() {
  const columns = (await pool.query(`SELECT table_name,column_name,ordinal_position,data_type,is_nullable,column_default
    FROM information_schema.columns WHERE table_schema=current_schema() ORDER BY table_name,ordinal_position`)).rows;
  const indexes = (await pool.query('SELECT indexname,indexdef FROM pg_indexes WHERE schemaname=current_schema() ORDER BY indexname')).rows;
  const constraints = (await pool.query(`SELECT c.relname,k.conname,pg_get_constraintdef(k.oid) AS definition FROM pg_constraint k
    JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=current_schema() ORDER BY c.relname,k.conname`)).rows;
  const triggers = (await pool.query(`SELECT c.relname,t.tgname,pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t
    JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=current_schema() AND NOT t.tgisinternal ORDER BY c.relname,t.tgname`)).rows;
  const functions = (await pool.query(`SELECT p.proname,pg_get_functiondef(p.oid) AS definition FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=current_schema() ORDER BY p.proname`)).rows;
  return { columns, indexes, constraints, triggers, functions };
}
/** A reviewed widening of an allow-list CHECK (for example migration 020's
 * platform role list) keeps every previously allowed value. Only the named
 * constraints qualify; anything else that changes still fails. */
const widenableChecks = new Set(['platform_operator_roles.platform_operator_roles_role_check',
  // Migration 023 (ADR 032): account history also records 'app_disconnected'.
  'account_security_events.account_security_events_action_check']);
/** Reviewed exact widenings: the exact previous and new definitions. Migration 023
 * lets a disconnection record zero ended sessions; a separate new constraint keeps
 * app_session_ended above zero. Migration 077 (EXT-003) also accepts an active
 * outside app that an organization owns; every first-party row stays accepted. */
const widenedExactChecks = new Map([
  ['account_security_events.account_security_events_receipt_count_check', ['CHECK ((receipt_count > 0))', 'CHECK ((receipt_count >= 0))']],
  ['applications.applications_check', ["CHECK (((status <> 'active'::text) OR ((trust_class = 'first_party'::text) AND (activated_at IS NOT NULL) AND (origin_verified_at IS NOT NULL))))",
    "CHECK (((status <> 'active'::text) OR ((activated_at IS NOT NULL) AND (origin_verified_at IS NOT NULL) AND ((trust_class = 'first_party'::text) OR ((trust_class = 'external'::text) AND (owner_organization_id IS NOT NULL))))))"]],
]);
function widenedCheck(previousRow, currentRows) {
  const key = previousRow.relname + '.' + previousRow.conname;
  const now = currentRows.find(row => row.relname === previousRow.relname && row.conname === previousRow.conname);
  const exact = widenedExactChecks.get(key);
  if (exact) return previousRow.definition === exact[0] && now?.definition === exact[1];
  if (!widenableChecks.has(key)) return false;
  const values = definition => new Set([...definition.matchAll(/'([a-z_]+)'::text/g)].map(match => match[1]));
  if (!now || !/^CHECK \(/.test(now.definition) || !/^CHECK \(/.test(previousRow.definition)) return false;
  const before = values(previousRow.definition), after = values(now.definition);
  return before.size > 0 && [...before].every(value => after.has(value));
}
function privateAbsent(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of secrets) assert(!text.includes(secret), 'Private local authentication value reached ordinary output');
}

try {
  assert(/^[a-f0-9]{7,40}$/.test(selectedPrevious), 'Previous source must be a pinned local commit');
  report.source = git('rev-parse', 'HEAD'); report.dirtyWorktree = Boolean(git('status', '--porcelain'));
  previousSource = git('rev-parse', '--verify', '--end-of-options', selectedPrevious + '^{commit}'); report.previousSource = previousSource;
  assert(process.env.TEST_DATABASE_URL, 'An owned disposable TEST_DATABASE_URL is required');
  const base = new URL(process.env.TEST_DATABASE_URL);
  assert(['127.0.0.1', 'localhost'].includes(base.hostname), 'Rehearsal refuses non-loopback PostgreSQL');
  admin = new Pool({ connectionString: base.href, max: 2 });
  const version = (await admin.query('SHOW server_version_num')).rows[0].server_version_num;
  assert.equal(version, String(POSTGRES_VERSION_NUM), 'This qualification requires the pinned PostgreSQL release'); report.postgresVersionNum = Number(version);
  work = mkdtempSync(join(tmpdir(), 'accesslobby-production-migration-'));
  const old = join(work, 'previous'); mkdirSync(old);
  const archive = execFileSync('git', ['archive', previousSource, 'apps/api', ...dependencyManifests], { cwd: root, maxBuffer: 20 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  execFileSync('tar', ['-x', '--no-same-owner', '--no-same-permissions', '-C', old], { input: archive, stdio: ['pipe', 'ignore', 'pipe'] });
  const oldApi = join(old, 'apps/api');
  await check('install the previous release\'s own locked dependency graph', () => installPreviousDependencies(old, '@accesslobby/api'));
  const compiler = requireApi.resolve('typescript/bin/tsc');
  const previousCompiler = createRequire(join(oldApi, 'package.json')).resolve('typescript/bin/tsc');
  await check('compile exact previous and candidate API sources each with its own pinned dependency graph', async () => {
    assert.equal((await command([previousCompiler, '-p', join(oldApi, 'tsconfig.json')], oldApi)).code, 0);
    assert.equal((await command([compiler, '-p', join(api, 'tsconfig.json')], api)).code, 0);
    report.binaries = { previous: { source: previousSource, sourceSha256: treeDigest(join(oldApi, 'src')), compiledSha256: treeDigest(join(oldApi, 'dist')) },
      candidate: { sourceSha256: treeDigest(join(api, 'src')), compiledSha256: treeDigest(join(api, 'dist')) }, previousLockSha256: hash(readFileSync(join(old, 'pnpm-lock.yaml'))), candidateLockSha256: hash(readFileSync(join(root, 'pnpm-lock.yaml'))) };
  });
  const runner = await import(pathToFileURL(join(api, 'dist/migration-runner.js')).href);
  // The previous file list comes from the previous binary; it cannot name appended files.
  const { migrationFiles: oldFiles } = await import(pathToFileURL(join(oldApi, 'dist/migration-files.js')).href);
  const manifest = runner.loadMigrationManifest(),
    oldManifest = oldFiles.map(name => runner.migrationSource(name,
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(join(oldApi, 'migrations', name)))));
  const publicManifest = manifest.map(({ name, version, sha256 }) => ({ name, version, sha256 }));
  // The previous release's files stay byte-identical and in order. A candidate
  // may only append later, additive migrations (for example 019 organisation types).
  const oldPublic = oldManifest.map(({ name, version, sha256 }) => ({ name, version, sha256 }));
  assert(oldPublic.length <= publicManifest.length, 'Candidate manifest dropped a previous migration');
  assert.deepEqual(publicManifest.slice(0, oldPublic.length), oldPublic);
  const appended = publicManifest.slice(oldPublic.length);
  assert(appended.every((row, index) => row.version > (index ? appended[index - 1] : oldPublic.at(-1)).version && !/^(007|008)_/.test(row.name)));
  report.manifest = { sha256: runner.migrationManifestDigest(manifest), files: publicManifest, previousPrefixIdentical: true,
    appended: appended.map(row => row.name), reserved007008Absent: true };
  schema = 'alproduction_' + randomBytes(8).toString('hex'); await admin.query('CREATE SCHEMA ' + schema); schemaCreated = true;
  base.searchParams.set('options', '-c search_path=' + schema); pool = new Pool({ connectionString: base.href, max: 5 });
  const migrate = directory => command([join(directory, 'dist/migrate.js')], directory, { DATABASE_URL: base.href });
  await check('previous release binary installs its complete actual schema with reserved gaps intact', async () => {
    assert.equal((await migrate(oldApi)).code, 0);
    assert.deepEqual((await pool.query('SELECT version FROM schema_migrations ORDER BY version')).rows.map(row => row.version), oldManifest.map(row => row.version));
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM schema_migrations WHERE version ~ '^(007|008)_'")).rows[0].count, 0);
  });
  const pair = await generateKeyPair('RS256'), jwk = { ...await exportJWK(pair.publicKey), kid: 'production-migration-local', alg: 'RS256', use: 'sig' };
  let issuer;
  issuerServer = createServer((request, response) => {
    response.setHeader('content-type', 'application/json'); response.setHeader('cache-control', 'no-store');
    if (request.url === '/realms/accesslobby-first-party/.well-known/openid-configuration') return response.end(JSON.stringify({ issuer, jwks_uri: issuer + '/certs' }));
    if (request.url === '/realms/accesslobby-first-party/certs') return response.end(JSON.stringify({ keys: [jwk] }));
    response.statusCode = 404; response.end('{"error":"synthetic_endpoint_only"}');
  });
  issuerServer.listen(0, '127.0.0.1'); await once(issuerServer, 'listening'); issuer = 'http://127.0.0.1:' + issuerServer.address().port + '/realms/accesslobby-first-party';
  const actors = Object.fromEntries(['owner', 'reviewer'].map(name => [name, { subject: 'private-migration-subject-' + randomUUID(), sid: randomUUID() }]));
  async function token(actor, client = 'accesslobby-web') {
    secrets.add(actor.subject); secrets.add(actor.sid);
    const value = await new SignJWT({ azp: client, sid: actor.sid }).setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer(issuer)
      .setSubject(actor.subject).setAudience('accesslobby-api').setIssuedAt().setExpirationTime('300s').sign(pair.privateKey);
    secrets.add(value); return value;
  }
  const tokens = { owner: await token(actors.owner), reviewer: await token(actors.reviewer) };
  async function start(directory) {
    await stop(running); const apiPort = await port(); const origin = 'http://127.0.0.1:' + apiPort;
    const child = spawn(process.execPath, ['dist/main.js'], { cwd: directory, env: { ...process.env, DATABASE_URL: base.href,
      OIDC_ISSUER: issuer, OIDC_API_AUDIENCE: 'accesslobby-api', ALLOWED_CLIENT_IDS: 'accesslobby-web', PORT: String(apiPort), GIT_SHA: directory === api ? 'candidate-local' : previousSource }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.resume(); child.stderr.resume(); children.push(child); running = child;
    for (let i = 0; i < 150; i++) {
      assert(child.exitCode === null && !child.signalCode, 'Owned API exited before readiness');
      try { if ((await fetch(origin + '/health/ready', { signal: AbortSignal.timeout(1000) })).ok) return origin; } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('owned_api_readiness_timeout');
  }
  let origin = await start(oldApi);
  async function json(path, bearer = tokens.owner, expected = 200, body, method = body ? 'POST' : 'GET') {
    const response = await fetch(origin + path, { method, headers: { ...(bearer ? { authorization: 'Bearer ' + bearer } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(6000) });
    assert.equal(response.status, expected, 'Unexpected isolated API status'); assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    const value = await response.json(); privateAbsent(value); return value;
  }
  const ids = {}, peerClient = 'migration-peer-' + randomBytes(6).toString('hex'); let requested, active, job;
  await check('actual previous API creates durable identity organization reviewed job entry grant and personal ending history', async () => {
    ids.owner = (await json('/v1/me')).person.id; ids.reviewer = (await json('/v1/me', tokens.reviewer)).person.id;
    const { manageOperatorRole } = await import(pathToFileURL(join(oldApi, 'dist/manage-operator.js')).href);
    for (const [id, role] of [[ids.owner, 'support_reader'], [ids.reviewer, 'application_reviewer'], [ids.reviewer, 'application_operator']]) await manageOperatorRole(pool, id, 'grant', role, 'migration-local-fixture');
    ids.organization = (await json('/v1/organizations', tokens.owner, 201, { name: 'Migration local organization' })).id;
    const request = async (name, clientId) => json('/v1/applications', tokens.owner, 201, { name, clientId, platform: 'web', redirectUri: 'https://migration.example.test/callback', logoutUri: 'https://migration.example.test/', visibility: 'hidden', admission: 'grant_required' });
    requested = await request('Migration reviewed inactive fixture', 'migration-request-' + randomBytes(6).toString('hex'));
    // Explicit local prior-proof fixture; no DNS, private worker, real IAM client
    // provisioning or activation is performed by this rehearsal.
    await pool.query('UPDATE applications SET origin_verified_at=clock_timestamp(),origin_verified_host=$2 WHERE id=$1', [requested.id, requested.originVerificationHost]);
    const detail = await json('/v1/admin/applications/' + requested.id, tokens.reviewer);
    await json('/v1/admin/applications/' + requested.id + '/review', tokens.reviewer, 200, { decision: 'approved', reference: 'migration-local-review', configurationHash: detail.application.configurationHash });
    job = await json('/v1/admin/applications/' + requested.id + '/activation-jobs', tokens.reviewer, 202, { configurationHash: detail.application.configurationHash, reviewReference: 'migration-local-review' });
    active = await request('Migration synthetic active fixture', peerClient);
    await pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=clock_timestamp(),origin_verified_at=clock_timestamp(),origin_verified_host=$2,review_reference='migration-local-synthetic' WHERE id=$1", [active.id, active.originVerificationHost]);
    await json('/v1/applications/' + active.id + '/grants', tokens.owner, 201, { personId: ids.reviewer });
    const peerToken = await token(actors.reviewer, peerClient);
    const receiptResponse = await fetch(origin + '/v1/me', { headers: { authorization: 'Bearer ' + peerToken, 'x-accesslobby-session-receipt': '1' } });
    assert.equal(receiptResponse.status, 200); const value = await receiptResponse.json(); assert.match(value.peerSession.receipt, /^[A-Za-z0-9_-]{43}$/);
    secrets.add(value.peerSession.receipt); secrets.add(hash(value.peerSession.receipt));
    const sessions = await json('/v1/account/sessions', tokens.reviewer); assert.equal(sessions.sessions.length, 1);
    await json('/v1/account/sessions/' + sessions.sessions[0].handle + '/end', tokens.reviewer, 200, { expectedState: sessions.sessions[0].expectedState });
    assert.equal((await json('/v1/account/security-events', tokens.reviewer)).events.length, 1);
    return { syntheticProofAndActiveRegistry: true, realApiWrites: true, queuedJobNotExecuted: true };
  });
  const before = await snapshot(); report.before = before; await stop(running);
  const previousSchema = await schemaObjects(), previousColumns = new Map();
  for (const row of previousSchema.columns) previousColumns.set(row.table_name, (previousColumns.get(row.table_name) ?? new Set()).add(row.column_name));
  const previous = { columns: previousColumns, versions: oldManifest.map(row => row.version) };
  let expected = before;
  await check('injected late migration failure preserves complete previous schema data ledger and immutable history', async () => {
    const broken = manifest.map((row, index) => index === manifest.length - 1 ? runner.migrationSource(row.name, row.sql + '\nSELECT migration_rehearsal_missing_function();') : row);
    let failed = false;
    try { await runner.applyMigrations(pool, broken); } catch (error) { assert.equal(error.code, '42883'); failed = true; }
    assert(failed); assert.deepEqual(await snapshot(), before);
    return { injectedSqlState: '42883', schemaAndDataUnchanged: true };
  });
  await check('candidate migration CLI rerun and concurrent invocations preserve all previous records and ledger', async () => {
    assert.equal((await migrate(api)).code, 0);
    const upgraded = await snapshot();
    // Every previous row, column value, ledger entry and schema object is retained unchanged.
    const retained = await snapshot(previous);
    assert.equal(retained.dataSha256, before.dataSha256); assert.deepEqual(retained.tables, before.tables);
    const current = await schemaObjects();
    for (const kind of Object.keys(previousSchema)) {
      const now = new Set(current[kind].map(row => JSON.stringify(row)));
      assert(previousSchema[kind].every(row => now.has(JSON.stringify(row)) || (kind === 'constraints' && widenedCheck(row, current.constraints))),
        'Previous ' + kind + ' changed');
    }
    assert.deepEqual((await pool.query('SELECT version FROM schema_migrations ORDER BY version')).rows.map(row => row.version), manifest.map(row => row.version));
    const results = await Promise.all([migrate(api), migrate(api)]); assert(results.every(row => row.code === 0));
    assert.deepEqual(await snapshot(), upgraded); expected = upgraded;
    return { concurrentInvocations: 2, previousSchemaAndDataRetained: true, appendedMigrations: manifest.length - oldManifest.length,
      rerunSchemaAndDataUnchanged: true };
  });
  async function commonProbe() {
    assert.equal((await json('/v1/me')).person.id, ids.owner);
    assert.equal((await json('/v1/me', tokens.reviewer)).person.id, ids.reviewer);
    assert((await json('/v1/contexts')).contexts.some(row => row.id === ids.organization));
    assert.equal((await json('/v1/admin/people?q=' + ids.owner)).people.length, 1);
    assert.equal((await json('/v1/admin/applications/' + requested.id)).application.status, 'requested');
    assert.equal((await json('/v1/account/security-events', tokens.reviewer)).events.length, 1);
    assert.equal((await json('/v1/applications/' + active.id + '/grants')).grants.length, 1);
    assert.equal((await json('/v1/admin/activation-jobs')).jobs.length, 1);
    await json('/v1/admin/people', null, 401); assert.deepEqual(await snapshot(), expected);
  }
  await check('candidate actual API reads old records and new readiness/access projections on the upgraded schema', async () => {
    origin = await start(api); await commonProbe();
    const readiness = await json('/v1/admin/applications/' + requested.id + '/readiness'); assert.equal(readiness.application.status, 'requested'); assert.equal(readiness.latestJob.status, 'queued');
    const access = await json('/v1/account/application-access', tokens.reviewer); assert.equal(access.grants.length, 1); assert.equal(access.grants[0].admitted, true);
  });
  await check('actual previous binary rolls back on retained candidate schema without SQL downgrade or lost history', async () => {
    origin = await start(oldApi); await commonProbe();
    const unsupported = await fetch(origin + '/v1/account/application-access', { headers: { authorization: 'Bearer ' + tokens.reviewer } }); assert.equal(unsupported.status, 404);
    return { previousCommonApiPass: true, candidateOnlyProjectionUnavailable: true, schemaAndHistoryRetained: true };
  });
  await check('candidate binary resumes after rollback with the same durable people roles grants and audit history', async () => {
    origin = await start(api); await commonProbe(); await json('/v1/account/application-access', tokens.reviewer);
  });
  await stop(running);
  await check('native focused runner tests prove blocked serialization timeout process-loss rollback and full retry', async () => {
    const result = await command(['--import', 'tsx', '--test', '--test-reporter=tap', 'test/migration-runner.integration.test.ts'], api);
    const count = key => Number(new RegExp('^# ' + key + ' (\\d+)$', 'm').exec(result.stdout)?.[1] ?? -1);
    assert.equal(result.code, 0); assert.equal(count('tests'), 5); assert.equal(count('pass'), 5); assert.equal(count('fail'), 0); assert.equal(count('skipped'), 0);
    return { tests: 5, passed: 5, failed: 0, skipped: 0 };
  });
  report.after = await snapshot(); assert.deepEqual(report.after, expected); report.result = 'PASS';
} catch (error) {
  report.failure = { phase, kind: ['AssertionError', 'Error', 'TypeError'].includes(error?.name) ? error.name : 'Error',
    sqlState: /^[0-9A-Z]{5}$/.test(error?.code ?? '') ? error.code : null,
    actual: ['number', 'boolean'].includes(typeof error?.actual) ? error.actual : undefined,
    expected: ['number', 'boolean'].includes(typeof error?.expected) ? error.expected : undefined };
  console.error('FAIL production migration rehearsal ' + JSON.stringify(report.failure)); process.exitCode = 1;
} finally {
  for (const child of children.reverse()) await stop(child);
  if (issuerServer) { issuerServer.closeAllConnections(); await new Promise(resolve => issuerServer.close(resolve)); }
  await pool?.end();
  let schemaRemoved = !schemaCreated;
  try {
    if (schemaCreated && admin) { await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); schemaRemoved = (await admin.query('SELECT to_regnamespace($1) AS remaining', [schema])).rows[0].remaining === null; }
  } catch { schemaRemoved = false; }
  await admin?.end();
  let sourceRemoved = !work;
  try { if (work) { rmSync(work, { recursive: true, force: true }); sourceRemoved = !existsSync(work); } } catch { sourceRemoved = false; }
  report.completedAt = new Date().toISOString(); report.cleanup = { ownedRuntimeStopped: children.every(child => child.exitCode !== null || Boolean(child.signalCode)), ownedSchemaRemoved: schemaRemoved, ownedSourceCopyRemoved: sourceRemoved };
  if (!Object.values(report.cleanup).every(Boolean)) { report.result = 'FAIL'; process.exitCode = 1; }
  mkdirSync(dirname(output), { recursive: true }); writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
}
