#!/usr/bin/env node
/** Private, narrowly targeted native action-email request. Never resets a password. */
import { constants, openSync, closeSync, fstatSync, lstatSync, readSync, writeSync, fsyncSync,
  unlinkSync, renameSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, parse } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const REALM = 'accesslobby-first-party';
const USERNAME = 'al-qual-jane';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const TOKEN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const BODY_LIMIT = 1024 * 1024;
const CONFIG_CONTRACT = 'accesslobby.fixture-recovery-email-config.v1';
const CONTRACT = 'accesslobby.fixture-recovery-email-request.v1';
// The reconciled first-party realm access-token lifespan. Keep this default equal
// to infra/keycloak/reconcile-realm.sh and realm.template.json; the same optional
// IAM_ACCESS_TOKEN_LIFESPAN override is validated identically. Operators mount this
// file alone, so the value stays inline rather than in a shared module.
export const DEFAULT_ACCESS_TOKEN_LIFESPAN = 900;
export function expectedAccessTokenLifespan(env = process.env) {
  const raw = env.IAM_ACCESS_TOKEN_LIFESPAN;
  if (raw === undefined || raw === '') return DEFAULT_ACCESS_TOKEN_LIFESPAN;
  const value = typeof raw === 'string' && /^[1-9][0-9]{1,3}$/.test(raw) ? Number(raw) : NaN;
  if (!(value >= 60 && value <= 3600)) fail('invalid_expected_token_lifespan');
  return value;
}
const SAFE_ERRORS = new Set(['invalid_private_schema', 'invalid_private_json', 'duplicate_private_json_key', 'unsafe_private_path',
  'protected_absolute_path_required', 'unsafe_private_parent', 'private_state_directory_required', 'private_parent_changed',
  'private_regular_file_required', 'private_file_changed', 'private_file_limit_exceeded', 'private_input_unavailable',
  'invalid_recovery_target', 'invalid_private_iam_origin', 'invalid_live_iam_profile', 'invalid_owned_fixture_profile',
  'iam_response_limit_exceeded', 'invalid_iam_metadata', 'realm_policy_mismatch', 'password_action_mismatch',
  'fixture_identity_mismatch', 'fixture_not_enabled_and_verified', 'fixture_contact_mismatch', 'fixture_profile_incomplete',
  'fixture_required_actions_present', 'smtp_metadata_incomplete', 'smtp_profile_mismatch', 'recovery_request_lock_unavailable',
  'recovery_journal_write_failed', 'recovery_operation_already_recorded', 'recovery_request_lock_changed',
  'iam_request_unavailable', 'iam_redirect_refused', 'action_email_request_refused', 'iam_metadata_request_refused',
  'unsafe_tls_environment', 'private_human_session_required', 'native_engine_mismatch', 'private_human_client_required',
  'fixture_or_policy_changed_before_request', 'private_human_session_expiring', 'observed_policy_changed_after_request',
  'invalid_expected_token_lifespan']);
const here = dirname(fileURLToPath(import.meta.url));
const fail = code => { const error = new Error(code); error.recoveryCode = code; throw error; };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const present = value => typeof value === 'string' && value.length > 0;
function exact(value, keys, optional = []) {
  if (!object(value) || keys.some(key => !Object.hasOwn(value, key)) ||
      Object.keys(value).some(key => !keys.includes(key) && !optional.includes(key))) fail('invalid_private_schema');
}

/** Bounded strict JSON: duplicate keys and nonfinite numbers are refused. */
export function parsePrivateJson(text) {
  let offset = 0;
  const whitespace = () => { while (/[\t\r\n ]/.test(text[offset] ?? '\0')) offset++; };
  function string() {
    const start = offset++;
    while (offset < text.length) {
      const value = text[offset++];
      if (value === '\\') { offset++; continue; }
      if (value === '"') { try { return JSON.parse(text.slice(start, offset)); } catch { fail('invalid_private_json'); } }
    }
    fail('invalid_private_json');
  }
  function value(depth) {
    if (depth > 12) fail('invalid_private_json');
    whitespace();
    if (text[offset] === '"') return string();
    if (text[offset] === '{') {
      offset++; whitespace(); const result = Object.create(null), seen = new Set();
      if (text[offset] === '}') { offset++; return result; }
      for (;;) {
        if (text[offset] !== '"') fail('invalid_private_json');
        const key = string(); if (seen.has(key)) fail('duplicate_private_json_key'); seen.add(key);
        whitespace(); if (text[offset++] !== ':') fail('invalid_private_json');
        result[key] = value(depth + 1); whitespace(); const end = text[offset++];
        if (end === '}') return result;
        if (end !== ',') fail('invalid_private_json'); whitespace();
      }
    }
    if (text[offset] === '[') {
      offset++; whitespace(); const result = [];
      if (text[offset] === ']') { offset++; return result; }
      for (;;) {
        result.push(value(depth + 1)); if (result.length > 2048) fail('invalid_private_json');
        whitespace(); const end = text[offset++]; if (end === ']') return result;
        if (end !== ',') fail('invalid_private_json');
      }
    }
    for (const [raw, result] of [['true', true], ['false', false], ['null', null]]) {
      if (text.slice(offset, offset + raw.length) === raw) { offset += raw.length; return result; }
    }
    const raw = text.slice(offset).match(/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/);
    if (!raw) fail('invalid_private_json');
    offset += raw[0].length; const result = Number(raw[0]);
    if (!Number.isFinite(result)) fail('invalid_private_json'); return result;
  }
  const result = value(0); whitespace(); if (offset !== text.length) fail('invalid_private_json'); return result;
}

function metadata(path) {
  try { return lstatSync(path, { bigint: true }); } catch { fail('unsafe_private_path'); }
}
function same(left, right) {
  return ['dev', 'ino', 'uid', 'gid', 'mode', 'size', 'mtimeNs', 'ctimeNs'].every(key => left[key] === right[key]);
}
function protectedParents(path, immediatePrivate = false) {
  if (process.platform !== 'linux' || !isAbsolute(path) || resolve(path) !== path || path.includes('\0')) fail('protected_absolute_path_required');
  const uid = BigInt(process.getuid()); const parents = [];
  let current = parse(path).root;
  for (const piece of dirname(path).slice(current.length).split('/').filter(Boolean)) {
    current = join(current, piece); const stat = metadata(current), mode = Number(stat.mode & 0o7777n);
    const rootSticky = stat.uid === 0n && (mode & 0o1000) !== 0 && ['/tmp', '/var/tmp'].includes(current);
    if (!stat.isDirectory() || stat.isSymbolicLink() || ![0n, uid].includes(stat.uid) || ((mode & 0o022) !== 0 && !rootSticky)) fail('unsafe_private_parent');
    parents.push([current, stat]);
  }
  if (immediatePrivate) {
    const stat = parents.at(-1)?.[1];
    if (!stat || stat.uid !== uid || (Number(stat.mode) & 0o077) !== 0) fail('private_state_directory_required');
  }
  return parents;
}
function parentsUnchanged(parents) {
  // Directory contents legitimately change while this tool creates its own journal.
  for (const [path, prior] of parents) {
    const current = metadata(path);
    if (!['dev', 'ino', 'uid', 'gid', 'mode'].every(key => prior[key] === current[key])) fail('private_parent_changed');
  }
}
export function readProtectedJson(path, limit = 131072) {
  const parents = protectedParents(path), before = metadata(path), uid = BigInt(process.getuid());
  if (!before.isFile() || before.isSymbolicLink() || before.uid !== uid || before.nlink !== 1n ||
      ![0o400, 0o600].includes(Number(before.mode & 0o777n)) || before.size <= 0n || before.size > BigInt(limit)) fail('private_regular_file_required');
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!same(before, fstatSync(fd, { bigint: true }))) fail('private_file_changed');
    const buffer = Buffer.alloc(limit + 1); let length = 0;
    for (;;) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break; length += count; if (length > limit) fail('private_file_limit_exceeded');
    }
    if (!same(before, fstatSync(fd, { bigint: true })) || !same(before, metadata(path))) fail('private_file_changed');
    parentsUnchanged(parents);
    return parsePrivateJson(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)));
  } catch (error) { if (error.recoveryCode) throw error; fail('private_input_unavailable'); }
  finally { if (fd !== undefined) closeSync(fd); }
}

function validateConfig(input) {
  exact(input, ['contract', 'profile', 'base', 'issuer', 'engineVersion', 'target', 'approval', 'sessionFile', 'stateDirectory', 'operationId']);
  exact(input.target, ['id', 'username', 'email']); exact(input.approval, ['reference', 'quiescentFixture']);
  if (input.contract !== CONFIG_CONTRACT || !['live-first-party', 'owned-native-fixture'].includes(input.profile) ||
      !['26.7.4', '26.8.2', '26.8.4'].includes(input.engineVersion) || !UUID.test(input.target.id) || input.target.username !== USERNAME ||
      !UUID.test(input.operationId) || !/^[A-Z0-9][A-Z0-9._-]{0,95}$/.test(input.approval.reference) || input.approval.quiescentFixture !== true ||
      !present(input.target.email) || input.target.email.length > 254 || !/^[^\s<>@,;]+@[^\s<>@,;]+\.[A-Za-z0-9.-]+$/.test(input.target.email)) fail('invalid_recovery_target');
  let base, issuer;
  try { base = new URL(input.base); issuer = new URL(input.issuer); } catch { fail('invalid_private_iam_origin'); }
  if (base.href !== base.origin + '/' || base.username || base.password || issuer.username || issuer.password || issuer.search || issuer.hash ||
      issuer.pathname !== '/realms/' + REALM || !['iam', 'localhost', '127.0.0.1'].includes(base.hostname)) fail('invalid_private_iam_origin');
  if (input.profile === 'live-first-party') {
    if (base.protocol !== 'http:' || base.port !== '8080' || issuer.protocol !== 'https:' ||
        issuer.hostname !== 'iam.accesslobby.realjanelove.com' || issuer.port) fail('invalid_live_iam_profile');
  } else if (base.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(base.hostname) ||
      Number(base.port) < 1024 || base.origin !== issuer.origin || process.env.CI !== 'true') fail('invalid_owned_fixture_profile');
  protectedParents(input.sessionFile);
  protectedParents(join(input.stateDirectory, 'placeholder'), true);
  return { ...input, base: base.origin, issuer: issuer.href, masterIssuer: issuer.origin + '/realms/master' };
}

async function boundedJson(response) {
  let size = 0; const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.byteLength; if (size > BODY_LIMIT) { await response.body.cancel().catch(() => {}); fail('iam_response_limit_exceeded'); }
    chunks.push(Buffer.from(chunk));
  }
  try { return parsePrivateJson(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch (error) { if (error.recoveryCode) throw error; fail('invalid_iam_metadata'); }
}
function realmSnapshot(realm) {
  const smtp = realm.smtpServer ?? {};
  return JSON.stringify({ realm: realm.realm, enabled: realm.enabled, verifyEmail: realm.verifyEmail,
    resetPasswordAllowed: realm.resetPasswordAllowed, duplicateEmailsAllowed: realm.duplicateEmailsAllowed,
    accessTokenLifespan: realm.accessTokenLifespan, smtp: Object.fromEntries(['host', 'port', 'from', 'auth', 'ssl', 'starttls'].map(key => [key, smtp[key]])) });
}
function userSnapshot(user) {
  return JSON.stringify({ id: user.id, username: user.username, email: user.email, enabled: user.enabled,
    emailVerified: user.emailVerified, firstName: user.firstName, lastName: user.lastName,
    requiredActions: [...(user.requiredActions ?? [])].sort() });
}
function assess(config, realm, action, user, after = false) {
  if (!object(realm) || realm.realm !== REALM || realm.enabled !== true || realm.verifyEmail !== false ||
      realm.resetPasswordAllowed !== false || realm.duplicateEmailsAllowed !== false ||
      realm.accessTokenLifespan !== config.expectedAccessTokenLifespan) fail('realm_policy_mismatch');
  if (!object(action) || action.alias !== 'UPDATE_PASSWORD' || action.enabled !== true || action.defaultAction !== false) fail('password_action_mismatch');
  if (!object(user) || user.id !== config.target.id || user.username !== USERNAME || user.serviceAccountClientId != null) fail('fixture_identity_mismatch');
  if (user.enabled !== true || user.emailVerified !== true) fail('fixture_not_enabled_and_verified');
  if (user.email !== config.target.email) fail('fixture_contact_mismatch');
  if (![user.firstName, user.lastName].every(value => typeof value === 'string' && value.trim().length > 0 && value.length <= 250)) fail('fixture_profile_incomplete');
  const actions = user.requiredActions ?? [];
  if (!Array.isArray(actions) || actions.length > 20 || actions.some(value => typeof value !== 'string' || (after ? value !== 'UPDATE_PASSWORD' : true))) fail('fixture_required_actions_present');
  const smtp = realm.smtpServer;
  if (!object(smtp) || !present(smtp.host) || !present(smtp.from)) fail('smtp_metadata_incomplete');
  if (config.profile === 'live-first-party' && (smtp.host !== 'smtp.forwardemail.net' || String(smtp.port) !== '587' ||
      !['true', true].includes(smtp.auth) || !['true', true].includes(smtp.starttls) || !['false', false].includes(smtp.ssl))) fail('smtp_profile_mismatch');
}

function makeReport(send) {
  return { contract: CONTRACT, mode: send ? 'send' : 'preflight', preflightPassed: false,
    humanAdminSessionVerified: false, nativeEngineMatched: false, targetIdentityAndContactMatched: false,
    requestAttempted: false, requestAccepted: false, requestMayHaveCommitted: false,
    deliveryObserved: false, smtpConnectionTested: false, passwordRecoveryComplete: false,
    observedPolicyFieldsUnchanged: false, contactBindingAtomic: false,
    otherActorsQuiescentAcknowledged: false, borrowedAdminSessionEnded: false,
    adminSessionCustody: 'caller', policyOrCredentialWritesPerformed: false, requestJournalPersisted: false,
    liveAcceptanceClaimed: false };
}
function acquireJournal(config) {
  const parents = protectedParents(join(config.stateDirectory, 'placeholder'), true);
  const lock = join(config.stateDirectory, 'fixture-recovery-email.lock'); let fd;
  try { fd = openSync(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
  catch { fail('recovery_request_lock_unavailable'); }
  const stat = fstatSync(fd, { bigint: true }), nonce = randomUUID();
  try { writeSync(fd, JSON.stringify({ purpose: 'single-fixture-action-email', nonce })); fsyncSync(fd); }
  catch { closeSync(fd); try { if (metadata(lock).ino === stat.ino) unlinkSync(lock); } catch {} fail('recovery_request_lock_unavailable'); }
  closeSync(fd);
  const path = join(config.stateDirectory, 'recovery-' + config.operationId + '.json');
  const write = value => {
    const temporary = path + '.' + randomUUID() + '.tmp'; let handle;
    try {
      parentsUnchanged(parents); handle = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      writeSync(handle, JSON.stringify(value) + '\n'); fsyncSync(handle); closeSync(handle); handle = undefined;
      renameSync(temporary, path); parentsUnchanged(parents);
    } catch { if (handle !== undefined) closeSync(handle); try { unlinkSync(temporary); } catch {} fail('recovery_journal_write_failed'); }
  };
  return { path, write, begin() {
    let handle;
    try { handle = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
    catch { fail('recovery_operation_already_recorded'); }
    closeSync(handle);
  }, close() {
    parentsUnchanged(parents); const current = metadata(lock);
    if (current.ino !== stat.ino || current.dev !== stat.dev || !current.isFile() || current.isSymbolicLink()) fail('recovery_request_lock_changed');
    const owned = readProtectedJson(lock, 1024);
    if (owned.purpose !== 'single-fixture-action-email' || owned.nonce !== nonce) fail('recovery_request_lock_changed');
    unlinkSync(lock);
  } };
}

export async function requestFixtureRecoveryEmail({ configFile, send = false, apiPackageRoot = resolve(here, '../../apps/api') }, { fetcher = fetch } = {}) {
  const report = makeReport(send); let journal, journalValue, config, session, token, accepted = false;
  const controller = new AbortController(), deadline = setTimeout(() => controller.abort(), 45000); deadline.unref();
  async function request(path, { method = 'GET', body, authenticated = true } = {}) {
    let response;
    try { response = await fetcher(config.base + path, { method, redirect: 'manual',
      headers: { accept: 'application/json', ...(authenticated ? { authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body } : {}), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) }); }
    catch { fail('iam_request_unavailable'); }
    if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); fail('iam_redirect_refused'); }
    const expected = method === 'PUT' ? 204 : 200;
    if (response.status !== expected) { await response.body?.cancel(); fail(method === 'PUT' ? 'action_email_request_refused' : 'iam_metadata_request_refused'); }
    if (method === 'PUT') { await response.body?.cancel(); return null; }
    return boundedJson(response);
  }
  try {
    if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') fail('unsafe_tls_environment');
    const expectedLifespan = expectedAccessTokenLifespan();
    config = { ...validateConfig(readProtectedJson(configFile, 32768)), expectedAccessTokenLifespan: expectedLifespan };
    session = readProtectedJson(config.sessionFile);
    if (Object.hasOwn(session, 'contract')) {
      exact(session, ['contract', 'access_token'], ['refresh_token']);
      if (session.contract !== 'accesslobby.private-iam-admin-session.v1') fail('private_human_session_required');
    } else exact(session, ['access_token'], ['token_type', 'expires_in', 'refresh_token', 'refresh_expires_in', 'session_state', 'scope', 'not-before-policy', 'id_token']);
    token = session.access_token;
    if (typeof token !== 'string' || token.length > 65536 || !TOKEN.test(token)) fail('private_human_session_required');
    const load = createRequire(join(apiPackageRoot, 'package.json'));
    const { jwtVerify, createLocalJWKSet } = await import(pathToFileURL(load.resolve('jose')).href);
    const keys = await request('/realms/master/protocol/openid-connect/certs', { authenticated: false });
    let claims;
    try {
      if (!object(keys) || !Array.isArray(keys.keys) || keys.keys.length > 16) fail('private_human_session_required');
      claims = (await jwtVerify(token, createLocalJWKSet(keys), { issuer: config.masterIssuer, algorithms: ['RS256'],
        requiredClaims: ['iss', 'sub', 'iat', 'exp'] })).payload;
      const now = Math.floor(Date.now() / 1000);
      report.adminSessionFacts = { signaturesIssuerAndTimeValidated: true, subjectUuidPresent: UUID.test(claims.sub),
        nativeSessionIdPresent: present(claims.sid) && claims.sid.length <= 256,
        humanClientMatched: ['admin-cli', 'security-admin-console'].includes(claims.azp), bearerTypeMatched: claims.typ === 'Bearer',
        timestampsInteger: Number.isSafeInteger(claims.iat) && Number.isSafeInteger(claims.exp),
        issuedWithinFiveMinutes: claims.iat <= now + 5 && claims.iat >= now - 300,
        atLeastTenSecondsRemain: claims.exp - now >= 10, lifespanWithinBound: claims.exp - claims.iat <= 600 };
      if (!UUID.test(claims.sub) || !present(claims.sid) || claims.sid.length > 256 || claims.typ !== 'Bearer' ||
          !['admin-cli', 'security-admin-console'].includes(claims.azp) || !Number.isSafeInteger(claims.iat) ||
          !Number.isSafeInteger(claims.exp) || claims.iat > now + 5 || claims.iat < now - 300 ||
          claims.exp - claims.iat > 600 || claims.exp - now < 10) fail('private_human_session_required');
    } catch { fail('private_human_session_required'); }
    report.humanAdminSessionVerified = true;
    const [info, clients, realm, action, user] = await Promise.all([
      request('/admin/serverinfo'),
      request('/admin/realms/master/clients?' + new URLSearchParams({ clientId: claims.azp })),
      request('/admin/realms/' + REALM),
      request('/admin/realms/' + REALM + '/authentication/required-actions/UPDATE_PASSWORD'),
      request('/admin/realms/' + REALM + '/users/' + config.target.id),
    ]);
    report.metadataFacts = { realmEnabled: realm?.enabled === true, publicResetExplicitlyOff: realm?.resetPasswordAllowed === false,
      realmVerificationExplicitlyOff: realm?.verifyEmail === false, duplicateEmailsExplicitlyOff: realm?.duplicateEmailsAllowed === false,
      expectedTokenLifetimeSeconds: config.expectedAccessTokenLifespan,
      tokenLifetimeMatchesExpected: realm?.accessTokenLifespan === config.expectedAccessTokenLifespan,
      passwordActionEnabled: action?.enabled === true, passwordActionNondefault: action?.defaultAction === false,
      intendedUserAndUsernameMatched: user?.id === config.target.id && user?.username === USERNAME,
      targetEnabled: user?.enabled === true, targetVerified: user?.emailVerified === true,
      expectedContactMatched: user?.email === config.target.email,
      normalProfileFieldsPresent: [user?.firstName, user?.lastName].every(v => typeof v === 'string' && v.trim().length > 0),
      requiredActionCount: Array.isArray(user?.requiredActions) && user.requiredActions.length <= 20 ? user.requiredActions.length : null,
      humanClientMetadataMatched: Array.isArray(clients) && clients.length === 1 && clients[0]?.clientId === claims.azp &&
        clients[0]?.enabled === true && clients[0]?.serviceAccountsEnabled === false && clients[0]?.protocol === 'openid-connect' };
    if (!object(info) || info.systemInfo?.version !== config.engineVersion) fail('native_engine_mismatch');
    if (!Array.isArray(clients) || clients.length !== 1 || clients[0]?.clientId !== claims.azp ||
        clients[0]?.enabled !== true || clients[0]?.serviceAccountsEnabled !== false || clients[0]?.protocol !== 'openid-connect') fail('private_human_client_required');
    report.nativeEngineMatched = true; assess(config, realm, action, user);
    report.targetIdentityAndContactMatched = true; report.otherActorsQuiescentAcknowledged = true; report.preflightPassed = true;
    if (!send) return report;
    journal = acquireJournal(config);
    const [freshUser, freshRealm, freshAction] = await Promise.all([
      request('/admin/realms/' + REALM + '/users/' + config.target.id), request('/admin/realms/' + REALM),
      request('/admin/realms/' + REALM + '/authentication/required-actions/UPDATE_PASSWORD'),
    ]);
    assess(config, freshRealm, freshAction, freshUser);
    if (userSnapshot(freshUser) !== userSnapshot(user) || realmSnapshot(freshRealm) !== realmSnapshot(realm)) fail('fixture_or_policy_changed_before_request');
    if (claims.exp - Math.floor(Date.now() / 1000) < 10) fail('private_human_session_expiring');
    journal.begin();
    journalValue = { contract: CONTRACT, status: 'request_may_have_committed', requestAttempted: true,
      requestedAt: new Date().toISOString(), approvalReference: config.approval.reference, operationId: config.operationId,
      targetFingerprint: createHash('sha256').update(config.target.id + '\0' + config.target.email).digest('hex') };
    journal.write(journalValue); report.requestJournalPersisted = true;
    report.requestAttempted = true; report.requestMayHaveCommitted = true;
    await request('/admin/realms/' + REALM + '/users/' + config.target.id + '/execute-actions-email', { method: 'PUT', body: '["UPDATE_PASSWORD"]' });
    accepted = true; report.requestAccepted = true;
    journal.write({ ...journalValue, status: 'native_request_accepted', nativeHttpStatus: 204 });
    const [afterUser, afterRealm, afterAction] = await Promise.all([
      request('/admin/realms/' + REALM + '/users/' + config.target.id), request('/admin/realms/' + REALM),
      request('/admin/realms/' + REALM + '/authentication/required-actions/UPDATE_PASSWORD'),
    ]);
    assess(config, afterRealm, afterAction, afterUser, true);
    if (realmSnapshot(afterRealm) !== realmSnapshot(realm)) fail('observed_policy_changed_after_request');
    report.observedPolicyFieldsUnchanged = true;
    journal.write({ ...journalValue, status: 'native_request_accepted_metadata_rechecked', nativeHttpStatus: 204 });
    return report;
  } catch (error) {
    report.error = SAFE_ERRORS.has(error.recoveryCode) ? error.recoveryCode : 'private_recovery_request_unavailable';
    if (accepted) report.requestAccepted = true;
    if (journalValue) {
      try { journal.write({ ...journalValue, status: accepted ? 'accepted_metadata_uncertain' : 'request_outcome_unknown',
        requestAccepted: accepted, failureCode: report.error }); }
      catch { report.error = 'recovery_journal_write_failed'; }
    }
    return report;
  } finally {
    clearTimeout(deadline); controller.abort();
    if (journal) { try { journal.close(); } catch {
      if (report.error) report.cleanupError = 'recovery_lock_cleanup_failed'; else report.error = 'recovery_lock_cleanup_failed';
      report.lockCleanupFailed = true;
    } }
    // Caller owns this borrowed human session. Never end or rotate it implicitly.
    session = undefined; token = undefined;
  }
}

export async function main(argv = process.argv.slice(2), write = value => console.log(JSON.stringify(value))) {
  let args;
  try { args = parseArgs({ args: argv, allowPositionals: false, strict: true,
    options: { config: { type: 'string' }, send: { type: 'boolean', default: false },
      'api-package-root': { type: 'string' }, help: { type: 'boolean' } } }).values; }
  catch { write({ ...makeReport(false), error: 'invalid_options' }); return 2; }
  if (args.help) { write({ usage: 'node request-fixture-recovery-email.mjs --config /protected/request.json [--send] [--api-package-root /app/apps/api]',
    scope: 'Preflight GETs by default; --send requests only native UPDATE_PASSWORD mail for the approved existing fixture. Never prints credentials, links or contact values.' }); return 0; }
  if (!args.config || (args['api-package-root'] && !isAbsolute(args['api-package-root']))) { write({ ...makeReport(args.send), error: 'invalid_options' }); return 2; }
  const report = await requestFixtureRecoveryEmail({ configFile: args.config, send: args.send, ...(args['api-package-root'] ? { apiPackageRoot: args['api-package-root'] } : {}) });
  write(report); return report.error ? 2 : args.send ? report.requestAccepted && report.observedPolicyFieldsUnchanged ? 0 : 2 : report.preflightPassed ? 0 : 2;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = await main(); }
  catch { console.log(JSON.stringify({ ...makeReport(false), error: 'private_recovery_request_unavailable' })); process.exitCode = 2; }
}
