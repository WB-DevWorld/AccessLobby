/** Bounded capacity observation in the caller's disposable loopback API/PG
 * fixture. Synthetic credentials and rows only; never a production SLA, load
 * ceiling, live login, staging test or authorization derived from JWT claims. */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { availableParallelism, cpus, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { POSTGRES_VERSION_NUM } from './postgres-image.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const output = join(root, 'artifacts/production-capacity/report.json');
const sha256 = value => createHash('sha256').update(value).digest('hex');
const jsonLimit = 128 * 1024, csvLimit = 1024 * 1024;
const csvHeader = ['personId', 'personStatus', 'grantStatus', 'effectiveStatus', 'grantedAt', 'grantedByPersonId', 'expiresAt', 'revokedAt', 'entryAllowed', 'name'];
const round = number => Math.round(number * 1000) / 1000;
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function treeDigest(directory) {
  const entries = [];
  const walk = (path, prefix = '') => {
    for (const item of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.isDirectory()) walk(join(path, item.name), prefix + item.name + '/');
      else if (item.isFile()) entries.push([prefix + item.name, sha256(readFileSync(join(path, item.name)))]);
    }
  };
  walk(directory); return sha256(JSON.stringify(entries));
}

async function boundedBody(response, limit) {
  const reader = response.body?.getReader(); assert(reader, 'Expected a response body');
  const chunks = []; let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) { await reader.cancel(); throw new Error('bounded_body_limit'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return { text: Buffer.concat(chunks).toString('utf8'), bytes };
}

function summary(metric) {
  const values = [...metric.latencies].sort((a, b) => a - b);
  const quantile = q => values.length ? round(values[Math.ceil(values.length * q) - 1]) : null;
  return { requests: metric.requests, errors: metric.errors, statusCounts: metric.statusCounts,
    errorCategories: metric.errorCategories, concurrencyLimit: metric.concurrencyLimit, peakInFlight: metric.peakInFlight,
    elapsedMs: round(metric.elapsedMs || (metric.lastCompletedAt ?? 0) - (metric.firstStartedAt ?? 0)), latencyMs: { p50: quantile(0.5), p95: quantile(0.95), max: values.length ? round(values.at(-1)) : null },
    responseBytes: { total: metric.bytes, max: metric.maxBytes }, responseRows: { total: metric.rows, max: metric.maxRows } };
}

/** Same context as the other joined helpers. The caller owns API startup and
 * complete schema cleanup. An optional owned-process completion runs before
 * report publication. This helper never changes another helper's rows. */
export async function runProductionCapacitySmoke({ pool, issuer, apiOrigin, mint, check, noPrivateValues, completeOwnedApi }) {
  const report = { contract: 'accesslobby.production-capacity.v0.1', result: 'FAIL', startedAt: new Date().toISOString(),
    scope: 'owned isolated local API and PostgreSQL; synthetic signed issuer; controlled cohort only',
    staging: 'NOT RUN', production: 'NOT RUN', liveIam: 'NOT RUN', productionCapacity: 'NOT QUALIFIED', sla: 'NOT DEFINED',
    syntheticTokenLifetimeSeconds: 300, requestDeadlineMs: 8000, responseLimitsBytes: { json: jsonLimit, csv: csvLimit },
    requestAccounting: 'all HTTP requests issued by this helper, including fixture creation and negative controls; caller health checks and other helpers excluded',
    configuredApiPoolMax: { value: 10, basis: 'joined caller candidate database factory; not an inferred saturation limit' },
    latencyDefinition: 'request start through full bounded body read, parsing, privacy and result validation; nearest-rank percentiles; no warmup excluded',
    cleanup: 'caller drops its entire owned schema; no shared rows changed', checks: [], workloads: {} };
  const secrets = new Set(), metrics = new Map(); let phase = 'preflight', completedRequests = 0;
  const privateAbsent = value => {
    noPrivateValues(value); const text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const secret of secrets) assert(!text.includes(secret), 'Private synthetic authentication reached capacity output');
    assert(!/"(?:subject|sid|receipt|receiptHash|accessToken|idToken)"\s*:/.test(text), 'Private authentication field reached capacity output');
  };
  const runCheck = async (name, work) => {
    phase = name;
    try { await check(name, work); report.checks.push({ name, result: 'PASS' }); }
    catch { report.checks.push({ name, result: 'FAIL' }); throw new Error('capacity_check_failed'); }
  };
  const metricFor = name => {
    if (!metrics.has(name)) metrics.set(name, { requests: 0, errors: 0, statusCounts: {}, errorCategories: {}, latencies: [],
      bytes: 0, maxBytes: 0, rows: 0, maxRows: 0, concurrencyLimit: 1, inFlight: 0, peakInFlight: 0, elapsedMs: 0 });
    return metrics.get(name);
  };
  async function request(group, path, bearer, { status = 200, body, csv = false, validate = () => 0 } = {}) {
    const metric = metricFor(group), started = performance.now(); let category = 'transport';
    metric.firstStartedAt ??= started;
    metric.requests++; metric.inFlight++; metric.peakInFlight = Math.max(metric.peakInFlight, metric.inFlight);
    try {
      const response = await fetch(apiOrigin + path, { method: body ? 'POST' : 'GET', redirect: 'error',
        headers: { ...(bearer ? { authorization: 'Bearer ' + bearer } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(8000) });
      completedRequests++; metric.statusCounts[response.status] = (metric.statusCounts[response.status] ?? 0) + 1;
      category = 'unexpected_status';
      if (response.status !== status) { await response.body?.cancel(); throw new Error('capacity_http_status'); }
      category = 'response_bound_or_validation';
      assert.match(response.headers.get('cache-control') ?? '', /no-store/);
      const data = await boundedBody(response, csv ? csvLimit : jsonLimit);
      metric.bytes += data.bytes; metric.maxBytes = Math.max(metric.maxBytes, data.bytes);
      privateAbsent(data.text);
      if (!csv) assert.equal(response.headers.get('content-type')?.split(';')[0], 'application/json');
      const value = csv ? data.text : JSON.parse(data.text);
      const rows = validate(value, response); assert(Number.isSafeInteger(rows) && rows >= 0);
      metric.rows += rows; metric.maxRows = Math.max(metric.maxRows, rows);
      return value;
    } catch {
      metric.errors++; metric.errorCategories[category] = (metric.errorCategories[category] ?? 0) + 1;
      throw new Error('capacity_request_failed');
    } finally { metric.lastCompletedAt = performance.now(); metric.latencies.push(metric.lastCompletedAt - started); metric.inFlight--; }
  }
  async function cohort(name, count, concurrency, work) {
    const metric = metricFor(name), started = performance.now(); metric.concurrencyLimit = concurrency;
    let index = 0, failed = false;
    await Promise.all(Array.from({ length: concurrency }, async () => {
      for (;;) {
        const current = index++; if (current >= count) return;
        try { await work(current); } catch { failed = true; }
      }
    }));
    metric.elapsedMs += performance.now() - started;
    assert(!failed && metric.errors === 0, 'A bounded capacity cohort failed');
  }
  const dataSize = async () => {
    const counts = (await pool.query(`SELECT (SELECT count(*)::int FROM persons) AS persons,
      (SELECT count(*)::int FROM iam_subject_links) AS subject_links,
      (SELECT count(*)::int FROM applications) AS applications,
      (SELECT count(*)::int FROM application_grants) AS grants`)).rows[0];
    const bytes = (await pool.query(`SELECT COALESCE(sum(pg_total_relation_size(c.oid)),0)::text AS bytes
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=current_schema() AND c.relkind='r'`)).rows[0].bytes;
    return { ...counts, schemaTableAndIndexBytes: Number(bytes) };
  };
  try {
    for (const endpoint of [issuer, apiOrigin]) {
      const url = new URL(endpoint);
      assert(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname) && !url.username && !url.password && !url.search && !url.hash,
        'Capacity smoke requires disposable loopback endpoints');
    }
    assert(new URL(apiOrigin).origin === apiOrigin);
    assert(process.env.TEST_DATABASE_URL && ['127.0.0.1', 'localhost'].includes(new URL(process.env.TEST_DATABASE_URL).hostname));
    const schema = (await pool.query('SELECT current_schema() AS schema')).rows[0].schema;
    assert(/^al(?:admin|iso)_[a-f0-9]{16}$/.test(schema), 'Capacity smoke requires caller-owned isolated schema');
    assert(['127.0.0.1', 'localhost'].includes(new URL(pool.options.connectionString).hostname));
    assert.equal((await pool.query('SHOW server_version_num')).rows[0].server_version_num, String(POSTGRES_VERSION_NUM));
    report.source = { commit: git('rev-parse', 'HEAD'), dirtyWorktree: Boolean(git('status', '--porcelain')),
      helperSha256: sha256(readFileSync(fileURLToPath(import.meta.url))),
      apiSourceSha256: treeDigest(join(root, 'apps/api/src')), apiCompiledSha256: treeDigest(join(root, 'apps/api/dist')),
      dependencyLockSha256: sha256(readFileSync(join(root, 'pnpm-lock.yaml'))) };
    report.environment = { node: process.version, platform: process.platform, arch: process.arch, logicalCpus: cpus().length,
      availableParallelism: availableParallelism(), hostMemoryBytes: totalmem(), postgresVersionNum: POSTGRES_VERSION_NUM,
      postgresMaxConnections: Number((await pool.query('SHOW max_connections')).rows[0].max_connections),
      callerResidentBytesAtStart: process.memoryUsage().rss, loopbackOnly: true, schemaIsolationVerified: true };
    report.dataBefore = await dataSize();
    phase = 'fixture_setup';
    const { manageOperatorRole } = await import(pathToFileURL(join(root, 'apps/api/dist/manage-operator.js')).href);
    const tag = 'capacity-' + randomBytes(6).toString('hex');
    const actors = Object.fromEntries(['owner', 'reader', 'foreign'].map(name => [name, { id: randomUUID(),
      subject: 'private-capacity-subject-' + randomUUID(), sid: 'private-capacity-sid-' + randomUUID() }]));
    const initial = Array.from({ length: 12 }, () => ({ subject: 'private-capacity-first-' + randomUUID(), sid: randomUUID() }));
    for (const actor of [...Object.values(actors), ...initial]) { secrets.add(actor.subject); secrets.add(actor.sid); }
    for (const actor of Object.values(actors)) {
      await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [actor.id]);
      await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [issuer, actor.subject, actor.id]);
    }
    await manageOperatorRole(pool, actors.reader.id, 'grant', 'support_reader', tag + '-synthetic-fixture');
    async function fresh(actor) {
      const exp = Math.floor(Date.now() / 1000) + 300;
      const token = await mint(actor, 'accesslobby-web', { exp }); secrets.add(token);
      const decoded = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
      assert(decoded.exp === exp && Number.isSafeInteger(decoded.iat) && decoded.exp - decoded.iat >= 299 && decoded.exp - decoded.iat <= 300,
        'Expected fresh signed 300 second synthetic actors');
      return token;
    }
    const tokens = Object.fromEntries(await Promise.all(Object.entries(actors).map(async ([name, actor]) => [name, await fresh(actor)])));
    const initialTokens = await Promise.all(initial.map(fresh));
    const directoryPrefix = randomBytes(4).toString('hex'), grantPrefix = randomBytes(4).toString('hex');
    assert.notEqual(directoryPrefix, grantPrefix);
    const ids = (prefix, count) => Array.from({ length: count }, (_, i) => prefix + '-0000-4000-8000-' + i.toString(16).padStart(12, '0'));
    const directoryIds = ids(directoryPrefix, 51), grantIds = ids(grantPrefix, 1001);
    await pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[...directoryIds, ...grantIds]]);
    const app = await request('fixture_setup', '/v1/applications', tokens.owner, { status: 201, body: {
      name: 'Local capacity grant fixture', clientId: tag, platform: 'web', redirectUri: 'https://capacity.example.test/callback',
      logoutUri: 'https://capacity.example.test/', visibility: 'hidden', admission: 'grant_required',
    } });
    // Prior-activation fixture only. No DNS proof, worker, IAM provisioning,
    // application activation or peer launch is performed by this measurement.
    await pool.query(`UPDATE applications SET status='active',trust_class='first_party',activated_at=clock_timestamp(),
      origin_verified_at=clock_timestamp(),origin_verified_host=$2,review_reference=$3 WHERE id=$1`,
    [app.id, app.originVerificationHost, tag + '-synthetic-prior-activation']);
    await pool.query(`INSERT INTO application_grants(application_id,person_id,status,granted_by)
      SELECT $1,unnest($2::uuid[]),'active',$3`, [app.id, grantIds, actors.owner.id]);
    report.fixture = { prelinkedActors: 3, unresolvedIdentitySubjects: 12, directoryPersons: 51, grantPersons: 1001,
      applications: 1, grants: 1001, roles: 1, signed300secondTokens: 15, expiredNegativeTokens: 1,
      priorActivation: 'synthetic SQL fixture; no live activation' };
    report.dataWithFixture = await dataSize();
    const identityIds = new Map();
    const identity = i => value => {
      assert(value.contract === 'accesslobby.identity.v0.1' && value.person?.status === 'active');
      assert(/^[a-f0-9-]{36}$/.test(value.person.id));
      if (identityIds.has(i)) assert.equal(value.person.id, identityIds.get(i)); else identityIds.set(i, value.person.id);
      assert.deepEqual(Object.keys(value.person).sort(), ['id', 'status']); return 1;
    };
    const directory = page => value => {
      const wanted = directoryIds.slice(page * 25, page * 25 + 25);
      assert.equal(value.contract, 'accesslobby.admin.v0.1');
      assert.deepEqual(value.people.map(person => person.id), wanted);
      assert(value.people.every(person => person.status === 'active'));
      for (const person of value.people) assert.deepEqual(Object.keys(person).sort(), ['applicationCount', 'createdAt', 'id', 'organizationCount', 'status']);
      assert.equal(value.nextCursor, page < 2 ? wanted.at(-1) : null); return wanted.length;
    };
    const directoryPath = page => '/v1/admin/people?q=' + directoryPrefix + '&status=active' + (page ? '&after=' + directoryIds[page * 25 - 1] : '');
    const grants = page => value => {
      const start = page === 2 ? 1000 : page * 25, wanted = grantIds.slice(start, start + 25);
      assert.equal(value.contract, 'accesslobby.application-grants.v0.1'); assert.equal(value.application.id, app.id);
      assert.deepEqual(Object.keys(value.application).sort(), ['admission', 'clientId', 'id', 'name', 'status', 'trustClass']);
      assert.deepEqual(value.grants.map(grant => grant.personId), wanted);
      assert(value.grants.every(grant => grant.personStatus === 'active' && grant.status === 'active' && grant.expired === false));
      for (const grant of value.grants) assert.deepEqual(Object.keys(grant).sort(),
        ['expired', 'expiresAt', 'grantedAt', 'grantedByPersonId', 'name', 'personId', 'personStatus', 'revokedAt', 'signedIn', 'status']);
      assert.equal(value.nextCursor, page === 2 ? null : wanted.at(-1)); return wanted.length;
    };
    const grantsPath = page => '/v1/applications/' + app.id + '/grants' + (page ? '?after=' + grantIds[page === 2 ? 999 : 24] : '');
    const csv = (text, response) => {
      assert.match(response.headers.get('content-type') ?? '', /^text\/csv;\s*charset=utf-8$/i);
      assert.equal(response.headers.get('content-disposition'), 'attachment; filename="app-entry-grants.csv"');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(response.headers.get('x-accesslobby-export-count'), '1000');
      assert.equal(response.headers.get('x-accesslobby-export-truncated'), 'true');
      assert(text.endsWith('\r\n')); const lines = text.slice(0, -2).split('\r\n'); assert.equal(lines.length, 1001);
      assert.equal(lines[0], csvHeader.map(cell => '"' + cell + '"').join(','));
      for (let i = 0; i < 1000; i++) {
        // Independent parser for this fixture's UUID/status/time/boolean-only
        // columns. Arbitrary quoted user metadata is not a CSV column here.
        assert.match(lines[i + 1], /^"[^"\r\n]*"(?:,"[^"\r\n]*"){9}$/);
        const cells = lines[i + 1].slice(1, -1).split('","');
        assert.equal(cells[0], grantIds[i]); assert.equal(cells[1], 'active'); assert.equal(cells[2], 'active');
        assert.equal(cells[3], 'active'); assert.equal(cells[5], actors.owner.id);
        assert.equal(cells[6], ''); assert.equal(cells[7], ''); assert.equal(cells[8], 'true'); assert.equal(cells[9], '');
      }
      assert(!text.includes(grantIds.at(-1)), 'Truncated CSV disclosed its omitted row'); return 1000;
    };
    await runCheck('capacity initial identity cohort resolves 12 fresh subjects twice with concurrency 4 and no duplicate people', async () => {
      await cohort('identity_initial', 24, 4, n => { const i = Math.floor(n / 2); return request('identity_initial', '/v1/me', initialTokens[i], { validate: identity(i) }); });
      assert.equal(identityIds.size, 12); assert.equal(new Set(identityIds.values()).size, 12);
      const persisted = (await pool.query('SELECT count(*)::int AS count,count(DISTINCT person_id)::int AS people FROM iam_subject_links WHERE issuer=$1 AND subject=ANY($2::text[])',
        [issuer, initial.map(actor => actor.subject)])).rows[0];
      assert(persisted.count === 12 && persisted.people === 12);
    });
    await runCheck('capacity repeat identity resolution observes 48 successful requests with concurrency 4', async () => {
      await cohort('identity_existing', 48, 4, n => request('identity_existing', '/v1/me', initialTokens[n % 12], { validate: identity(n % 12) }));
    });
    await runCheck('capacity operator paging returns only the 51 owned filtered people across 25 row pages', async () => {
      await cohort('operator_paging', 24, 4, n => request('operator_paging', directoryPath(n % 3), tokens.reader, { validate: directory(n % 3) }));
    });
    await runCheck('capacity owner grant paging stays bounded at 25 rows and returns exact owned first second and tail pages', async () => {
      await cohort('owner_grant_paging', 24, 4, n => request('owner_grant_paging', grantsPath(n % 3), tokens.owner, { validate: grants(n % 3) }));
    });
    await runCheck('capacity owner CSV exports remain private bounded and explicitly truncated at 1000 of 1001 stored grants', async () => {
      await cohort('owner_csv', 8, 2, () => request('owner_csv', '/v1/applications/' + app.id + '/grants/export', tokens.owner, { csv: true, validate: csv }));
    });
    await runCheck('capacity authorization denies anonymous ordinary foreign expired and currently revoked actors without private rows', async () => {
      const deny = (error, contains) => value => {
        assert.equal(value.error, error); assert(!Object.hasOwn(value, 'people') && !Object.hasOwn(value, 'grants') && !Object.hasOwn(value, 'application'));
        for (const id of contains) assert(!JSON.stringify(value).includes(id)); return 0;
      };
      const protectedIds = [app.id, ...directoryIds, ...grantIds];
      await request('negative_authorization', directoryPath(0), undefined, { status: 401, validate: deny('unauthorized', protectedIds) });
      await request('negative_authorization', directoryPath(0), tokens.owner, { status: 403, validate: deny('operator_access_denied', protectedIds) });
      for (const path of [grantsPath(0), '/v1/applications/' + app.id + '/grants/export']) {
        await request('negative_authorization', path, tokens.foreign, { status: 404, validate: deny('application_not_found', protectedIds) });
      }
      const expired = await mint(actors.reader, 'accesslobby-web', { exp: Math.floor(Date.now() / 1000) - 60 }); secrets.add(expired);
      await request('negative_authorization', directoryPath(0), expired, { status: 401, validate: deny('unauthorized', protectedIds) });
      await manageOperatorRole(pool, actors.reader.id, 'revoke', 'support_reader', tag + '-synthetic-revocation');
      await request('negative_authorization', directoryPath(0), tokens.reader, { status: 403, validate: deny('operator_access_denied', protectedIds) });
      await request('negative_authorization', grantsPath(0), tokens.owner, { validate: grants(0) });
    });
    report.dataAfter = await dataSize();
    assert.equal(report.dataAfter.persons - report.dataBefore.persons, 1067);
    assert.equal(report.dataAfter.subject_links - report.dataBefore.subject_links, 15);
    assert.equal(report.dataAfter.applications - report.dataBefore.applications, 1);
    assert.equal(report.dataAfter.grants - report.dataBefore.grants, 1001);
    report.sourceUnchanged = report.source.apiSourceSha256 === treeDigest(join(root, 'apps/api/src')) &&
      report.source.apiCompiledSha256 === treeDigest(join(root, 'apps/api/dist'));
    assert(report.sourceUnchanged, 'Candidate API changed during capacity observation');
    report.result = 'PASS';
  } catch {
    report.failure = { phase, category: 'bounded_capacity_qualification_failed' };
  } finally {
    report.environment && (report.environment.callerResidentBytesAtEnd = process.memoryUsage().rss);
    for (const [name, metric] of metrics) report.workloads[name] = summary(metric);
    report.http = { requests: [...metrics.values()].reduce((n, metric) => n + metric.requests, 0), completedResponses: completedRequests,
      errors: [...metrics.values()].reduce((n, metric) => n + metric.errors, 0) };
    if (completeOwnedApi !== undefined) {
      report.apiProcess = { scope: 'separate caller-owned compiled API process; same schema, issuer and startup environment except port',
        requestBudgetConfigurationChanged: false, browserApiRestarted: false, stoppedBeforeReport: false };
      try {
        await completeOwnedApi();
        report.apiProcess.stoppedBeforeReport = true;
      } catch {
        report.result = 'FAIL';
        report.failure = { phase: 'owned_api_cleanup', category: 'owned_capacity_api_cleanup_failed' };
      }
    }
    report.completedAt = new Date().toISOString();
    report.interpretation = 'Single short local controlled-cohort observation. No saturation point, sustained demand, production hardware, distributed network, live IAM or production SLA is qualified.';
    privateAbsent(report); mkdirSync(dirname(output), { recursive: true }); writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  }
  if (report.result !== 'PASS') throw new Error('Production capacity qualification failed at ' + phase);
  return report;
}
