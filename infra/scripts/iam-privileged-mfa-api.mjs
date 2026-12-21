/** Actual compiled-API qualification used only by the owned native MFA engine.
 * No signer, synthetic claim, remote API fallback or raw diagnostic artifact.
 */
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { POSTGRES_VERSION_NUM } from './postgres-image.mjs';

const schemaPattern = /^almfa_[0-9a-f]{16}$/;
const rolePattern = /^almfa_role_[0-9a-f]{16}$/;
const sha = data => createHash('sha256').update(data).digest('hex');

export function qualificationDatabaseUrl(source, expectedDatabase = 'accesslobby_iam_lifecycle') {
  assert(typeof source === 'string' && source.length > 0, 'Explicit isolated PostgreSQL URL required');
  const value = new URL(source);
  assert(['postgres:', 'postgresql:'].includes(value.protocol) && ['127.0.0.1', 'localhost'].includes(value.hostname) &&
    value.pathname === '/' + expectedDatabase && !value.hash && !value.search, 'Expected the existing loopback CI lifecycle database without parameter overrides');
  return value;
}

/** The application login owns only its random schema and has no inherited role.
 * A default search_path also prevents a URL-options regression reaching public.
 */
export async function createOwnedPostgres({ source, apiRoot, expectedDatabase }) {
  const database = qualificationDatabaseUrl(source, expectedDatabase);
  const requireApi = createRequire(join(apiRoot, 'apps/api/package.json'));
  const { Pool } = requireApi('pg');
  const suffix = randomBytes(8).toString('hex'), schema = 'almfa_' + suffix, role = 'almfa_role_' + suffix;
  assert(schemaPattern.test(schema) && rolePattern.test(role));
  const password = randomBytes(32).toString('hex');
  assert(/^[0-9a-f]{64}$/.test(password));
  const admin = new Pool({ connectionString: database.href, max: 2, connectionTimeoutMillis: 5000, statement_timeout: 5000 });
  admin.on('error', () => {});
  let roleCreated = false, schemaCreated = false, pool, closed = false, databaseName;
  async function close() {
    if (closed) return;
    let failed = false;
    if (pool) { try { await pool.end(); } catch { failed = true; } }
    try { if (schemaCreated) await admin.query(`DROP SCHEMA ${schema} CASCADE`); } catch { failed = true; }
    try { if (roleCreated && databaseName) await admin.query(`REVOKE CONNECT ON DATABASE "${databaseName}" FROM ${role}`); } catch { failed = true; }
    try { if (roleCreated) await admin.query(`DROP ROLE ${role}`); } catch { failed = true; }
    try { await admin.end(); } catch { failed = true; }
    closed = true;
    assert.equal(failed, false, 'Owned PostgreSQL cleanup failed');
  }
  try {
    const found = (await admin.query("SELECT current_database() AS name,current_setting('server_version_num') AS version")).rows[0];
    assert.equal(found.version, String(POSTGRES_VERSION_NUM), 'The pinned PostgreSQL release is required');
    databaseName = found.name; assert(/^[A-Za-z0-9_]+$/.test(databaseName));
    // Only generated fixed-alphabet identifiers/password enter these DDL forms;
    // no protected request, token, URL or caller-supplied SQL is interpolated.
    await admin.query(`CREATE ROLE ${role} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`);
    roleCreated = true;
    await admin.query(`CREATE SCHEMA ${schema} AUTHORIZATION ${role}`); schemaCreated = true;
    await admin.query(`GRANT CONNECT ON DATABASE "${databaseName}" TO ${role}`);
    await admin.query(`ALTER ROLE ${role} IN DATABASE "${databaseName}" SET search_path TO ${schema}`);
    database.username = role; database.password = password; database.searchParams.set('options', '-c search_path=' + schema);
    pool = new Pool({ connectionString: database.href, max: 4, connectionTimeoutMillis: 5000, statement_timeout: 5000 });
    pool.on('error', () => {});
    assert.equal((await pool.query('SELECT current_schema() AS name')).rows[0].name, schema, 'Owned schema route was not applied');
    return { pool, databaseUrl: database.href, schema, role, serverVersionNum: POSTGRES_VERSION_NUM, close };
  } catch (error) { await close(); throw error; }
}

async function freePort() {
  const server = createServer(); await new Promise(done => server.listen(0, '127.0.0.1', done));
  const port = server.address().port; await new Promise(done => server.close(done)); return port;
}

export async function stopOwnedApi(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const ended = once(child, 'exit').then(() => true, () => false);
  async function observedExit(milliseconds) {
    let timer;
    try { return await Promise.race([ended, new Promise(done => { timer = setTimeout(() => done(false), milliseconds); })]); }
    finally { clearTimeout(timer); }
  }
  child.kill('SIGTERM');
  if (await observedExit(5000)) return;
  child.kill('SIGKILL');
  assert.equal(await observedExit(2000), true, 'Owned API exit was not confirmed after bounded cleanup');
}

async function privateCli(path, request, directory, env) {
  const input = join(directory, 'cutoff-' + randomBytes(8).toString('hex') + '.json');
  await writeFile(input, JSON.stringify(request), { mode: 0o600, flag: 'wx' });
  assert.equal((await stat(input)).mode & 0o777, 0o600);
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [path, '--request', input], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', count = 0;
    const timeout = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('owned_cutoff_cli_deadline')); }, 15000);
    child.stdout.on('data', block => { count += block.length; if (count > 16384) child.kill('SIGKILL'); else output += block; });
    child.stderr.on('data', () => {});
    child.on('error', () => { clearTimeout(timeout); reject(new Error('owned_cutoff_cli_unavailable')); });
    child.on('close', code => { clearTimeout(timeout); try { assert.equal(code, 0, 'Protected cutoff CLI refused'); const result = JSON.parse(output); assert.equal(result.changed, true); resolveResult(result); }
      catch { reject(new Error('owned_cutoff_cli_refused')); } });
  });
}

export async function createNativeApiQualification({ source, repository, issuer, privateDirectory, sourceSha }) {
  assert.equal(process.env.CI, 'true', 'Native API qualification is isolated CI only');
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Native API qualification requires the existing GitHub CI host');
  const apiRoot = resolve(process.env.IAM_MFA_API_REPOSITORY ?? repository);
  const main = join(apiRoot, 'apps/api/dist/main.js');
  const cutoff = join(apiRoot, 'apps/api/dist/invalidate-person-authentication-cli.js');
  const files = await Promise.all([readFile(main), readFile(cutoff)]);
  const { migrationFiles } = await import(pathToFileURL(join(apiRoot, 'apps/api/dist/migration-files.js')).href);
  const { manageOperatorRole } = await import(pathToFileURL(join(apiRoot, 'apps/api/dist/manage-operator.js')).href);
  assert(migrationFiles.length >= 20, 'Expected at least the twenty reviewed identity migrations');
  assert(migrationFiles.every(name => /^\d{3}_[a-z0-9_]+\.sql$/.test(name) && !name.startsWith('007_') && !name.startsWith('008_')));
  const store = await createOwnedPostgres({ source, apiRoot });
  const checks = {}, people = new Map();
  let child, apiOrigin, snapshot, closed = false;
  const summary = { contract: 'accesslobby.native-mfa-api.v1', actualCompiledApi: true, serverVersionNum: POSTGRES_VERSION_NUM,
    apiMainSha256: sha(files[0]), cutoffCliSha256: sha(files[1]), configuredSource: sourceSha, migrationCount: migrationFiles.length, checks };
  async function json(path, token, expected = 200, options = {}) {
    const response = await fetch(apiOrigin + path, { ...options, headers: {
      ...(token ? { authorization: 'Bearer ' + token } : {}), ...options.headers }, signal: AbortSignal.timeout(5000), redirect: 'error' });
    assert.equal(response.status, expected, 'Compiled API returned an unexpected authentication/authority result');
    assert.match(response.headers.get('cache-control') ?? '', /no-store/, 'Compiled API private response was cacheable');
    return response.json();
  }
  async function identity(actor, token, receipt = false) {
    const value = await json('/v1/me', token, 200, receipt ? { headers: { 'x-accesslobby-session-receipt': '1' } } : {});
    assert.equal(value.contract, 'accesslobby.identity.v0.1'); assert.equal(value.person.status, 'active');
    const linked = await store.pool.query('SELECT person_id FROM iam_subject_links WHERE issuer=$1 AND subject=$2', [issuer, actor.user]);
    assert.equal(linked.rows[0]?.person_id, value.person.id, 'Compiled API did not use the owned identity schema');
    if (people.has(actor.user)) assert.equal(people.get(actor.user), value.person.id, 'Native reauthentication changed the durable person');
    people.set(actor.user, value.person.id);
    if (receipt) {
      assert.equal(value.peerSession?.contract, 'accesslobby.peer-session.v0.1');
      assert.match(value.peerSession.receipt, /^[A-Za-z0-9_-]{43}$/);
      assert(value.peerSession.expiresAt > Math.floor(Date.now() / 1000) + 60, 'Native receipt control did not span the recovery test');
    }
    return value;
  }
  async function receipt(capability, active, expected = 200) {
    const response = await json('/v1/peer-sessions/status', undefined, expected, { method: 'POST', headers: {
      authorization: 'PeerSession ' + capability, 'x-accesslobby-client-id': 'accesslobby-web' } });
    if (expected === 200) { assert.equal(response.contract, 'accesslobby.peer-session.v0.1'); assert.equal(response.active, active); }
    else assert.equal(response.error, 'invalid_peer_session');
  }
  async function allow(token) {
    const value = await json('/v1/admin/access', token); assert.equal(value.capabilities?.read, true); return value;
  }
  async function deny(token, error) {
    const value = await json('/v1/admin/access', token, 403); assert.equal(value.error, error);
  }
  async function grant(actor, token) {
    const person = await identity(actor, token);
    await manageOperatorRole(store.pool, person.person.id, 'grant', 'support_reader', 'owned-native-mfa-api');
  }
  async function close() {
    if (closed) return;
    let failed = false;
    try { await stopOwnedApi(child); } catch { failed = true; }
    try { await store.close(); } catch { failed = true; }
    closed = true;
    assert.equal(failed, false, 'Owned compiled API/schema cleanup failed');
  }
  try {
    const client = await store.pool.connect();
    try {
      await client.query('BEGIN');
      for (const name of migrationFiles) await client.query(await readFile(join(apiRoot, 'apps/api/migrations', name), 'utf8'));
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    assert.equal((await store.pool.query('SELECT count(*)::int AS count FROM schema_migrations')).rows[0].count, migrationFiles.length);
    const port = await freePort(); apiOrigin = 'http://127.0.0.1:' + port;
    const env = { ...process.env, DATABASE_URL: store.databaseUrl, OIDC_ISSUER: issuer, OIDC_API_AUDIENCE: 'accesslobby-api',
      ALLOWED_CLIENT_IDS: 'accesslobby-web,mfa-peer-assurance', OPERATOR_MFA_REQUIRED: 'true', PORT: String(port), GIT_SHA: sourceSha };
    child = spawn(process.execPath, [main], { cwd: join(apiRoot, 'apps/api'), env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', () => {}); child.stderr.on('data', () => {}); child.on('error', () => {});
    let ready = false;
    for (let attempt = 0; attempt < 150; attempt++) {
      assert(child.exitCode === null && !child.signalCode, 'Compiled assurance API exited before readiness');
      try { const response = await fetch(apiOrigin + '/health/ready', { signal: AbortSignal.timeout(1000) });
        if (response.ok) { const value = await response.json(); assert.equal(value.version, sourceSha); ready = true; break; } } catch {}
      await new Promise(done => setTimeout(done, 100));
    }
    assert.equal(ready, true, 'Compiled assurance API readiness failed');
    return {
      async ordinary(actor, value) {
        await identity(actor, value.accessToken); await deny(value.accessToken, 'operator_access_denied');
        checks.ordinaryRealEngineTokenHasNoAdminAuthority = true;
      },
      async initial(actor, weak, strong) {
        assert.equal(strong.accessAcr, '2', 'Native factor-backed access assurance required');
        assert.equal(weak.accessAcr, '1', 'The role-only control must carry real native access ACR1');
        await identity(actor, strong.accessToken); await deny(strong.accessToken, 'operator_access_denied');
        await grant(actor, strong.accessToken);
        await deny(weak.accessToken, 'operator_step_up_required'); await allow(strong.accessToken);
        checks.realMfaAloneDoesNotGrantDatabaseAuthority = true;
        checks.currentRoleWithNativeAcrOneRequiresStepUp = true;
        checks.realOtpNativeAccessAcrTwoAndCurrentRoleAllowAdmin = true;
      },
      async peer(actor, value) {
        assert.equal(value.accessAcr, '2');
        await identity(actor, value.accessToken); await deny(value.accessToken, 'first_party_only');
        checks.peerWithItsOwnGenuineAssuranceCannotUseAdmin = true;
      },
      async beforeRecovery(actor, value, control, controlValue) {
        assert.equal(value.accessAcr, '2'); assert.equal(controlValue.accessAcr, '2');
        await grant(control, controlValue.accessToken);
        await allow(value.accessToken); await allow(controlValue.accessToken);
        const person = await identity(actor, value.accessToken, true), independent = await identity(control, controlValue.accessToken, true);
        await receipt(person.peerSession.receipt, true); await receipt(independent.peerSession.receipt, true);
        const row = (await store.pool.query('SELECT status,status_version FROM persons WHERE id=$1', [person.person.id])).rows[0];
        const roles = (await store.pool.query('SELECT role,grant_version,revoked_at FROM platform_operator_roles WHERE person_id=$1 ORDER BY role', [person.person.id])).rows;
        snapshot = { personId: person.person.id, statusVersion: row.status_version, roleDigest: sha(JSON.stringify(roles)),
          token: value.accessToken, oldReceipt: person.peerSession.receipt, control, controlToken: controlValue.accessToken, controlReceipt: independent.peerSession.receipt };
        checks.preRecoveryFreshNativeMfaAndIndependentControlsAreCurrent = true;
      },
      async invalidateAfterNativeRecovery() {
        assert(snapshot, 'Current pre-recovery controls required');
        // Prove the token/receipt is still valid now: expiry or the IAM restart
        // cannot be mistaken for this protected AccessLobby cutoff transition.
        await allow(snapshot.token); await receipt(snapshot.oldReceipt, true);
        await allow(snapshot.controlToken); await receipt(snapshot.controlReceipt, true);
        const before = (await store.pool.query('SELECT count(*)::int AS count FROM peer_session_receipts WHERE person_id=$1', [snapshot.personId])).rows[0].count;
        assert(before >= 1);
        const reference = 'native-mfa-api-cutoff-' + randomBytes(8).toString('hex');
        await privateCli(cutoff, { contract: 'accesslobby.person-authentication-invalidation.v0.1', personId: snapshot.personId,
          expectedStatusVersion: snapshot.statusVersion, reference }, privateDirectory, env);
        const current = (await store.pool.query('SELECT status,status_version,session_not_before FROM persons WHERE id=$1', [snapshot.personId])).rows[0];
        assert.equal(current.status, 'active'); assert.equal(BigInt(current.status_version), BigInt(snapshot.statusVersion) + 1n);
        assert.equal((await store.pool.query('SELECT count(*)::int AS count FROM peer_session_receipts WHERE person_id=$1', [snapshot.personId])).rows[0].count, 0);
        const roles = (await store.pool.query('SELECT role,grant_version,revoked_at FROM platform_operator_roles WHERE person_id=$1 ORDER BY role', [snapshot.personId])).rows;
        assert.equal(sha(JSON.stringify(roles)), snapshot.roleDigest, 'Recovery cutoff changed current platform grants');
        const old = await json('/v1/admin/access', snapshot.token, 401); assert.equal(old.error, 'session_ended');
        const oldMe = await json('/v1/me', snapshot.token, 401); assert.equal(oldMe.error, 'session_ended');
        await receipt(snapshot.oldReceipt, false, 401);
        await allow(snapshot.controlToken); await receipt(snapshot.controlReceipt, true);
        const audit = (await store.pool.query("SELECT count(*)::int AS count FROM operator_audit_events WHERE action='person.authentication_invalidated' AND target_id=$1 AND reference=$2 AND actor_person_id IS NULL", [snapshot.personId, reference])).rows[0].count;
        assert.equal(audit, 1);
        const cutoffSeconds = Number(current.session_not_before);
        assert(Number.isSafeInteger(cutoffSeconds) && cutoffSeconds <= Math.floor(Date.now() / 1000) + 2);
        await new Promise(done => setTimeout(done, Math.max(0, cutoffSeconds * 1000 - Date.now() + 100)));
        checks.protectedCutoffDeniesPreRecoverySignedAcrTwoBearerAndReceipt = true;
        checks.nativeRecoveryCutoffPreservesCurrentRolesAndIndependentControl = true;
      },
      async afterRecovery(actor, value) {
        assert.equal(value.accessAcr, '2');
        const person = await identity(actor, value.accessToken, true); assert.equal(person.person.id, snapshot.personId);
        await allow(value.accessToken); await receipt(person.peerSession.receipt, true);
        await allow(snapshot.controlToken); await receipt(snapshot.controlReceipt, true);
        checks.freshGenuineMfaReauthenticatesSameDurablePersonAfterCutoff = true;
      },
      summary: () => ({ ...summary, checks: { ...checks } }),
      qualifiedSummary() {
        const required = ['ordinaryRealEngineTokenHasNoAdminAuthority', 'realMfaAloneDoesNotGrantDatabaseAuthority',
          'currentRoleWithNativeAcrOneRequiresStepUp', 'realOtpNativeAccessAcrTwoAndCurrentRoleAllowAdmin',
          'peerWithItsOwnGenuineAssuranceCannotUseAdmin', 'preRecoveryFreshNativeMfaAndIndependentControlsAreCurrent',
          'protectedCutoffDeniesPreRecoverySignedAcrTwoBearerAndReceipt', 'nativeRecoveryCutoffPreservesCurrentRolesAndIndependentControl',
          'freshGenuineMfaReauthenticatesSameDurablePersonAfterCutoff'];
        assert(required.every(key => checks[key] === true), 'Native compiled-API qualification is incomplete');
        return { ...summary, checks: { ...checks }, passed: true };
      }, close,
    };
  } catch (error) { await close(); throw error; }
}
