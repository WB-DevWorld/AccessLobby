#!/usr/bin/env node
/** Real, disposable PostgreSQL 17 + native IAM + compiled API recovery. No live target. */
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as createSocket } from 'node:net';
import { mkdtemp, mkdir, readFile, writeFile, chmod, rm, lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { qualifyNativeLoginCounter, nativeMonitorStep, nativeMonitorDiagnostic } from './monitor-native-login.mjs';
import { POSTGRES_IMAGE, POSTGRES_VERSION_NUM } from './postgres-image.mjs';

const repository = resolve(new URL('../..', import.meta.url).pathname);
const execute = promisify(execFile);
const labelName = 'accesslobby.database-recovery-fixture';
const contract = 'accesslobby.native-database-recovery.v1';
const sha = value => createHash('sha256').update(value).digest('hex');
const idPattern = /^[a-f0-9]{64}$/;
export function commandFailure(error, kind) {
  assert(['postgres', 'docker', 'git', 'storage', 'other'].includes(kind));
  const result = { kind };
  if (Number.isInteger(error?.code) && error.code >= 0 && error.code <= 255) result.exitCode = error.code;
  else if (['ENOENT', 'EACCES', 'ETIMEDOUT', 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'].includes(error?.code)) result.code = error.code;
  if (['SIGTERM', 'SIGKILL'].includes(error?.signal)) result.signal = error.signal;
  if (kind === 'postgres') {
    // VERBOSITY=sqlstate makes this a fixed SQLSTATE rather than a message.
    // Never serialize stderr, SQL, argv, database names or private field values.
    const output = typeof error?.stderr === 'string' ? error.stderr.slice(0, 8192) : '';
    const state = /(?:^|\n)(?:psql: (?:error: )?)?(?:ERROR|FATAL|PANIC):\s+([0-9A-Z]{5})(?:\s|$)/.exec(output)?.[1];
    if (state) result.sqlState = state;
  }
  return result;
}
export function imageIdentity(value) {
  assert.match(value, /^sha256:[a-f0-9]{64}$/); return value;
}
export function recoveryEngines(candidateImage, baselineImage) {
  const candidate = { image: imageIdentity(candidateImage), version: '26.8.2' };
  if (baselineImage === undefined) return { before: candidate, after: candidate, upgrade: false };
  const before = { image: imageIdentity(baselineImage), version: '26.7.4' };
  assert.notEqual(before.image, candidate.image, 'Upgrade requires two distinct immutable images');
  return { before, after: candidate, upgrade: true };
}
export function ownedIdentity(value, tag, expectedTag) {
  assert.match(value, idPattern); assert.match(tag, /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
  assert.equal(tag, expectedTag, 'Owned resource label changed'); return value;
}
export function nativeClaims(id, access, { issuer, client, nonce, now = Math.floor(Date.now() / 1000) }) {
  assert.equal(id.iss, issuer); assert.equal(access.iss, issuer);
  assert(typeof id.sub === 'string' && id.sub.length > 0 && id.sub.length <= 256);
  assert.equal(access.sub, id.sub); assert.equal(id.nonce, nonce);
  assert.equal(typeof id.aud === 'string' ? id.aud : Array.isArray(id.aud) && id.aud.length === 1 ? id.aud[0] : null, client);
  assert(id.azp === undefined || id.azp === client); assert.equal(access.azp, client);
  for (const item of [id, access]) {
    assert(Number.isSafeInteger(item.iat) && item.iat > 0 && item.iat <= now);
    assert(Number.isSafeInteger(item.exp) && item.exp > now && item.exp > item.iat);
  }
  return id.sub;
}
export function finalOutcome(report, originalError, cleanupFailures) {
  assert(Array.isArray(cleanupFailures) && cleanupFailures.every(v => /^[a-z_]+$/.test(v)));
  report.cleanup = { passed: cleanupFailures.length === 0, failedSteps: [...cleanupFailures] };
  if (originalError) report.failure = originalError;
  report.passed = !originalError && cleanupFailures.length === 0;
  report.completedAt = new Date().toISOString(); return report;
}

export async function main() {
  const report = { contract, scope: 'isolated_native_iam_and_identity_database_restore', disposable: true,
    actualOffhostServiceTested: false, productionRecoveryTested: false, stagingQualified: false,
    productionQualified: false, actualLiveDatabaseUpgradeTested: false,
    startedAt: new Date().toISOString(), checks: {}, engineReadbacks: [], passed: false };
  const tag = randomUUID(), resources = [], contexts = [], pending = new Map(), results = new Map();
  const checks = report.checks, deadline = Date.now() + 600000;
  let phase = 'prerequisites', privateDirectory, browser, callbackServer, apiChild, callbackOrigin;
  let pg, pgPassFile, image, engines, source, issuer, base, apiOrigin, adminToken, originalError, cleaning = false, dockerReady = false;
  const secret = randomBytes(32).toString('hex'), bootstrap = randomBytes(32).toString('hex');
  const userPassword = randomBytes(48).toString('base64url');
  // The whole server/database is uniquely owned; this exact native realm name
  // also lets the production monitor's fixed SQL run without substituting SQL.
  const client = 'accesslobby-recovery-fixture', realm = 'accesslobby-first-party';
  const bootstrapName = 'al-recovery-admin-' + tag;
  const username = 'al-recovery-person-' + tag, dbUser = 'alrecovery';
  const sourceDbs = { identity: 'al_recovery_identity_before', iam: 'al_recovery_iam_before' };
  const restoreDbs = { identity: 'al_recovery_identity_after', iam: 'al_recovery_iam_after' };
  const rollbackDbs = { identity: 'al_recovery_identity_rollback', iam: 'al_recovery_iam_rollback' };
  const fixtureRole = 'recovery-fixture-member';
  let nativeUserId;
  const output = resolve(process.env.IAM_DATABASE_RECOVERY_OUTPUT ?? 'artifacts/iam-database-recovery');
  function remaining(maximum = 20000) {
    if (cleaning) return maximum;
    const value = Math.min(maximum, deadline - Date.now()); assert(value > 0, 'Owned rehearsal deadline elapsed'); return value;
  }
  async function command(program, args, maximum = 20000) {
    try { return (await execute(program, args, { cwd: repository, timeout: remaining(maximum), maxBuffer: 2 * 1024 * 1024,
      env: { PATH: process.env.PATH, HOME: homedir(), LANG: 'C.UTF-8',
        ...(process.env.CI === undefined ? {} : { CI: process.env.CI }),
        ...(process.env.GITHUB_ACTIONS === undefined ? {} : { GITHUB_ACTIONS: process.env.GITHUB_ACTIONS }) } })).stdout.trim(); }
    catch (error) {
      const failure = new Error('owned_command_failed');
      failure.diagnostic = commandFailure(error, program === 'docker' ? args.includes('psql') ? 'postgres' : 'docker' :
        program === 'git' ? 'git' : program === 'python3' ? 'storage' : 'other');
      throw failure;
    } // Never export raw argv/stdout/stderr.
  }
  const docker = (args, maximum) => command('docker', args, maximum);
  async function own(container) {
    assert.match(container, idPattern);
    const actual = await docker(['inspect', '--format', `{{index .Config.Labels "${labelName}"}}`, container]);
    return ownedIdentity(container, actual, tag);
  }
  async function freePort() {
    const socket = createSocket(); await new Promise(done => socket.listen(0, '127.0.0.1', done));
    const port = socket.address().port; await new Promise(done => socket.close(done)); return port;
  }
  async function request(url, init = {}) {
    return fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(remaining(8000)) });
  }
  async function sql(database, statement) {
    await own(pg);
    return docker(['exec', '--env', 'PGPASSFILE=' + pgPassFile, pg, 'psql', '--no-psqlrc', '--no-password', '--quiet',
      '--host=127.0.0.1', '--port=5432', '--username=' + dbUser, '--dbname=' + database,
      '--tuples-only', '--no-align', '--set=ON_ERROR_STOP=1', '--set=VERBOSITY=sqlstate', '--command=' + statement], 30000);
  }
  async function token() {
    if (adminToken) return adminToken;
    const response = await request(base + '/realms/master/protocol/openid-connect/token', { method: 'POST',
      body: new URLSearchParams({ client_id: 'admin-cli', grant_type: 'password', username: bootstrapName, password: bootstrap }) });
    assert.equal(response.status, 200); const value = await response.json(); assert.equal(typeof value.access_token, 'string');
    adminToken = value.access_token; return adminToken;
  }
  async function admin(path = '', init = {}) {
    const response = await request(base + '/admin/realms' + path, { ...init,
      headers: { authorization: 'Bearer ' + await token(), ...(init.body ? { 'content-type': 'application/json' } : {}) } });
    assert(response.ok, 'Owned realm operation refused'); return response;
  }
  async function engine(database, pgPort, suffix, selected = engines.after) {
    const env = join(privateDirectory, 'iam-' + suffix + '.env');
    await writeFile(env, ['KC_BOOTSTRAP_ADMIN_USERNAME=' + bootstrapName, 'KC_BOOTSTRAP_ADMIN_PASSWORD=' + bootstrap,
      'KC_DB=postgres', 'KC_DB_USERNAME=' + dbUser, 'KC_DB_PASSWORD=' + secret, 'KC_DB_URL_HOST=127.0.0.1',
      'KC_DB_URL_PORT=' + pgPort, 'KC_DB_URL_DATABASE=' + database].join('\n') + '\n', { flag: 'wx', mode: 0o600 });
    const container = await docker(['create', '--name', 'al-recovery-' + suffix + '-' + tag, '--label', labelName + '=' + tag,
      '--network', 'host', '--memory', '1536m', '--env-file', env, selected.image, 'start-dev', '--http-host=127.0.0.1',
      '--http-port=' + new URL(base).port]);
    assert.match(container, idPattern); resources.push(container); await own(container); await docker(['start', container]); adminToken = undefined;
    const readyDeadline = Date.now() + 120000;
    while (Date.now() < readyDeadline) {
      try { await token(); break; } catch { if (Date.now() + 500 >= readyDeadline) throw new Error('owned_iam_not_ready'); }
      await new Promise(done => setTimeout(done, 500));
    }
    assert(adminToken, 'Native engine readiness failed');
    const response = await request(base + '/admin/serverinfo', { headers: { authorization: 'Bearer ' + await token() } });
    assert.equal(response.status, 200); const observedVersion = (await response.json()).systemInfo?.version;
    assert.equal(observedVersion, selected.version);
    report.engineReadbacks.push({ stage: suffix, imageId: selected.image, expectedVersion: selected.version, observedVersion });
    return container;
  }
  async function stopEngine(container) {
    await own(container); await docker(['stop', '--time', '20', container], 30000);
    assert.equal(await docker(['inspect', '--format', '{{.State.Running}}', container]), 'false');
  }
  async function verifyDiscovery() {
    const discovery = await request(issuer + '/.well-known/openid-configuration'); assert.equal(discovery.status, 200);
    const document = await discovery.json(); assert.equal(document.issuer, issuer);
    assert.equal(document.jwks_uri, issuer + '/protocol/openid-connect/certs');
  }
  async function stopApi() {
    if (!apiChild || apiChild.exitCode !== null || apiChild.signalCode) return;
    const { stopOwnedApi } = await import('./iam-privileged-mfa-api.mjs'); await stopOwnedApi(apiChild); apiChild = undefined;
  }
  async function api(database, pgPort) {
    const main = join(repository, 'apps/api/dist/main.js'); await readFile(main);
    const port = await freePort(); apiOrigin = 'http://127.0.0.1:' + port;
    const databaseUrl = new URL('postgres://127.0.0.1:' + pgPort + '/' + database); databaseUrl.username = dbUser; databaseUrl.password = secret;
    apiChild = spawn(process.execPath, [main], { cwd: join(repository, 'apps/api'), stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, HOME: homedir(), LANG: 'C.UTF-8', DATABASE_URL: databaseUrl.href,
        OIDC_ISSUER: issuer, OIDC_API_AUDIENCE: 'accesslobby-api', ALLOWED_CLIENT_IDS: client, OPERATOR_MFA_REQUIRED: 'false',
        PORT: String(port), GIT_SHA: source } });
    apiChild.stdout.on('data', () => {}); apiChild.stderr.on('data', () => {}); apiChild.on('error', () => {});
    const readyDeadline = Date.now() + 30000;
    while (Date.now() < readyDeadline) {
      assert(apiChild.exitCode === null && !apiChild.signalCode, 'Owned compiled API exited');
      try { const response = await request(apiOrigin + '/health/ready'); if (response.ok) {
        assert.equal((await response.json()).version, source); return;
      } } catch {}
      await new Promise(done => setTimeout(done, 100));
    }
    throw new Error('owned_api_not_ready');
  }
  async function signingKeys() {
    const response = await request(issuer + '/protocol/openid-connect/certs'); assert.equal(response.status, 200);
    const { keys } = await response.json(); assert(Array.isArray(keys) && keys.some(key => key.alg === 'RS256'));
    return sha(JSON.stringify(keys.map(key => Object.fromEntries(Object.entries(key).sort(([a], [b]) => a.localeCompare(b))))
      .sort((a, b) => String(a.kid).localeCompare(String(b.kid)))));
  }
  async function providerState() {
    const configuration = await (await admin('/' + realm)).json();
    assert.equal(configuration.accessTokenLifespan, 300); assert.equal(configuration.verifyEmail, false);
    assert.equal(configuration.registrationAllowed, false); assert.equal(configuration.duplicateEmailsAllowed, false);
    const clients = await (await admin('/' + realm + '/clients?clientId=' + client)).json();
    assert.equal(clients.length, 1); const value = clients[0]; assert.equal(value.clientId, client);
    const fields = ['id', 'clientId', 'enabled', 'protocol', 'publicClient', 'standardFlowEnabled',
      'directAccessGrantsEnabled', 'implicitFlowEnabled', 'serviceAccountsEnabled', 'redirectUris', 'webOrigins',
      'defaultClientScopes', 'optionalClientScopes', 'attributes', 'protocolMappers'];
    const roles = await (await admin('/' + realm + '/users/' + nativeUserId + '/role-mappings/realm')).json();
    assert(roles.some(value => value.name === fixtureRole));
    function canonical(item) {
      if (Array.isArray(item)) return item.map(canonical).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
      if (item && typeof item === 'object') return Object.fromEntries(Object.keys(item).sort().map(key => [key, canonical(item[key])]));
      return item;
    }
    return sha(JSON.stringify(canonical({ client: Object.fromEntries(fields.map(key => [key, value[key]])), roles })));
  }
  async function identityState(database, person) {
    assert.match(person, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
    assert.equal(await sql(database, 'SELECT count(*) FROM persons'), '1');
    assert.equal(await sql(database, 'SELECT count(*) FROM iam_subject_links'), '1');
    assert.equal(await sql(database, "SELECT count(*) FROM platform_operator_roles WHERE person_id='" + person +
      "' AND role='identity_operator' AND grant_reference='RECOVERY-FIXTURE' AND revoked_at IS NULL AND grant_version=1"), '1');
  }
  async function signIn(jwtVerify, createRemoteJWKSet) {
    const context = await browser.newContext(); contexts.push(context); const tab = await context.newPage(); tab.setDefaultTimeout(20000);
    const verifier = randomBytes(32).toString('base64url'), state = randomBytes(32).toString('base64url'), nonce = randomBytes(32).toString('base64url');
    const record = { verifier, nonce, until: Date.now() + 120000, jwtVerify,
      keySet: createRemoteJWKSet(new URL(issuer + '/protocol/openid-connect/certs'), { timeoutDuration: 5000 }) };
    pending.set(state, record);
    const url = new URL(issuer + '/protocol/openid-connect/auth');
    for (const [key, value] of Object.entries({ client_id: client, response_type: 'code', redirect_uri: callbackOrigin + '/callback',
      scope: 'openid profile email', state, nonce, prompt: 'login', code_challenge_method: 'S256', code_challenge: shaBase64(verifier) })) url.searchParams.set(key, value);
    await tab.goto(url.href, { waitUntil: 'domcontentloaded' });
    await tab.locator('#username').fill(username); await tab.locator('#password').fill(userPassword);
    await Promise.all([tab.waitForNavigation({ waitUntil: 'domcontentloaded' }), tab.locator('#kc-login').click()]);
    await tab.getByRole('heading', { name: 'Authentication complete', exact: true }).waitFor();
    const value = results.get(state); assert(value?.accepted, 'Fresh native Code+PKCE login did not complete');
    results.delete(state); await context.close(); contexts.splice(contexts.indexOf(context), 1); return value;
  }
  async function failedNativePassword() {
    const context = await browser.newContext(); contexts.push(context);
    let original;
    try {
      const tab = await context.newPage(); tab.setDefaultTimeout(20000);
      const url = new URL(issuer + '/protocol/openid-connect/auth');
      for (const [key, value] of Object.entries({ client_id: client, response_type: 'code', redirect_uri: callbackOrigin + '/callback',
        scope: 'openid profile email', state: randomBytes(32).toString('base64url'), nonce: randomBytes(32).toString('base64url'),
        prompt: 'login', code_challenge_method: 'S256', code_challenge: shaBase64(randomBytes(32).toString('base64url')) })) url.searchParams.set(key, value);
      const form = tab.locator('#kc-form-login');
      await nativeMonitorStep('browser_login_form', async () => {
        await tab.goto(url.href, { waitUntil: 'domcontentloaded' });
        assert.equal(await form.count(), 1); assert(await form.isVisible());
        assert.equal((await form.getAttribute('method')).toLowerCase(), 'post');
        const action = new URL(await form.getAttribute('action'), tab.url());
        assert.equal(action.origin, base); assert.equal(action.pathname, '/realms/' + realm + '/login-actions/authenticate');
        assert(!action.username && !action.password && !action.hash);
      });
      const incorrect = randomBytes(48).toString('base64url'); assert.notEqual(incorrect, userPassword);
      const response = await nativeMonitorStep('browser_password_submit', async () => {
        await tab.locator('#username').fill(username); await tab.locator('#password').fill(incorrect);
        const [replied] = await Promise.all([tab.waitForNavigation({ waitUntil: 'domcontentloaded' }), tab.locator('#kc-login').click()]); return replied;
      });
      await nativeMonitorStep('browser_refusal_document', async () => {
        assert.equal(response.status(), 200); assert.equal(response.headers()['content-type']?.split(';')[0], 'text/html');
        for (const raw of [tab.url(), response.url()]) {
          const target = new URL(raw); assert.equal(target.origin, base);
          assert.equal(target.pathname, '/realms/' + realm + '/login-actions/authenticate');
        }
      });
      await nativeMonitorStep('browser_refusal_text', async () => {
        const error = tab.locator('#input-error-username'); assert.equal(await error.count(), 1); assert(await error.isVisible());
        assert.equal((await error.innerText()).trim(), 'The username, email or password is incorrect.');
      });
      await nativeMonitorStep('browser_refusal_controls', async () => {
        for (const selector of ['#username', '#password', '#kc-login']) {
          assert(await form.locator(selector).isVisible()); assert(await form.locator(selector).isEnabled());
        }
        assert.equal(await tab.getByRole('heading', { name: 'Authentication complete', exact: true }).count(), 0);
      });
      return true;
    } catch (error) { original = error; throw error; }
    finally {
      try {
        await nativeMonitorStep('browser_context_cleanup', () => context.close());
        contexts.splice(contexts.indexOf(context), 1);
      } catch (error) { if (!original) throw error; }
    }
  }
  async function nativeMonitoring(stage, database, pgPort) {
    const fixedSql = await nativeMonitorStep('sql_load', () => command('python3', ['-c', "import sys;sys.path.insert(0,'infra/operations');from monitor import LOGIN_SQL;print(LOGIN_SQL)"]));
    const require = createRequire(join(repository, 'apps/api/package.json')), { Client } = require('pg');
    const connect = async credentials => {
      const connection = new Client({ host: '127.0.0.1', port: pgPort, database, ...credentials,
        connectionTimeoutMillis: 5000, query_timeout: 8000 });
      try { await connection.connect(); return connection; }
      catch (error) { try { await connection.end(); } catch {} throw error; }
    };
    const observed = await qualifyNativeLoginCounter({ fixedSql, database,
      openOwner: () => connect({ user: dbUser, password: secret }), openMonitor: connect,
      setEventTypes: async enabledEventTypes => {
        const settings = { eventsEnabled: true, eventsExpiration: 600, enabledEventTypes, eventsListeners: [],
          adminEventsEnabled: false, adminEventsDetailsEnabled: false };
        await admin('/' + realm + '/events/config', { method: 'PUT', body: JSON.stringify(settings) });
        return (await admin('/' + realm + '/events/config')).json();
      }, failLogin: failedNativePassword });
    report.nativeMonitoring ??= [];
    report.nativeMonitoring.push({ stage, fixtureRealm: realm, fixedSqlSha256: sha(fixedSql),
      eventPolicy: { eventsEnabled: true, eventsExpiration: 600, enabledEventTypes: ['LOGIN_ERROR'],
        eventsListeners: [], adminEventsEnabled: false, adminEventsDetailsEnabled: false }, ...observed });
  }
  try {
    assert.equal(process.env.CI, 'true'); assert.equal(process.env.GITHUB_ACTIONS, 'true');
    await command('docker', ['version']); dockerReady = true;
    source = await command('git', ['rev-parse', 'HEAD']); assert.match(source, /^[a-f0-9]{40}$/); report.source = source;
    report.dirtyWorktree = Boolean(await command('git', ['status', '--porcelain', '--untracked-files=normal']));
    image = imageIdentity(await docker(['image', 'inspect', '--format', '{{.Id}}', 'accesslobby-iam:ci'])); report.iamImageId = image;
    engines = recoveryEngines(image, process.env.IAM_DATABASE_UPGRADE_BASELINE_IMAGE);
    report.engines = engines;
    report.upgradeRequested = engines.upgrade;
    if (engines.upgrade) {
      report.baselineImageId = engines.before.image;
      assert.equal(imageIdentity(await docker(['image', 'inspect', '--format', '{{.Id}}', engines.before.image])), engines.before.image);
      report.scope = 'isolated_native_iam_upgrade_and_preupgrade_two_store_rollback';
    }
    await docker(['pull', POSTGRES_IMAGE], 120000);
    const pgImage = imageIdentity(await docker(['image', 'inspect', '--format', '{{.Id}}', POSTGRES_IMAGE])); report.postgresImageId = pgImage;
    privateDirectory = await mkdtemp(join(homedir(), '.accesslobby-database-recovery-')); await chmod(privateDirectory, 0o700);
    const pgEnv = join(privateDirectory, 'postgres.env'); await writeFile(pgEnv,
      'POSTGRES_USER=' + dbUser + '\nPOSTGRES_PASSWORD=' + secret + '\nPOSTGRES_DB=postgres\n', { flag: 'wx', mode: 0o600 });
    const pgPort = await freePort(); base = 'http://127.0.0.1:' + await freePort(); issuer = base + '/realms/' + realm;
    phase = 'postgres_start';
    pg = await docker(['create', '--name', 'al-recovery-pg-' + tag, '--label', labelName + '=' + tag,
      '--env-file', pgEnv, '-p', '127.0.0.1:' + pgPort + ':5432', '--memory', '768m', pgImage]);
    assert.match(pg, idPattern); resources.push(pg); await own(pg);
    // The official image briefly runs a Unix-socket-only initialization server.
    // TCP readiness with an owned private passfile observes the final server;
    // no weak host trust rule or password in an argument is needed.
    const passfile = join(privateDirectory, 'pgpass'); pgPassFile = '/tmp/al-recovery-pgpass-' + tag;
    await writeFile(passfile, '127.0.0.1:5432:*:' + dbUser + ':' + secret + '\n', { flag: 'wx', mode: 0o600 });
    await docker(['cp', passfile, pg + ':' + pgPassFile]); await docker(['start', pg]);
    let ready = false; const pgDeadline = Date.now() + 60000;
    while (Date.now() < pgDeadline) {
      try { if (await sql('postgres', "SELECT current_setting('server_version_num')") === String(POSTGRES_VERSION_NUM)) { ready = true; break; } } catch {}
      await new Promise(done => setTimeout(done, 250));
    }
    assert(ready, 'Owned PostgreSQL readiness failed'); report.serverVersionNum = POSTGRES_VERSION_NUM;
    checks.finalPostgresTcpReadiness = true;
    phase = 'source_database_creation';
    for (const name of Object.values(sourceDbs)) await sql('postgres', 'CREATE DATABASE ' + name);
    checks.newSourceDatabasesCreated = true; phase = 'identity_manifest_import';
    const { migrationFiles } = await import(pathToFileURL(join(repository, 'apps/api/dist/migration-files.js')).href);
    assert(migrationFiles.length >= 20); assert(migrationFiles.every(name => /^\d{3}_[a-z0-9_]+\.sql$/.test(name) && !/^(007|008)_/.test(name)));
    report.identityMigrations = { expected: migrationFiles.length, applied: 0, manifestSha256: sha(JSON.stringify(migrationFiles)) };
    phase = 'identity_migration_apply';
    for (const file of migrationFiles) {
      report.identityMigrations.currentVersion = file.slice(0, 3);
      await sql(sourceDbs.identity, await readFile(join(repository, 'apps/api/migrations', file), 'utf8'));
      report.identityMigrations.applied++;
    }
    checks.actualIdentityMigrationsApplied = true;
    callbackServer = createServer(async (request, response) => {
      try {
        const url = new URL(request.url, callbackOrigin), state = url.searchParams.get('state'), flow = pending.get(state);
        assert.equal(url.pathname, '/callback'); assert(flow && flow.until > Date.now()); pending.delete(state);
        assert(!url.searchParams.has('error') && url.searchParams.getAll('code').length === 1);
        const exchange = await requestToken(issuer, client, callbackOrigin, url.searchParams.get('code'), flow.verifier, remaining(8000));
        const { payload: id } = await flow.jwtVerify(exchange.id_token, flow.keySet, { issuer, audience: client, algorithms: ['RS256'] });
        const { payload: access } = await flow.jwtVerify(exchange.access_token, flow.keySet, { issuer, audience: 'accesslobby-api', algorithms: ['RS256'] });
        const sub = nativeClaims(id, access, { issuer, client, nonce: flow.nonce });
        const resolved = await requestApiIdentity(apiOrigin, exchange.access_token, remaining(8000));
        results.set(state, { accepted: true, sub, personId: resolved.person.id });
        response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'private, no-store' }); response.end('<h1>Authentication complete</h1>');
      } catch { response.writeHead(403, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); response.end('Authentication refused'); }
    });
    await new Promise(done => callbackServer.listen(0, '127.0.0.1', done)); callbackOrigin = 'http://127.0.0.1:' + callbackServer.address().port;
    phase = 'initial_native_engine'; const initialEngine = await engine(sourceDbs.iam, pgPort, 'before', engines.before);
    await admin('', { method: 'POST', body: JSON.stringify({ realm, enabled: true, sslRequired: 'none', loginTheme: 'accesslobby',
      registrationAllowed: false, verifyEmail: false, resetPasswordAllowed: false, duplicateEmailsAllowed: false,
      accessTokenLifespan: 300, clients: [{ clientId: client, enabled: true, protocol: 'openid-connect', publicClient: true,
        standardFlowEnabled: true, directAccessGrantsEnabled: false, implicitFlowEnabled: false, serviceAccountsEnabled: false,
        redirectUris: [callbackOrigin + '/callback'], webOrigins: [callbackOrigin], defaultClientScopes: ['basic', 'profile', 'email'],
        attributes: { 'pkce.code.challenge.method': 'S256' }, protocolMappers: [{ name: 'api-audience', protocol: 'openid-connect',
          protocolMapper: 'oidc-audience-mapper', config: { 'included.custom.audience': 'accesslobby-api', 'id.token.claim': 'false', 'access.token.claim': 'true' } }] }] }) });
    await admin('/' + realm + '/users', { method: 'POST', body: JSON.stringify({ username, enabled: true, firstName: 'Recovery', lastName: 'Fixture',
      email: 'native-recovery@example.test', requiredActions: [], credentials: [{ type: 'password', value: userPassword, temporary: false }] }) });
    const users = await (await admin('/' + realm + '/users?exact=true&username=' + username)).json();
    assert.equal(users.length, 1); assert.equal(users[0].username, username); nativeUserId = users[0].id;
    await admin('/' + realm + '/roles', { method: 'POST', body: JSON.stringify({ name: fixtureRole }) });
    const role = await (await admin('/' + realm + '/roles/' + fixtureRole)).json();
    await admin('/' + realm + '/users/' + nativeUserId + '/role-mappings/realm', { method: 'POST', body: JSON.stringify([role]) });
    await verifyDiscovery();
    phase = 'initial_compiled_api'; await api(sourceDbs.identity, pgPort);
    report.apiMainSha256 = sha(await readFile(join(repository, 'apps/api/dist/main.js')));
    const { chromium } = await import('playwright');
    const require = createRequire(import.meta.url);
    const { jwtVerify, createRemoteJWKSet } = await import(pathToFileURL(require.resolve('jose', { paths: [join(repository, 'apps/web')] })).href);
    browser = await chromium.launch({ headless: true, executablePath: process.env.IAM_DATABASE_RECOVERY_CHROMIUM || undefined });
    phase = 'initial_real_authentication'; const before = await signIn(jwtVerify, createRemoteJWKSet);
    const beforeKeys = await signingKeys(); checks.initialFreshCodePkceAndApiIdentity = true;
    phase = 'initial_native_monitoring'; await nativeMonitoring('before', sourceDbs.iam, pgPort);
    checks.initialNativeMonitorReadonlyAndGenuineFailedLogin = true;
    assert.match(before.personId, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
    await sql(sourceDbs.identity, "INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES ('" + before.personId +
      "','identity_operator','RECOVERY-FIXTURE')");
    await identityState(sourceDbs.identity, before.personId); const beforeProvider = await providerState();
    phase = 'consistent_fixture_stop'; await stopApi(); await stopEngine(initialEngine); checks.sourceWritersStoppedBeforeBackup = true;
    const recoveryStarted = performance.now(); report.sourceQuiescedAt = new Date().toISOString();
    const plan = join(privateDirectory, 'backup-plan.json');
    await writeFile(plan, JSON.stringify({ contract: engines.upgrade ? 'accesslobby.native-database-upgrade-recovery-input.v1' :
      'accesslobby.native-database-recovery-input.v1', source, tag, container: pg, user: dbUser,
      sourceDatabases: sourceDbs, restoreDatabases: restoreDbs, ...(engines.upgrade ? { rollbackDatabases: rollbackDbs } : {}) }), { mode: 0o600, flag: 'wx' });
    phase = 'encrypted_backup_and_new_store_restore';
    const stored = JSON.parse(await command('python3', [join(repository, 'infra/scripts/iam-database-recovery-storage.py'), '--request', plan], 180000));
    assert.equal(stored.contract, 'accesslobby.native-database-recovery-storage.v1'); assert.equal(stored.passed, true);
    assert.equal(stored.actualCustomDumps, 2); assert.equal(stored.actualNewStoreRestores, 2);
    assert.equal(stored.actualRollbackStoreRestores, engines.upgrade ? 2 : 0);
    assert.equal(stored.rollbackFromSamePreUpgradeArchives, engines.upgrade);
    assert.equal(stored.fullInventoriesMatched, true); assert.equal(stored.iamSchemaNative, true); assert.equal(stored.cleanup.passed, true);
    report.storage = stored; checks.realEncryptedBackupsAndFullInventories = true;
    phase = 'restored_native_engine'; const candidateEngine = await engine(restoreDbs.iam, pgPort, 'after'); await verifyDiscovery();
    checks.sameIssuerAndSigningKeys = beforeKeys === await signingKeys(); assert(checks.sameIssuerAndSigningKeys);
    assert.equal(await providerState(), beforeProvider); checks.sameClientSettingsAndNativeRoles = true;
    phase = 'restored_compiled_api'; await api(restoreDbs.identity, pgPort);
    phase = 'restored_fresh_authentication'; const after = await signIn(jwtVerify, createRemoteJWKSet);
    assert.equal(after.sub, before.sub); assert.equal(after.personId, before.personId);
    report.restoredAuthenticationAt = new Date().toISOString();
    report.recoveryMeasurement = { scope: 'isolated_controlled_fixture_only', productionRtoQualified: false,
      quiesceToVerifiedFreshIdentityMs: Math.round(performance.now() - recoveryStarted) };
    checks.sameNativeSubjectAndDurablePerson = true; checks.restoredFreshCodePkceAndApiIdentity = true;
    await identityState(restoreDbs.identity, before.personId); checks.samePersonAndActiveOperatorGrant = true;
    checks.noAdditionalPersonOrLink = true; checks.credentialClientAndRealmKeysRecoveredByActualLogin = true;
    phase = 'restored_native_monitoring'; await nativeMonitoring('after', restoreDbs.iam, pgPort);
    checks.restoredNativeMonitorReadonlyAndGenuineFailedLogin = true;
    if (engines.upgrade) {
      phase = 'candidate_writers_stop'; await stopApi(); await stopEngine(candidateEngine);
      phase = 'preupgrade_rollback_engine'; await engine(rollbackDbs.iam, pgPort, 'rollback', engines.before);
      await verifyDiscovery(); assert.equal(await signingKeys(), beforeKeys); assert.equal(await providerState(), beforeProvider);
      phase = 'preupgrade_rollback_api'; await api(rollbackDbs.identity, pgPort);
      phase = 'preupgrade_rollback_fresh_authentication'; const rollback = await signIn(jwtVerify, createRemoteJWKSet);
      assert.equal(rollback.sub, before.sub); assert.equal(rollback.personId, before.personId);
      await identityState(rollbackDbs.identity, before.personId);
      checks.oldEngineRecoveredFromPreUpgradeTwoStoreBackups = true;
      checks.rollbackDidNotDowngradeMigratedDatabase = true;
      checks.rollbackFreshCodePkceSamePersonClientRolesAndSigningKeys = true;
    }
  } catch (error) {
    const monitoring = nativeMonitorDiagnostic(error);
    originalError = { phase, category: monitoring?.category ?? (['AssertionError', 'TimeoutError', 'AbortError'].includes(error?.name) ? error.name :
      ['ERR_MODULE_NOT_FOUND', 'ERR_UNSUPPORTED_DIR_IMPORT', 'ERR_REQUIRE_ESM', 'ENOENT', 'EACCES'].includes(error?.code) ? error.code : 'owned_rehearsal_failure'),
      ...(monitoring ? { monitoring } : {}),
      ...(error?.diagnostic ? { command: error.diagnostic } : {}) };
  } finally {
    cleaning = true; const failures = [];
    const clean = async (name, action) => { try { await action(); } catch { failures.push(name); } };
    await clean('compiled_api', stopApi);
    for (const context of contexts) await clean('browser_context', () => context.close());
    if (browser) await clean('browser', () => browser.close());
    if (callbackServer) await clean('callback_server', () => new Promise((done, reject) => callbackServer.close(error => error ? reject(error) : done())));
    if (dockerReady) await clean('owned_inventory', async () => {
      const found = await docker(['ps', '--all', '--no-trunc', '--filter', 'label=' + labelName + '=' + tag, '--format', '{{.ID}}']);
      for (const value of found ? found.split('\n') : []) {
        await own(value); if (!resources.includes(value)) resources.push(value);
      }
    });
    for (const container of resources.reverse()) await clean('owned_container', async () => {
      await own(container); await docker(['rm', '--force', '--volumes', container], 30000);
      const found = await docker(['ps', '--all', '--no-trunc', '--filter', 'id=' + container, '--format', '{{.ID}}']); assert.equal(found, '');
    });
    if (dockerReady) await clean('owned_inventory_final', async () => {
      assert.equal(await docker(['ps', '--all', '--no-trunc', '--filter', 'label=' + labelName + '=' + tag, '--format', '{{.ID}}']), '');
    });
    if (privateDirectory) await clean('private_inputs', async () => {
      assert((await lstat(privateDirectory)).isDirectory()); assert.equal((await lstat(privateDirectory)).mode & 0o777, 0o700);
      await rm(privateDirectory, { force: false, recursive: true });
      try { await lstat(privateDirectory); throw new Error('owned_directory_retained'); } catch (error) { assert.equal(error.code, 'ENOENT'); }
    });
    finalOutcome(report, originalError, failures); await mkdir(output, { recursive: true });
    await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    console.log(JSON.stringify({ contract, passed: report.passed, failure: report.failure, cleanup: report.cleanup }));
  }
  return report.passed ? 0 : 1;
}

function shaBase64(value) { return createHash('sha256').update(value).digest('base64url'); }
async function requestToken(issuer, client, callbackOrigin, code, verifier, timeout) {
  const response = await fetch(issuer + '/protocol/openid-connect/token', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: client, redirect_uri: callbackOrigin + '/callback', code, code_verifier: verifier }) });
  assert.equal(response.status, 200); const tokens = await response.json();
  assert.equal(typeof tokens.id_token, 'string'); assert.equal(typeof tokens.access_token, 'string'); return tokens;
}
async function requestApiIdentity(origin, token, timeout) {
  const response = await fetch(origin + '/v1/me', { redirect: 'error', signal: AbortSignal.timeout(timeout), headers: { authorization: 'Bearer ' + token } });
  assert.equal(response.status, 200); assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  const value = await response.json(); assert.equal(value.contract, 'accesslobby.identity.v0.1'); assert.equal(value.person?.status, 'active');
  assert.match(value.person.id, /^[a-f0-9-]{36}$/); return value;
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) process.exitCode = await main();
