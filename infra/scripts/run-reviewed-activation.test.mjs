import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync, chmodSync, symlinkSync, linkSync, unlinkSync, rmSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { parseArguments, validateConfig, profiles, readProtectedFile, readPinnedFile, prefilterRefresh,
  createAdminSession, readJobSnapshot, validateQueued, executePrepared } from './run-reviewed-activation.mjs';

const id = '11111111-1111-4111-8111-111111111111';
const config = { contract: 'accesslobby.reviewed-activation-runner.v1', profile: 'legacy',
  issuer: 'https://iam.example.test/realms/accesslobby-first-party', internalBase: 'http://iam:8080',
  apiRoot: '/app/apps/api', helperFile: '/app/infra/scripts/private-client-token.mjs',
  databaseUrlFile: '/run/operator/db-url', adminSessionFile: '/run/operator/admin.json',
  adminSessionCustody: 'borrowed', environment: 'existing' };
const queued = { job_status: 'queued', application_status: 'requested', trust_class: 'unreviewed', attempt: 0, max_attempts: 5 };
const succeeded = { job_status: 'succeeded', application_status: 'active', trust_class: 'first_party', linked: true, attempt: 1, max_attempts: 5 };

test('CLI requires exact selected job, observed snapshot attempt and serialized-window acknowledgement', () => {
  assert.equal(parseArguments(['--config', '/run/operator/config', '--job', id]).execute, false);
  assert.deepEqual(parseArguments(['--config', '/run/operator/config', '--job', id, '--observed-attempt', '0', '--execute', '--acknowledge-serialized-execution']),
    { config: '/run/operator/config', jobId: id, observedAttempt: 0, execute: true, serializedExecutionAcknowledged: true });
  assert.throws(() => parseArguments(['--config', '/x', '--job', id, '--observed-attempt', '0', '--execute']), /serialized_execution_acknowledgement_required/);
  for (const args of [['--next'], ['--config', '/x', '--job', id, '--execute'],
    ['--config', '/x', '--job', id, '--token', 'private-value'], ['--config', '/x', '--job', id, '--observed-attempt', '5'],
    ['--config', '/x', '--job', id, '--expected-attempt', '0'], ['--config', '/x', '--job', id, '--acknowledge-serialized-execution']]) {
    assert.throws(() => parseArguments(args));
  }
});

test('owned mode-0600 FIFOs are rejected without blocking by both file readers; regular files remain readable', () => {
  const dir = mkdtempSync(join(homedir(), '.al-activation-fifo-')); chmodSync(dir, 0o700);
  try {
    const fifo = join(dir, 'private-input'); execFileSync('mkfifo', ['--mode=600', fifo]);
    const moduleUrl = new URL('./run-reviewed-activation.mjs', import.meta.url).href;
    for (const reader of ['readProtectedFile', 'readPinnedFile']) {
      const script = `import{${reader}}from${JSON.stringify(moduleUrl)};
        try{${reader}(process.argv[1]${reader === 'readPinnedFile' ? ",'0'.repeat(64)" : ''});process.exitCode=2;}
        catch(error){console.info(JSON.stringify({code:error.code}));}`;
      const result = execFileSync(process.execPath, ['--input-type=module', '-e', script, fifo],
        { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'pipe'] });
      assert.equal(JSON.parse(result).code, reader === 'readProtectedFile' ? 'private_file_refused' : 'runtime_file_refused');
    }
    const file = join(dir, 'regular'); writeFileSync(file, 'regular-input', { mode: 0o600 });
    assert.equal(readProtectedFile(file).toString(), 'regular-input');
    assert.equal(readPinnedFile(file, createHash('sha256').update('regular-input').digest('hex')).toString(), 'regular-input');
  } finally { rmSync(dir, { recursive: true }); }
});

test('profiles and native fixture boundary refuse implicit version or insecure public transport', () => {
  assert.equal(validateConfig(config).profile, 'legacy');
  assert.notEqual(profiles.legacy.helperSha256, profiles.selected.helperSha256);
  for (const delta of [{ profile: 'auto' }, { internalBase: 'https://iam.example.test' },
    { issuer: 'http://iam.example.test/realms/accesslobby-first-party' },
    { issuer: 'https://iam.example.test/realms/master' }, { helperFile: '/run/operator/helper.mjs' }, { verifyToken: 'fake' }]) {
    assert.throws(() => validateConfig({ ...config, ...delta }));
  }
  const native = { ...config, environment: 'isolated-native-fixture', issuer: 'http://localhost:8080/realms/accesslobby-first-party' };
  assert.throws(() => validateConfig(native, {}));
  assert.equal(validateConfig(native, { CI: 'true', GITHUB_ACTIONS: 'true' }).environment, 'isolated-native-fixture');
});

test('private files reject public modes, symlinks and writable non-sticky ancestry; code pins reject wrong bytes', () => {
  const dir = mkdtempSync(join(homedir(), '.al-activation-reader-')); chmodSync(dir, 0o700);
  try {
    const file = join(dir, 'secret'); writeFileSync(file, 'PRIVATE-SENTINEL', { mode: 0o600 });
    assert.equal(readProtectedFile(file).toString(), 'PRIVATE-SENTINEL');
    chmodSync(file, 0o640); assert.throws(() => readProtectedFile(file)); chmodSync(file, 0o600);
    symlinkSync(file, join(dir, 'link')); assert.throws(() => readProtectedFile(join(dir, 'link')));
    linkSync(file, join(dir, 'hard-link')); assert.throws(() => readProtectedFile(file)); unlinkSync(join(dir, 'hard-link'));
    assert.throws(() => readProtectedFile(file, 4));
    const badDir = join(dir, 'writable'); mkdirSync(badDir, { mode: 0o777 }); chmodSync(badDir, 0o777);
    writeFileSync(join(badDir, 'secret'), 'PRIVATE-SENTINEL', { mode: 0o600 });
    assert.throws(() => readProtectedFile(join(badDir, 'secret')));
    chmodSync(file, 0o644); const digest = createHash('sha256').update('PRIVATE-SENTINEL').digest('hex');
    assert.equal(readPinnedFile(file, digest).toString(), 'PRIVATE-SENTINEL');
    assert.throws(() => readPinnedFile(file, '0'.repeat(64)), /runtime_hash_mismatch/);
    assert.equal(readPinnedFile(file, ['0'.repeat(64), digest]).toString(), 'PRIVATE-SENTINEL');
    assert.throws(() => readPinnedFile(file, ['0'.repeat(64), '1'.repeat(64)]), /runtime_hash_mismatch/);
    assert.throws(() => readPinnedFile(file, []), /runtime_file_refused/);
    assert.throws(() => readPinnedFile(file, [digest, 'not-a-hash']), /runtime_file_refused/);
    chmodSync(file, 0o666); assert.throws(() => readPinnedFile(file, digest));
  } finally { rmSync(dir, { recursive: true }); }
});

test('CLI error serialization never emits malformed private JSON or arbitrary exception details', () => {
  const dir = mkdtempSync(join(homedir(), '.al-activation-output-')); chmodSync(dir, 0o700);
  try {
    const file = join(dir, 'config.json'); writeFileSync(file, '{"PRIVATE-SENTINEL-password":', { mode: 0o600 });
    let raw;
    try { execFileSync(process.execPath, [new URL('./run-reviewed-activation.mjs', import.meta.url).pathname, '--config', file, '--job', id], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (error) { raw = error.stdout; assert.equal(error.stderr, ''); }
    assert(raw); assert(!raw.includes('PRIVATE-SENTINEL')); assert(!raw.includes(file));
    assert.equal(JSON.parse(raw).passed, false);
  } finally { rmSync(dir, { recursive: true }); }
});

function jwt(claims) { return Buffer.from('{}').toString('base64url') + '.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.testsignature'; }
function adminFixture({ owned = false, lifetime = 60, badVersion = false, foreignRefresh = false, failedLogout = false } = {}) {
  const now = Math.floor(Date.now() / 1000), issuer = 'https://iam.example.test/realms/master';
  const claims = { iss: issuer, sub: 'private-subject', sid: 'private-native-session', azp: 'admin-cli', iat: now, exp: now + lifetime };
  const refreshClaims = { ...claims, typ: 'Refresh', exp: now + 1800 };
  const calls = []; let ended = false;
  const jose = { createLocalJWKSet: value => value, jwtVerify: async raw => ({ payload: JSON.parse(Buffer.from(raw.split('.')[1], 'base64url').toString()) }) };
  const fetcher = async (url, init = {}) => {
    calls.push({ path: new URL(url).pathname, method: init.method ?? 'GET', grant: init.body?.get?.('grant_type') });
    assert.equal(init.redirect, 'error');
    if (url.endsWith('/certs')) return Response.json({ keys: [] });
    if (url.endsWith('/serverinfo')) return Response.json({ systemInfo: { version: badVersion ? '26.8.2' : '26.7.4' } });
    if (url.endsWith('/logout')) { ended = true; return new Response(null, { status: 204 }); }
    if (url.endsWith('/token')) {
      if (ended && !failedLogout) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return Response.json({ access_token: jwt({ ...claims, sid: foreignRefresh ? 'other-session' : claims.sid }), refresh_token: jwt(refreshClaims) });
    }
    throw new Error('PRIVATE-SENTINEL-arbitrary-upstream-error');
  };
  return { calls, config: { ...config, adminSessionCustody: owned ? 'owned' : 'borrowed' },
    session: { access_token: jwt(claims), ...(owned ? { refresh_token: jwt(refreshClaims) } : {}) }, jose, fetcher, claims, refreshClaims };
}

test('refresh prefilter refuses mismatches but makes no signature authority claim', () => {
  const f = adminFixture({ owned: true });
  prefilterRefresh(f.session.refresh_token, f.claims, f.claims.iss);
  for (const delta of [{ sid: 'foreign' }, { sub: 'foreign' }, { iss: 'https://foreign.test' }, { azp: 'foreign' }, { typ: 'Bearer' }, { exp: 0 }]) {
    assert.throws(() => prefilterRefresh(jwt({ ...f.refreshClaims, ...delta }), f.claims, f.claims.iss));
  }
});

test('borrowed preflight is read-only; short borrowed lifetime refuses execute before IAM writes', async () => {
  const f = adminFixture(); const session = await createAdminSession(f.config, f.session, f.jose, f.fetcher);
  assert.equal(await session.observeVersion(), '26.7.4');
  await assert.rejects(session.startExecute(), /borrowed_admin_lifetime_insufficient/);
  assert(f.calls.every(call => call.method === 'GET'));
  assert.deepEqual(await session.cleanupOwnedSession(), { custody: 'borrowed', attempted: false, ended: null, refreshSignatureVerified: false });
});

test('wrong engine profile refuses; owned native refresh must return the same signed session', async () => {
  const bad = adminFixture({ badVersion: true });
  const s = await createAdminSession(bad.config, bad.session, bad.jose, bad.fetcher);
  await assert.rejects(s.observeVersion(), /engine_profile_mismatch/);
  const foreign = adminFixture({ owned: true, foreignRefresh: true });
  const other = await createAdminSession(foreign.config, foreign.session, foreign.jose, foreign.fetcher);
  await assert.rejects(other.startExecute(), /admin_refresh_binding_refused/);
  const cleanup = await other.cleanupOwnedSession(); assert.equal(cleanup.ended, false);
  assert(!foreign.calls.some(call => call.path.endsWith('/logout')));
});

test('owned session refresh/end requires native denial and borrowed session is never ended', async () => {
  const f = adminFixture({ owned: true }); const session = await createAdminSession(f.config, f.session, f.jose, f.fetcher);
  await session.startExecute(); const cleanup = await session.cleanupOwnedSession();
  assert.equal(cleanup.ended, true); assert.equal(cleanup.refreshSignatureVerified, false);
  assert.equal(f.calls.filter(call => call.path.endsWith('/logout')).length, 1);
  const failed = adminFixture({ owned: true, failedLogout: true });
  const bad = await createAdminSession(failed.config, failed.session, failed.jose, failed.fetcher); await bad.startExecute();
  await assert.rejects(bad.cleanupOwnedSession(), /owned_admin_session_cleanup_failed/);
});

function executionFixture({ before = queued, workerState = 'succeeded', after = succeeded, helperCleanupFailure = false, cleanupFailure = false } = {}) {
  const calls = [], report = { activationCommitted: null, nativeClientReadbackVerified: false };
  const admin = { accessToken: 'private-admin', fetchHelper: async () => {},
    startExecute: async () => calls.push('admin-start'),
    observeScopedToken: async () => ({ signedLifetimeSeconds: 90 }),
    cleanupTemporary: async () => { calls.push('temporary-cleanup'); if (cleanupFailure) throw new Error('PRIVATE-SENTINEL-cleanup'); return { absent: true, attempted: true }; },
    cleanupOwnedSession: async () => { calls.push('admin-cleanup'); return { custody: 'owned', attempted: true, ended: true }; } };
  return { calls, report, options: { config: { ...config, adminSessionCustody: 'owned' }, jobId: id, observedAttempt: 0,
    serializedExecutionAcknowledged: true,
    snapshot: before, admin, report,
    withToken: async (opts, use) => { calls.push('scoped-token'); assert.deepEqual(Object.keys(opts).sort(), ['adminToken', 'base', 'fetcher', 'issuer']);
      const result = await use('temporary-private-token'); if (helperCleanupFailure) throw new Error('PRIVATE-SENTINEL-helper-cleanup'); return result; },
    runWorker: async (opts, job) => { calls.push('worker'); assert.equal(job, id); assert.deepEqual(Object.keys(opts).sort(), ['base', 'issuer', 'token']); return { state: workerState }; },
    readSnapshot: async () => after, verifyApplication: async () => true } };
}

test('one selected queued job uses scoped token and then independently reads state and cleans both owned layers', async () => {
  const f = executionFixture(); await executePrepared(f.options);
  assert.equal(f.report.activationCommitted, true); assert.equal(f.report.nativeClientReadbackVerified, true);
  assert.deepEqual(f.calls, ['admin-start', 'scoped-token', 'worker', 'temporary-cleanup', 'admin-cleanup']);
  assert.equal(f.report.attemptCheck, 'read_only_snapshot'); assert.equal(f.report.atomicAttemptFence, false);
  assert.equal(f.report.concurrentWorkersExcludedByTool, false); assert.equal(f.report.serializedExecutionAcknowledged, true);
});

test('unacknowledged orchestration refuses before any I/O and never claims atomic attempt fencing', async () => {
  const f = executionFixture(); f.options.serializedExecutionAcknowledged = false;
  await assert.rejects(executePrepared(f.options), /serialized_execution_acknowledgement_required/);
  assert.deepEqual(f.calls, []); assert.equal(f.report.atomicAttemptFence, false);
  assert.equal(f.report.concurrentWorkersExcludedByTool, false); assert.equal(f.report.serializedExecutionAcknowledged, false);
});

test('cleanup failure after committed activation retains committed=true and cannot produce a passing completion', async () => {
  for (const mode of ['helperCleanupFailure', 'cleanupFailure']) {
    const f = executionFixture({ [mode]: true }); await assert.rejects(executePrepared(f.options));
    assert.equal(f.report.activationCommitted, true); assert(f.calls.includes('admin-cleanup'));
    assert.equal(f.report.workerState, 'succeeded');
  }
});

test('native driver refuses non-CI and unsafe report parents before Docker or output writes', () => {
  const dir = mkdtempSync(join(homedir(), '.al-native-output-')); chmodSync(dir, 0o700);
  const script = new URL('./run-reviewed-activation-native.mjs', import.meta.url).pathname;
  try {
    for (const native of [false, true]) {
      if (native) chmodSync(dir, 0o770);
      const output = join(dir, 'must-not-exist.json'); let result;
      try { execFileSync(process.execPath, [script, '--profile', 'legacy', '--output', output], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
          CI: String(native), GITHUB_ACTIONS: String(native), PRIVATE_SENTINEL: 'PRIVATE-SENTINEL-never-report' },
      }); } catch (error) { assert.equal(error.status, 1); assert.equal(error.stderr, ''); result = JSON.parse(error.stdout); }
      assert.equal(result.passed, false); assert.equal(result.completedChecks, 0); assert.equal(result.cleanupPassed, true);
      assert(!existsSync(output)); assert(!JSON.stringify(result).includes('PRIVATE-SENTINEL'));
    }
  } finally { rmSync(dir, { recursive: true }); }
});

test('native embedded DNS, fixture seed and naturally aged refresh scripts parse as executable modules', () => {
  const source = readFileSync(new URL('./run-reviewed-activation-native.mjs', import.meta.url), 'utf8');
  let count = 0;
  for (const match of source.matchAll(/^const (dnsSource|seedSource|refreshProbe) = (`[\s\S]*?`);$/gm)) {
    const script = runInNewContext(match[2]);
    execFileSync(process.execPath, ['--check', '--input-type=module'], { input: script, stdio: ['pipe', 'pipe', 'pipe'] }); count++;
  }
  assert.equal(count, 3);
});

test('prior success never runs worker or creates a temporary client; failed/running and changed attempts are not retried', async () => {
  const done = executionFixture({ before: succeeded }); await executePrepared(done.options);
  assert.equal(done.report.workerState, 'not_run_already_committed'); assert(!done.calls.includes('scoped-token'));
  for (const before of [{ ...queued, job_status: 'failed' }, { ...queued, job_status: 'running' }, { ...queued, attempt: 1 }]) {
    assert.throws(() => validateQueued(before, 0));
    const f = executionFixture({ before, after: before }); await assert.rejects(executePrepared(f.options));
    assert(!f.calls.includes('scoped-token')); assert(!f.calls.includes('worker'));
  }
});

test('worker failure/idle fails closed without repair', async () => {
  for (const workerState of ['failed', 'idle']) {
    const f = executionFixture({ workerState, after: { ...queued, job_status: 'failed' } });
    await assert.rejects(executePrepared(f.options), /worker_did_not_succeed/);
    assert.equal(f.report.activationCommitted, false);
  }
});

test('lost final database readback replaces early snapshot facts with unknown and still cleans both owned layers', async () => {
  for (const before of [queued, succeeded]) {
    const f = executionFixture({ before });
    // run() records these early observations before the awaited worker/readback.
    Object.assign(f.report, { jobState: before.job_status, activationCommitted: before === succeeded,
      applicationActive: before.application_status === 'active' });
    f.options.readSnapshot = async () => { throw new Error('PRIVATE-SENTINEL-sql'); };
    f.options.verifyApplication = async () => assert.fail('Cannot verify a client without a final database snapshot');
    await assert.rejects(executePrepared(f.options), /activation_readback_failed/);
    assert.equal(f.report.activationCommitted, null); assert.equal(f.report.applicationActive, null);
    assert.equal(f.report.jobState, null); assert.equal(f.report.readbackUnavailable, true);
    assert.equal(f.report.nativeClientReadbackVerified, false);
    assert.deepEqual(f.calls.slice(-2), ['temporary-cleanup', 'admin-cleanup']);
    assert.equal(f.calls.filter(call => call === 'worker').length, before === queued ? 1 : 0);
    assert(!JSON.stringify(f.report).includes('PRIVATE-SENTINEL'));
  }
});

test('known database commit stays true when only native client verification fails and cleanup still runs', async () => {
  const f = executionFixture();
  f.options.verifyApplication = async () => { throw new Error('PRIVATE-SENTINEL-iam'); };
  await assert.rejects(executePrepared(f.options), /activation_readback_failed/);
  assert.equal(f.report.activationCommitted, true); assert.equal(f.report.applicationActive, true);
  assert.equal(f.report.jobState, 'succeeded'); assert.equal(f.report.nativeClientReadbackVerified, false);
  assert.equal(f.calls.filter(call => call === 'worker').length, 1);
  assert.deepEqual(f.calls.slice(-2), ['temporary-cleanup', 'admin-cleanup']);
  assert(!JSON.stringify(f.report).includes('PRIVATE-SENTINEL'));
});

test('snapshot reads use a read-only transaction, release connection and refuse untyped database state', async () => {
  const calls = []; const db = { query: async (sql, args) => { calls.push(sql); return sql.startsWith('SELECT') ? { rows: [queued] } : {}; }, release: () => calls.push('release') };
  assert.equal((await readJobSnapshot({ connect: async () => db }, id)).job_status, 'queued');
  assert.equal(calls[0], 'BEGIN READ ONLY'); assert.equal(calls.at(-1), 'release');
  const bad = { ...db, query: async sql => sql.startsWith('SELECT') ? { rows: [{ ...queued, job_status: 'PRIVATE-SENTINEL' }] } : {} };
  await assert.rejects(readJobSnapshot({ connect: async () => bad }, id), /job_snapshot_refused/);
});
