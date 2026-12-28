/** One explicitly selected private activation job. No public credential or queue repair. */
import { createHash } from 'node:crypto';
import { constants, openSync, closeSync, fstatSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve, basename } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const workerSha256 = 'ecde548e8472f7195c977da282774e9f4c56250835a19c121cc856a7a615565a';
const provisionerSha256 = 'ecef6d84ef3f97cd07c95cda0e6b22e96661d034d18447b1f04c0589a7cd41db';
// The pin above also refuses an app of a suspended organization (ORG-003). Three
// earlier builds stay accepted. The first is for installed releases from before
// that, which cannot suspend an organization either. The other two are from before
// limited tokens (SCO-001): main from 2e9f5c5 until that change, and the reviewed
// fixture images of 28-30 November. The next iam-config run limits any app they register.
const acceptedProvisionerSha256 = Object.freeze([provisionerSha256,
  '66b9923dd1407d98dc78d2ad5f9f835ef3795748c7d8884e54bf2697fe0031b4',
  '1c45e80b4a9914f904844be58eaee605d773e1b648e2e524baa42780cf149320',
  '129cca64294120a8a9bde2edc4f5dfbea4f282e18228da265d775fe11c98cffc']);
// Covers scoped-client setup, the worker's five-minute lease, and independent
// readback/cleanup. This is a refusal budget, never an IAM lifespan setting.
export const borrowedExecutionBudgetSeconds = 480;
export const profiles = Object.freeze({
  legacy: Object.freeze({ versions: Object.freeze(['26.7.4']), helperSha256: '09763070a9b773668fd03ed97afe6aca1effafd95b1b16dca688336f5c2b4c13',
    helperSource: '8f63578deb485a9457522f2b8ff0d4b89bb2c588', workerSha256, provisionerSha256, acceptedProvisionerSha256 }),
  // 26.8.4 is the security patch of 26.8.2 (same admin API); both are accepted
  // while staging and production move to it.
  selected: Object.freeze({ versions: Object.freeze(['26.8.2', '26.8.4']), helperSha256: '27e4b38b20294b186e9eec99db04d93498923a0c76055adf30a395df8a88170a',
    helperSource: '00f143a5683b5d70073ef3c2b0badd87951b82b1', workerSha256, provisionerSha256, acceptedProvisionerSha256 }),
});
export class RunnerError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const refuse = code => { throw new RunnerError(code); };
const own = (value, names) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const token = value => typeof value === 'string' && value.length <= 16384 &&
  /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
const absolute = value => typeof value === 'string' && isAbsolute(value) && !/[\0\r\n]/.test(value) && resolve(value) === value;
const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.mode === b.mode && a.uid === b.uid;
// fstat must be reached even for an owned FIFO with no writer. Nonblocking
// opens also avoid acquiring a controlling terminal before type rejection.
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW |
  (constants.O_NONBLOCK ?? 0) | (constants.O_NOCTTY ?? 0);

/** Private files require the effective operator owner and no group/other access.
 * Root-owned sticky /tmp is allowed; a writable non-sticky ancestor is not. */
export function readProtectedFile(path, limit = 65536) {
  if (!absolute(path)) refuse('private_file_refused');
  let parent = dirname(path);
  while (true) {
    const st = lstatSync(parent);
    if (!st.isDirectory() || st.isSymbolicLink() || ((st.mode & 0o022) && !((st.mode & 0o1000) && st.uid === 0))) refuse('private_directory_refused');
    if (parent === dirname(parent)) break;
    parent = dirname(parent);
  }
  const fd = openSync(path, readFlags);
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1 || before.uid !== process.geteuid() || (before.mode & 0o077) || before.size < 1 || before.size > limit) refuse('private_file_refused');
    const bytes = readFileSync(fd);
    if (bytes.length > limit || !same(before, fstatSync(fd)) || !same(before, lstatSync(path))) refuse('private_file_changed');
    return bytes;
  } finally { closeSync(fd); }
}

export function readPinnedFile(path, expected, limit = 65536) {
  const accepted = Array.isArray(expected) ? expected : [expected];
  if (!absolute(path) || accepted.length < 1 || !accepted.every(item => /^[a-f0-9]{64}$/.test(item))) refuse('runtime_file_refused');
  const fd = openSync(path, readFlags);
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || (before.mode & 0o022) || before.size < 1 || before.size > limit) refuse('runtime_file_refused');
    const bytes = readFileSync(fd);
    if (bytes.length > limit || !same(before, fstatSync(fd)) || !same(before, lstatSync(path))) refuse('runtime_file_changed');
    if (!accepted.includes(createHash('sha256').update(bytes).digest('hex'))) refuse('runtime_hash_mismatch');
    return bytes;
  } finally { closeSync(fd); }
}

export function validateConfig(value, environment = process.env) {
  if (!own(value, ['contract', 'profile', 'issuer', 'internalBase', 'apiRoot', 'helperFile',
    'databaseUrlFile', 'adminSessionFile', 'adminSessionCustody', 'environment']) ||
      value.contract !== 'accesslobby.reviewed-activation-runner.v1' || !Object.hasOwn(profiles, value.profile) ||
      !['borrowed', 'owned'].includes(value.adminSessionCustody) || !['existing', 'isolated-native-fixture'].includes(value.environment)) refuse('configuration_refused');
  for (const name of ['apiRoot', 'helperFile', 'databaseUrlFile', 'adminSessionFile']) if (!absolute(value[name])) refuse('configuration_refused');
  const issuer = new URL(value.issuer), base = new URL(value.internalBase);
  const native = value.environment === 'isolated-native-fixture' && environment.CI === 'true' && environment.GITHUB_ACTIONS === 'true';
  if (issuer.pathname !== '/realms/accesslobby-first-party' || issuer.username || issuer.password || issuer.search || issuer.hash ||
      (issuer.protocol !== 'https:' && !(native && issuer.protocol === 'http:' && issuer.hostname === 'localhost')) ||
      base.protocol !== 'http:' || !['iam', 'localhost', '127.0.0.1'].includes(base.hostname) || base.port !== '8080' ||
      base.pathname !== '/' || base.username || base.password || base.search || base.hash ||
      basename(value.helperFile) !== 'private-client-token.mjs' || resolve(dirname(value.helperFile), '../../apps/api') !== value.apiRoot) refuse('configuration_refused');
  return { ...value, internalBase: base.origin, issuer: issuer.href };
}

export function parseArguments(args) {
  let config, jobId, observedAttempt, execute = false, serializedExecutionAcknowledged = false;
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === '--execute' && !execute) execute = true;
    else if (key === '--acknowledge-serialized-execution' && !serializedExecutionAcknowledged) serializedExecutionAcknowledged = true;
    else if (key === '--config' && config === undefined) config = args[++i];
    else if (key === '--job' && jobId === undefined) jobId = args[++i];
    else if (key === '--observed-attempt' && observedAttempt === undefined && /^[0-4]$/.test(args[i + 1] ?? '')) observedAttempt = Number(args[++i]);
    else refuse('arguments_refused');
  }
  if (!absolute(config) || !uuid(jobId) || (execute && observedAttempt === undefined) || (!execute && serializedExecutionAcknowledged)) refuse('arguments_refused');
  if (execute && !serializedExecutionAcknowledged) refuse('serialized_execution_acknowledgement_required');
  return { config, jobId, observedAttempt, execute, serializedExecutionAcknowledged };
}

export function readSession(path, custody) {
  const session = JSON.parse(readProtectedFile(path, 40000).toString('utf8'));
  const names = custody === 'owned' ? ['contract', 'access_token', 'refresh_token'] : ['contract', 'access_token'];
  if (!own(session, names) || session.contract !== 'accesslobby.private-iam-admin-session.v1' ||
      !token(session.access_token) || (custody === 'owned' && !token(session.refresh_token))) refuse('admin_session_refused');
  return session;
}

/** These unsigned refresh claims may only reject; authority comes from the
 * native refresh endpoint and its cryptographically verified bound access JWT. */
export function prefilterRefresh(raw, identity, issuer, now = Math.floor(Date.now() / 1000)) {
  if (!token(raw)) refuse('admin_refresh_binding_refused');
  const claims = JSON.parse(Buffer.from(raw.split('.')[1], 'base64url').toString('utf8'));
  if (claims.iss !== issuer || claims.sub !== identity.sub || claims.sid !== identity.sid || claims.azp !== 'admin-cli' ||
      claims.typ !== 'Refresh' || !Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.exp) ||
      claims.iat > now || claims.exp <= now) refuse('admin_refresh_binding_refused');
}

async function jsonResponse(response, limit = 1048576) {
  if (!response.ok) refuse('private_iam_request_failed');
  let total = 0; const chunks = [];
  for await (const chunk of response.body ?? []) {
    total += chunk.byteLength; if (total > limit) refuse('private_iam_response_refused'); chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function createAdminSession(config, input, jose, fetcher = fetch) {
  const masterIssuer = new URL('/realms/master', config.issuer).href;
  const certs = await fetcher(config.internalBase + '/realms/master/protocol/openid-connect/certs', { redirect: 'error', signal: AbortSignal.timeout(8000) });
  const keys = jose.createLocalJWKSet(await jsonResponse(certs));
  const verify = async raw => {
    const claims = (await jose.jwtVerify(raw, keys, { issuer: masterIssuer, algorithms: ['RS256'], requiredClaims: ['iss', 'sub', 'iat', 'exp', 'sid'] })).payload;
    if (claims.azp !== 'admin-cli' || typeof claims.sub !== 'string' || !claims.sub || typeof claims.sid !== 'string' || !claims.sid ||
        !Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.exp) || claims.iat > Math.floor(Date.now() / 1000)) refuse('admin_access_binding_refused');
    return claims;
  };
  let access = input.access_token, refresh = input.refresh_token, identity = await verify(access), refreshCount = 0, ownedEstablished = false;
  const initial = { sub: identity.sub, sid: identity.sid };
  if (config.adminSessionCustody === 'owned') prefilterRefresh(refresh, initial, masterIssuer);
  let ownedName, ownedId, fallbackCleanupAttempted = false;
  let lastHttpStatus = certs.status;
  const request = async (url, init = {}) => {
    const response = await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(8000) });
    lastHttpStatus = response.status; return response;
  };
  async function refreshOwned() {
    if (config.adminSessionCustody !== 'owned' || refreshCount >= 6) refuse('admin_refresh_refused');
    prefilterRefresh(refresh, initial, masterIssuer);
    const result = await jsonResponse(await request(config.internalBase + '/realms/master/protocol/openid-connect/token', {
      method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', client_id: 'admin-cli', refresh_token: refresh }) }));
    if (!token(result.access_token) || !token(result.refresh_token)) refuse('admin_refresh_refused');
    const next = await verify(result.access_token);
    if (next.sub !== initial.sub || next.sid !== initial.sid) refuse('admin_refresh_binding_refused');
    prefilterRefresh(result.refresh_token, initial, masterIssuer);
    access = result.access_token; refresh = result.refresh_token; identity = next; refreshCount++; ownedEstablished = true;
  }
  async function admin(path, init = {}, execute = false) {
    if (execute && config.adminSessionCustody === 'owned' && identity.exp - Math.floor(Date.now() / 1000) < 20) await refreshOwned();
    return request(config.internalBase + path, { ...init, headers: { ...init.headers, authorization: 'Bearer ' + access } });
  }
  return {
    async observeVersion() {
      const value = await jsonResponse(await admin('/admin/serverinfo'));
      if (!profiles[config.profile].versions.includes(value?.systemInfo?.version)) refuse('engine_profile_mismatch');
      return value.systemInfo.version;
    },
    async startExecute() {
      if (config.adminSessionCustody === 'owned') await refreshOwned();
      else if (identity.exp - Math.floor(Date.now() / 1000) < borrowedExecutionBudgetSeconds) refuse('borrowed_admin_lifetime_insufficient');
    },
    get borrowedExecutionWindowSufficient() { return config.adminSessionCustody === 'borrowed' ? identity.exp - Math.floor(Date.now() / 1000) >= borrowedExecutionBudgetSeconds : null; },
    get accessToken() { return access; },
    get diagnostics() { return { httpStatus: lastHttpStatus, ownedRefreshCount: refreshCount }; },
    async fetchHelper(url, init = {}) {
      const target = new URL(url); const method = init.method ?? 'GET';
      if (target.origin !== config.internalBase) refuse('helper_endpoint_refused');
      if (target.pathname.startsWith('/admin/realms/accesslobby-first-party/')) {
        if (target.pathname === '/admin/realms/accesslobby-first-party/clients' && method === 'POST') {
          const name = JSON.parse(init.body).clientId;
          if (ownedName || !/^accesslobby-private-provision-[a-f0-9-]{36}$/i.test(name)) refuse('temporary_client_ownership_refused');
          ownedName = name;
        }
        const response = await admin(target.pathname + target.search, init, true);
        if (method === 'POST' && target.pathname.endsWith('/clients') && response.ok) {
          const location = new URL(response.headers.get('location'));
          const match = location.pathname.match(/^\/admin\/realms\/accesslobby-first-party\/clients\/([a-f0-9-]{36})$/i);
          if (!match || !uuid(match[1])) refuse('temporary_client_ownership_refused'); ownedId = match[1];
        }
        return response;
      }
      if (!['/realms/accesslobby-first-party/protocol/openid-connect/token', '/realms/accesslobby-first-party/protocol/openid-connect/certs'].includes(target.pathname)) refuse('helper_endpoint_refused');
      return request(url, init);
    },
    async verifyApplication(row, representation, matchesClient) {
      const endpoint = '/admin/realms/accesslobby-first-party/clients';
      const list = await jsonResponse(await admin(endpoint + '?clientId=' + encodeURIComponent(row.client_id), {}, true));
      if (!Array.isArray(list)) refuse('native_client_readback_refused');
      const matches = list.filter(x => x.clientId === row.client_id);
      if (matches.length !== 1 || !uuid(matches[0].id)) refuse('native_client_readback_refused');
      const path = endpoint + '/' + encodeURIComponent(matches[0].id);
      const detail = await jsonResponse(await admin(path, {}, true));
      const mappers = await jsonResponse(await admin(path + '/protocol-mappers/models', {}, true));
      if (!matchesClient(detail, representation(row), mappers)) refuse('native_client_readback_refused');
      return true;
    },
    async observeScopedToken(raw) {
      const response = await request(config.internalBase + '/realms/accesslobby-first-party/protocol/openid-connect/certs');
      const scopedKeys = jose.createLocalJWKSet(await jsonResponse(response));
      const payload = (await jose.jwtVerify(raw, scopedKeys, { issuer: config.issuer, algorithms: ['RS256'],
        requiredClaims: ['iss', 'sub', 'iat', 'exp'] })).payload;
      if (!Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp) || payload.exp - payload.iat !== 90) refuse('scoped_lifetime_refused');
      // The pinned helper has already checked subject, roles and profile-specific
      // audience before calling us. Expose only the independently signed lifetime.
      return { signedLifetimeSeconds: payload.exp - payload.iat };
    },
    async cleanupTemporary() {
      if (!ownedName) return { absent: true, attempted: false, fallbackCleanupAttempted: false };
      const endpoint = '/admin/realms/accesslobby-first-party/clients';
      const find = async () => {
        const list = await jsonResponse(await admin(endpoint + '?clientId=' + encodeURIComponent(ownedName), {}, true));
        if (!Array.isArray(list)) refuse('temporary_client_cleanup_failed');
        const match = list.filter(x => x.clientId === ownedName);
        if (match.length > 1 || (match.length && (!uuid(match[0].id) || (ownedId && match[0].id !== ownedId)))) refuse('temporary_client_cleanup_failed');
        return match;
      };
      const remaining = await find();
      if (remaining.length) {
        fallbackCleanupAttempted = true;
        const response = await admin(endpoint + '/' + encodeURIComponent(remaining[0].id), { method: 'DELETE' }, true);
        if (!response.ok && response.status !== 404) refuse('temporary_client_cleanup_failed');
      }
      if ((await find()).length) refuse('temporary_client_cleanup_failed');
      return { absent: true, attempted: true, fallbackCleanupAttempted };
    },
    async cleanupOwnedSession() {
      if (config.adminSessionCustody === 'borrowed') return { custody: 'borrowed', attempted: false, ended: null, refreshSignatureVerified: false };
      if (!ownedEstablished) return { custody: 'owned', attempted: false, ended: false, refreshSignatureVerified: false };
      const logout = async value => request(config.internalBase + '/realms/master/protocol/openid-connect/logout', {
        method: 'POST', body: new URLSearchParams({ client_id: 'admin-cli', refresh_token: value }) });
      const response = await logout(refresh);
      if (response.status !== 204) refuse('owned_admin_session_cleanup_failed');
      const denial = await request(config.internalBase + '/realms/master/protocol/openid-connect/token', {
        method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', client_id: 'admin-cli', refresh_token: refresh }) });
      if (denial.status !== 400 && denial.status !== 401) {
        // If a server unexpectedly refreshed, clean only the same signed owned
        // session, but retain failure: this is not a passing logout proof.
        if (denial.ok) {
          const value = await jsonResponse(denial);
          const next = await verify(value.access_token);
          if (next.sub === initial.sub && next.sid === initial.sid && token(value.refresh_token)) await logout(value.refresh_token);
        }
        refuse('owned_admin_session_cleanup_failed');
      }
      return { custody: 'owned', attempted: true, ended: true, refreshSignatureVerified: false };
    },
  };
}

const snapshotSql = `SELECT j.status AS job_status,j.attempt,j.max_attempts,j.retryable,j.last_error,
 a.status AS application_status,a.trust_class,(a.activation_job_id=j.id) AS linked,
 a.client_id,a.name,a.platform,a.redirect_uri,a.logout_uri,a.backchannel_logout_uri
 FROM application_activation_jobs j JOIN applications a ON a.id=j.application_id WHERE j.id=$1`;
export async function readJobSnapshot(pool, jobId) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN READ ONLY');
    const value = await db.query(snapshotSql, [jobId]);
    await db.query('COMMIT');
    if (value.rows.length !== 1) refuse('job_not_found');
    const row = value.rows[0];
    if (!['queued', 'running', 'succeeded', 'failed'].includes(row.job_status) ||
        !['requested', 'active', 'suspended', 'cancelled'].includes(row.application_status) ||
        !['unreviewed', 'first_party', 'external'].includes(row.trust_class) ||
        !Number.isSafeInteger(row.attempt) || row.attempt < 0 || row.attempt > 5 ||
        !Number.isSafeInteger(row.max_attempts) || row.max_attempts < 1 || row.max_attempts > 5) refuse('job_snapshot_refused');
    return row;
  } catch (error) { try { await db.query('ROLLBACK'); } catch {} throw error; }
  finally { db.release(); }
}
export const committed = row => row?.job_status === 'succeeded' && row.linked === true && row.trust_class === 'first_party';
export function validateQueued(row, observedAttempt) {
  if (row.job_status !== 'queued') refuse('job_not_queued');
  if (!Number.isSafeInteger(row.attempt) || row.attempt !== observedAttempt || row.attempt >= row.max_attempts) refuse('job_attempt_changed');
  if (row.application_status !== 'requested' || row.trust_class !== 'unreviewed') refuse('application_not_requested');
}

/** Unit-testable orchestration; production main supplies only pinned native
 * modules and real I/O. No CLI/config hook accepts a validator or DNS resolver. */
export async function executePrepared({ config, jobId, observedAttempt, serializedExecutionAcknowledged, snapshot, admin, withToken, runWorker, readSnapshot, verifyApplication, report }) {
  report.atomicAttemptFence = false; report.concurrentWorkersExcludedByTool = false;
  report.attemptCheck = 'read_only_snapshot';
  report.serializedExecutionAcknowledged = serializedExecutionAcknowledged === true;
  // This acknowledgement records the operator's exclusive-window precondition.
  // The pinned worker does not atomically compare the observed attempt; this
  // wrapper cannot exclude another worker, lease recovery or governed retry.
  if (serializedExecutionAcknowledged !== true) refuse('serialized_execution_acknowledgement_required');
  let originalError;
  try {
    if (!committed(snapshot)) validateQueued(snapshot, observedAttempt);
    report.phase = 'owned_admin_session'; await admin.startExecute();
    if (committed(snapshot)) report.workerState = 'not_run_already_committed';
    else {
      report.phase = 'private_activation_worker';
      const result = await withToken({ base: config.internalBase, issuer: config.issuer,
        adminToken: admin.accessToken, fetcher: admin.fetchHelper }, async tokenValue => {
        report.scopedCredential = await admin.observeScopedToken(tokenValue);
        const outcome = await runWorker({ issuer: config.issuer, base: config.internalBase, token: tokenValue }, jobId);
        if (outcome && ['succeeded', 'failed', 'idle'].includes(outcome.state)) report.workerState = outcome.state;
        return outcome;
      });
      if (!result || !['succeeded', 'failed', 'idle'].includes(result.state)) refuse('worker_result_refused');
      report.workerState = result.state;
      if (result.state !== 'succeeded') refuse('worker_did_not_succeed');
    }
  } catch (error) { originalError = error; }
  finally {
    // Early observations cannot establish the outcome of the awaited worker.
    // Keep these unknown if the final database read fails; once it succeeds,
    // retain its commit facts even if independent native verification fails.
    report.jobState = null; report.activationCommitted = null; report.applicationActive = null;
    report.nativeClientReadbackVerified = false;
    try {
      const current = await readSnapshot();
      report.jobState = current.job_status; report.activationCommitted = committed(current);
      report.applicationActive = current.application_status === 'active';
      if (report.activationCommitted && report.applicationActive) {
        report.nativeClientReadbackVerified = await verifyApplication(current);
      }
    } catch { report.readbackUnavailable = true; originalError ??= new RunnerError('activation_readback_failed'); }
    try { report.temporaryClientCleanup = await admin.cleanupTemporary(); }
    catch { report.temporaryClientCleanup = { absent: false, attempted: true }; originalError ??= new RunnerError('temporary_client_cleanup_failed'); }
    try { report.adminSessionCleanup = await admin.cleanupOwnedSession(); }
    catch { report.adminSessionCleanup = { custody: config.adminSessionCustody, attempted: true, ended: false }; originalError ??= new RunnerError('owned_admin_session_cleanup_failed'); }
  }
  if (originalError) throw originalError;
  if (!report.activationCommitted || !report.applicationActive || !report.nativeClientReadbackVerified) refuse('activation_readback_failed');
}

export async function run(args) {
  const report = { contract: 'accesslobby.reviewed-activation-result.v1', passed: false, mode: 'preflight', phase: 'arguments',
    startedAt: new Date().toISOString(), activationCommitted: null, nativeClientReadbackVerified: false,
    containerImageIdentityVerified: false, temporaryClientCleanup: { attempted: false, absent: null },
    adminSessionCleanup: { attempted: false, ended: null }, poolClosed: true, executionRequested: false,
    attemptCheck: 'read_only_snapshot', attemptSnapshotMatched: null, atomicAttemptFence: false,
    concurrentWorkersExcludedByTool: false, serializedExecutionAcknowledged: false,
    productionAccepted: false };
  let pool, admin;
  try {
    const options = parseArguments(args); report.mode = options.execute ? 'execute' : 'preflight'; report.executionRequested = options.execute;
    report.serializedExecutionAcknowledged = options.serializedExecutionAcknowledged;
    report.phase = 'protected_configuration';
    const config = validateConfig(JSON.parse(readProtectedFile(options.config, 16384).toString('utf8')));
    const session = readSession(config.adminSessionFile, config.adminSessionCustody);
    report.profile = config.profile; report.adminSessionCustody = config.adminSessionCustody;
    report.phase = 'runtime_byte_pins';
    const profile = profiles[config.profile];
    const workerFile = resolve(config.apiRoot, 'dist/activation-worker.js');
    const provisionFile = resolve(config.apiRoot, 'dist/provision-app.js');
    readPinnedFile(workerFile, profile.workerSha256); readPinnedFile(provisionFile, profile.acceptedProvisionerSha256); readPinnedFile(config.helperFile, profile.helperSha256);
    const packageValue = JSON.parse(readFileSync(resolve(config.apiRoot, 'package.json'), 'utf8'));
    if (packageValue.name !== '@accesslobby/api' || packageValue.type !== 'module') refuse('api_package_refused');
    const require = createRequire(resolve(config.apiRoot, 'package.json'));
    const jose = require('jose'), { Pool } = require('pg');
    report.runtimeBytePinsVerified = true;
    const dbUrl = readProtectedFile(config.databaseUrlFile, 8192).toString('utf8').replace(/\n$/, '');
    const parsedDb = new URL(dbUrl);
    if (!['postgres:', 'postgresql:'].includes(parsedDb.protocol) || !parsedDb.hostname || !parsedDb.pathname || parsedDb.pathname === '/' || parsedDb.hash || /[\r\n]/.test(dbUrl)) refuse('database_configuration_refused');
    pool = new Pool({ connectionString: dbUrl, max: 3, connectionTimeoutMillis: 5000,
      statement_timeout: 15000, query_timeout: 20000, idle_in_transaction_session_timeout: 30000 });
    pool.on('error', () => {}); report.poolClosed = false;
    report.phase = 'native_engine_readback';
    admin = await createAdminSession(config, session, jose);
    report.observedEngineVersion = await admin.observeVersion();
    report.borrowedExecutionWindowSufficient = admin.borrowedExecutionWindowSufficient;
    report.phase = 'existing_job_readback';
    const before = await readJobSnapshot(pool, options.jobId);
    report.jobState = before.job_status; report.jobAttempt = before.attempt; report.activationCommitted = committed(before);
    report.attemptSnapshotMatched = options.observedAttempt === undefined ? null : before.attempt === options.observedAttempt;
    report.applicationActive = before.application_status === 'active';
    report.queuedJobObserved = before.job_status === 'queued';
    if (!options.execute) {
      if (options.observedAttempt !== undefined && !committed(before)) validateQueued(before, options.observedAttempt);
      report.passed = true; report.phase = 'preflight_complete';
      report.currentAuthorityAndDnsRechecked = false;
    } else {
      // Fence again immediately before import. Mount the operator files and
      // API artifact read-only; this is not an image-identity attestation.
      readPinnedFile(workerFile, profile.workerSha256); readPinnedFile(provisionFile, profile.acceptedProvisionerSha256); readPinnedFile(config.helperFile, profile.helperSha256);
      const { runActivationJob } = await import(pathToFileURL(workerFile).href);
      const { representation, matchesClient } = await import(pathToFileURL(provisionFile).href);
      const { withScopedClientToken } = await import(pathToFileURL(config.helperFile).href);
      if (typeof runActivationJob !== 'function' || typeof withScopedClientToken !== 'function') refuse('runtime_exports_refused');
      await executePrepared({ config, jobId: options.jobId, observedAttempt: options.observedAttempt,
        serializedExecutionAcknowledged: options.serializedExecutionAcknowledged, snapshot: before,
        admin, withToken: withScopedClientToken, runWorker: (o, id) => runActivationJob(pool, o, id),
        readSnapshot: () => readJobSnapshot(pool, options.jobId),
        verifyApplication: row => admin.verifyApplication(row, representation, matchesClient), report });
      report.passed = true; report.phase = 'execution_complete';
      report.currentAuthorityAndDnsRechecked = report.workerState === 'succeeded';
    }
  } catch (error) {
    report.error = error instanceof RunnerError ? error.code : 'private_runner_unavailable';
    report.passed = false;
  } finally {
    if (admin) report.nativeDiagnostics = admin.diagnostics;
    if (pool) try { await pool.end(); report.poolClosed = true; } catch { report.poolClosed = false; report.passed = false; report.cleanupError = 'database_pool_cleanup_failed'; }
    report.finishedAt = new Date().toISOString();
  }
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2)).then(result => { console.info(JSON.stringify(result)); if (!result.passed) process.exitCode = 1; })
    .catch(() => { console.info(JSON.stringify({ contract: 'accesslobby.reviewed-activation-result.v1', passed: false, error: 'private_runner_unavailable' })); process.exitCode = 1; });
}
