#!/usr/bin/env node
/** Actual native MFA/LoA and owned break-glass preparation in a NEW CI engine.
 * No existing host/realm/person/WordPress target, synthetic assurance mapper,
 * manually seeded OTP credential, emailVerified flag, or logged factor exists.
 */
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { totpCode, assertNativeOtpChallenge, assertNativeOtpEnrollment, assertNativeOtpRefusal, nativeMfaToolFailureCode, nativeMfaToolDiagnostic, nativeMfaBrowserDiagnostic, nativeMfaAssertionFailureCode, nativeOtpExecution, assertNativePasswordRefusal, nativeMfaJwtFailureCode, assertNativeMfaTokenBinding } from './iam-privileged-mfa-assertions.mjs';
import { createNativeApiQualification } from './iam-privileged-mfa-api.mjs';

const execute = promisify(execFile), repository = resolve(new URL('../..', import.meta.url).pathname);
const require = createRequire(import.meta.url);
const { createRemoteJWKSet, jwtVerify } = await import(pathToFileURL(require.resolve('jose', { paths: [join(repository, 'apps/web')] })).href);
const tag = randomUUID(), realm = `al-mfa-${tag}`, bootstrapName = 'al-mfa-private-recovery-admin';
const bootstrapPassword = randomBytes(32).toString('hex'), password = 'Mfa1!' + randomBytes(24).toString('hex');
const breakglassClient = 'al-mfa-breakglass-' + tag, breakglassSecret = randomBytes(32).toString('hex');
const temporaryPassword = 'Mfa2!' + randomBytes(24).toString('hex'), changedPassword = 'Mfa3!' + randomBytes(24).toString('hex');
const childEnv = { ...process.env, KC_BOOTSTRAP_ADMIN_PASSWORD: bootstrapPassword, AL_MFA_BREAKGLASS_SECRET: breakglassSecret };
const output = resolve(process.env.IAM_MFA_OUTPUT ?? 'artifacts/iam-privileged-mfa');
const apiRequired = process.env.IAM_MFA_API_REQUIRED === 'true';
const report = { contract: apiRequired ? 'accesslobby.privileged-mfa-api-native.v1' : 'accesslobby.privileged-mfa-native.v1', disposable: true,
  scope: apiRequired ? 'isolated_iam_and_compiled_api' : 'isolated_iam_only',
  productionQualified: false, applicationApiPolicyTested: false, humanEnrollmentPerformed: false,
  independentProductionRecoveryTested: false, startedAt: new Date().toISOString(), checks: {}, passed: false,
  signedTokenEvidence: [], refreshEvidence: [], browserDiagnostics: [], callbackDiagnostics: [], nativeConsoleAuthorityEvidence: [] };
let phase = 'prerequisites', container, recoveryContainer, volume, base, callback, browser, privateDirectory, adminToken, adminTokenUntil = 0, independentService = false;
let apiBridge, activeTab, nativeConsoleProfileVerified = false;
const consoleRefreshBindings = new Map();
const nativeResponses = new WeakMap();
function record(target, value) { if (target.length < 96) target.push(value); }
async function diagnose(stage, tab, actor) {
  record(report.browserDiagnostics, { stage, ...await nativeMfaBrowserDiagnostic(tab, nativeResponses.get(tab), issuer(actor.realm), callback.origin) });
}
let activeActor;
const contexts = [], pending = new Map(), results = new Map(), seeds = new Map(), usedCodes = new Set();
let signedCallbacks = 0, runtimeErrors = 0;

async function command(program, args, timeout = 20000) {
  try { return (await execute(program, args, { cwd: repository, env: childEnv, timeout, maxBuffer: 1024 * 1024 })).stdout.trim(); }
  catch { throw new Error('owned_fixture_command_failed'); }
}
const docker = args => command('docker', args);
async function freePort() {
  const server = net.createServer();
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const port = server.address().port; await new Promise(done => server.close(done)); return port;
}
async function token() {
  if (adminToken && Date.now() < adminTokenUntil) return adminToken;
  const response = await fetch(`${base}/realms/master/protocol/openid-connect/token`, { method: 'POST', redirect: 'error',
    body: new URLSearchParams(independentService ? { client_id: breakglassClient, client_secret: breakglassSecret, grant_type: 'client_credentials' } :
      { client_id: 'admin-cli', grant_type: 'password', username: bootstrapName, password: bootstrapPassword }), signal: AbortSignal.timeout(8000) });
  assert.equal(response.status, 200, 'Independent owned-engine recovery authority unavailable');
  adminToken = (await response.json()).access_token; adminTokenUntil = Date.now() + 20000; return adminToken;
}
async function admin(targetRealm, path = '', init = {}) {
  const response = await fetch(`${base}/admin/realms/${targetRealm}${path}`, { ...init, redirect: 'error',
    headers: { authorization: `Bearer ${await token()}`, ...(init.body ? { 'content-type': 'application/json' } : {}) }, signal: AbortSignal.timeout(8000) });
  assert(response.ok, 'Owned native admin operation refused'); return response.status === 204 ? null : response;
}
async function python(mode, config, expected, credentialFile) {
  const path = join(privateDirectory, `${mode}-${randomUUID()}.json`);
  await writeFile(path, JSON.stringify(config), { mode: 0o600 });
  const args = [join(repository, 'infra/private-iam/privileged_mfa.py'), mode, '--config', path];
  if (expected) args.push('--expected-hash', expected, '--receipt', join(privateDirectory, `receipt-${randomUUID()}`));
  if (credentialFile) args.push('--password-file', credentialFile);
  const bearer = await token();
  return new Promise((resolveResult, reject) => {
    const child = spawn('python3', args, { cwd: repository, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    let text = '', bytes = 0;
    const timeout = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('private_tool_deadline')); }, 140000);
    child.stdout.on('data', value => { bytes += value.length; if (bytes > 65536) child.kill('SIGKILL'); else text += value; });
    child.stderr.on('data', () => {}); // Never export raw subprocess/private response text.
    child.stdin.on('error', () => {}); // A refused tool may close its token pipe early.
    child.on('error', () => { clearTimeout(timeout); reject(new Error('private_tool_unavailable')); });
    child.on('close', code => {
      clearTimeout(timeout);
      try {
        const result = JSON.parse(text);
        if (code !== 0) report.privateToolFailure = { operation: mode, reason: nativeMfaToolFailureCode(result), ...nativeMfaToolDiagnostic(result) };
        assert.equal(code, 0); resolveResult(result);
      }
      catch { reject(new Error('private_tool_refused')); }
    });
    child.stdin.end(bearer + '\n');
  });
}
async function page() {
  const context = await browser.newContext(); contexts.push(context);
  const tab = await context.newPage(); tab.setDefaultTimeout(15000); tab.on('pageerror', () => { runtimeErrors++; }); return tab;
}
function issuer(targetRealm) { return `${base}/realms/${targetRealm}`; }
async function start(tab, actor, { acr, prompt = 'login' } = {}) {
  activeTab = tab; activeActor = actor;
  const verifier = randomBytes(32).toString('base64url'), state = randomBytes(32).toString('base64url'), nonce = randomBytes(32).toString('base64url');
  pending.set(state, { verifier, nonce, actor, expires: Date.now() + 300000 });
  const url = new URL(`${issuer(actor.realm)}/protocol/openid-connect/auth`);
  for (const [key, value] of Object.entries({ client_id: actor.client, redirect_uri: callback.origin + '/callback', response_type: 'code', scope: 'openid',
    state, nonce, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), prompt })) if (value !== '') url.searchParams.set(key, value);
  if (acr) url.searchParams.set('acr_values', acr);
  const response = await tab.goto(url.href, { waitUntil: 'domcontentloaded' });
  nativeResponses.set(tab, response); await diagnose(phase + '_document', tab, actor);
  return { state, response };
}
async function submit(tab, selector) {
  activeTab = tab;
  const [response] = await Promise.all([tab.waitForNavigation({ waitUntil: 'domcontentloaded' }), tab.locator(selector).click()]);
  nativeResponses.set(tab, response);
  return response;
}
async function firstFactor(tab, actor, secret = password, options = {}) {
  const prefix = phase; phase = prefix + '_auth_open';
  const started = await start(tab, actor, options);
  phase = prefix + '_username_fill'; await tab.locator('#username').fill(actor.username);
  phase = prefix + '_password_fill'; await tab.locator('#password').fill(secret);
  phase = prefix + '_password_submit'; const response = await submit(tab, '#kc-login');
  await diagnose(phase, tab, actor); phase = prefix; return { ...started, response };
}
function invalidCode(secret) {
  const valid = new Set([-30000, 0, 30000].map(offset => totpCode(secret, { nowMs: Date.now() + offset, algorithm: 'HmacSHA1', digits: 6, periodSeconds: 30 })));
  for (let value = 0; value < 100; value++) { const candidate = String(value).padStart(6, '0'); if (!valid.has(candidate)) return candidate; }
  throw new Error('invalid_factor_fixture_unavailable');
}
async function unusedCode(secret) {
  const deadline = Date.now() + 65000;
  while (Date.now() < deadline) {
    // Codes remain within the engine's configured one-step drift window. Never
    // enable reuse or weaken the engine just to make repeated tests faster.
    for (const offset of [0, -30000, 30000]) {
      // The previous step's code is refused once the current step ends, so
      // leave the browser enough time to send it.
      if (offset < 0 && 30000 - Date.now() % 30000 < 10000) continue;
      const value = totpCode(secret, { nowMs: Date.now() + offset, algorithm: 'HmacSHA1', digits: 6, periodSeconds: 30 });
      const key = createHash('sha256').update(secret + ':' + value).digest('hex');
      if (!usedCodes.has(key)) { usedCodes.add(key); return value; }
    }
    await new Promise(done => setTimeout(done, 500));
  }
  throw new Error('fresh_native_factor_window_unavailable');
}
async function finish(tab, actor, started, { newPassword, rejectWrong = false } = {}) {
  const prefix = phase;
  let response = started.response;
  for (let action = 0; action < 8; action++) {
    if (results.has(started.state)) {
      const value = results.get(started.state); assert.equal(value.denied, undefined, 'Authentication did not complete'); phase = prefix; return value;
    }
    if (await tab.locator('#kc-passwd-update-form').isVisible()) {
      phase = prefix + '_password_action';
      assert(newPassword, 'Unexpected password action');
      await tab.locator('#password-new').fill(newPassword); await tab.locator('#password-confirm').fill(newPassword);
      response = await submit(tab, '#kc-passwd-update-form button#kc-submit[type="submit"]'); continue;
    }
    if (await tab.locator('#kc-totp-settings-form').isVisible()) {
      phase = prefix + '_enrollment_action';
      await assertNativeOtpEnrollment(tab, response, issuer(actor.realm));
      const secret = await tab.locator('#totpSecret').inputValue();
      seeds.set(actor.user, secret);
      if (rejectWrong) {
        phase = prefix + '_enrollment_wrong_submit';
        await tab.locator('#totp').fill(invalidCode(secret));
        response = await submit(tab, '#saveTOTPBtn');
        await assertNativeOtpRefusal(tab, response, issuer(actor.realm), { enrollment: true });
        assert.equal(results.has(started.state), false, 'Wrong enrollment factor produced authorization');
        rejectWrong = false;
      }
      phase = prefix + '_enrollment_valid_submit';
      await tab.locator('#totp').fill(await unusedCode(secret));
      if (await tab.locator('#userLabel').count()) await tab.locator('#userLabel').fill('Owned CI authenticator');
      response = await submit(tab, '#saveTOTPBtn');
      assert(!await tab.locator('#kc-totp-settings-form').isVisible(), 'Valid native enrollment did not advance authentication');
      continue;
    }
    phase = prefix + '_otp_challenge';
    await assertNativeOtpChallenge(tab, response, issuer(actor.realm));
    const secret = seeds.get(actor.user); assert(secret, 'Owned native factor is unavailable');
    if (rejectWrong) {
      phase = prefix + '_otp_wrong_submit';
      await tab.locator('#otp').fill(invalidCode(secret)); response = await submit(tab, '#kc-login');
      await diagnose(phase, tab, actor);
      await assertNativeOtpRefusal(tab, response, issuer(actor.realm));
      assert.equal(results.has(started.state), false, 'Wrong factor produced authorization');
      phase = prefix + '_otp_missing_submit';
      // Native26.7.4 distinguishes absent otp from empty-string invalid OTP.
      // Exercise a genuinely missing field without changing brute-force policy.
      await tab.locator('#otp').evaluate(input => { input.removeAttribute('required'); input.removeAttribute('name'); });
      await tab.locator('#otp').fill(''); response = await submit(tab, '#kc-login');
      await diagnose(phase, tab, actor);
      await assertNativeOtpChallenge(tab, response, issuer(actor.realm));
      assert.equal(results.has(started.state), false, 'Missing factor produced authorization');
      rejectWrong = false;
    }
    phase = prefix + '_otp_valid_submit';
    const priorExecution = await nativeOtpExecution(tab, issuer(actor.realm));
    await tab.locator('#otp').fill(await unusedCode(secret)); response = await submit(tab, '#kc-login');
    if (!results.has(started.state) && await tab.locator('#kc-otp-login-form').isVisible()) {
      await assertNativeOtpChallenge(tab, response, issuer(actor.realm));
      assert.notEqual(await nativeOtpExecution(tab, issuer(actor.realm)), priorExecution, 'Valid native factor did not advance authentication');
    }
  }
  throw new Error('native_action_bound_exceeded');
}
function strong(value) {
  assert.equal(value.idAcr, '2', 'Expected signed native ID assurance level two');
  if (value.assuranceSource === 'signed_id_and_native_console_whoami') {
    assert(value.nativeConsoleAuthorityVerified === true && value.nativeConsoleSignedSessionBound === true, 'Native console whoami authority refused');
  } else assert.equal(value.accessAcr, '2', 'Expected signed native access assurance level two');
}
async function nativeConsoleAuthority(raw) {
  const expected = new URL(`${base}/admin/master/console/whoami`);
  const response = await fetch(expected, { headers: { authorization: `Bearer ${raw}` }, redirect: 'error', signal: AbortSignal.timeout(8000) });
  assert.equal(response.url, expected.href, 'Native console authority origin changed');
  assert.equal(response.status, 200, 'Native console whoami authority refused');
  assert.equal(response.headers.get('content-type')?.split(';')[0]?.trim(), 'application/json', 'Native console authority type changed');
  const reader = response.body.getReader(); let bytes = 0; const chunks = [];
  try { for (;;) { const item = await reader.read(); if (item.done) break; bytes += item.value.length;
    assert(bytes <= 65536, 'Native console authority response limit'); chunks.push(item.value); } }
  finally { await reader.cancel().catch(() => {}); }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return { status: response.status, userId: value.userId, realm: value.realm, realm_access: value.realm_access };
}
function consoleProfile(actor) { return nativeConsoleProfileVerified && actor.realm === 'master' && actor.client === 'security-admin-console'; }
function apiAudience(actor) {
  return apiRequired && actor.realm === realm && ['accesslobby-web', 'mfa-peer-assurance'].includes(actor.client)
    ? { audience: 'accesslobby-api' } : {};
}
function retainConsoleRefresh(raw, actor, id, nonce) {
  assert(typeof raw === 'string' && raw.length > 0);
  consoleRefreshBindings.set(createHash('sha256').update(raw).digest('hex'), { user: actor.user, client: actor.client, realm: actor.realm, sid: id.sid, nonce });
}
function consoleEvidence(stage, id, access) {
  record(report.nativeConsoleAuthorityEvidence, { stage, assuranceSource: 'signed_id_and_native_console_whoami',
    nativeWhoamiAuthenticated: true, subjectMatched: true, privilegedMasterRealmObserved: true, signedSessionMatched: true,
    signedIdAcrTwo: id.acr === '2', signedAccessSubjectPresent: typeof access.sub === 'string', signedAccessAcrTwo: access.acr === '2' });
}
function weak(value) { assert.notEqual(value.idAcr, '2'); assert.notEqual(value.accessAcr, '2'); }
async function refresh(actor, credential, status = 200) {
  const response = await fetch(`${issuer(actor.realm)}/protocol/openid-connect/token`, { method: 'POST', body: new URLSearchParams({
    grant_type: 'refresh_token', client_id: actor.client, refresh_token: credential }), redirect: 'error', signal: AbortSignal.timeout(8000) });
  assert.equal(response.status, status, 'Native refresh control did not have the expected current state');
  if (status !== 200) { await response.body?.cancel(); return; }
  const value = await response.json();
  const keys = createRemoteJWKSet(new URL(`${issuer(actor.realm)}/protocol/openid-connect/certs`));
  const nativeConsole = consoleProfile(actor);
  const claims = (await jwtVerify(value.access_token, keys, { issuer: issuer(actor.realm), algorithms: ['RS256'], ...apiAudience(actor),
    requiredClaims: nativeConsole ? ['iss', 'iat', 'exp'] : ['iss', 'sub', 'iat', 'exp'] })).payload;
  if (nativeConsole) {
    const previous = consoleRefreshBindings.get(createHash('sha256').update(credential).digest('hex'));
    assert(previous && previous.user === actor.user && previous.client === actor.client && previous.realm === actor.realm, 'Native console refresh lineage refused');
    const id = (await jwtVerify(value.id_token, keys, { issuer: issuer(actor.realm), audience: actor.client,
      algorithms: ['RS256'], requiredClaims: ['iss', 'sub', 'iat', 'exp'] })).payload;
    const binding = assertNativeMfaTokenBinding({ id, access: claims, actor, issuer: issuer(actor.realm), nonce: previous.nonce,
      consoleProfile: true, authority: await nativeConsoleAuthority(value.access_token), priorSid: previous.sid, refresh: true });
    strong({ idAcr: id.acr, accessAcr: claims.acr, ...binding }); consoleEvidence('refresh', id, claims);
    retainConsoleRefresh(value.refresh_token, actor, id, previous.nonce);
  } else { assert.equal(claims.sub, actor.user); assert.equal(claims.azp, actor.client); }
  report.refreshEvidence.push({ profile: actor.client === 'security-admin-console' ? 'iam-console' : actor.client === 'accesslobby-web' ? 'platform' : 'ordinary-control',
    accessAcr: ['0', '1', '2'].includes(claims.acr) ? claims.acr : 'other_or_absent', signedAuthTimePresent: Number.isSafeInteger(claims.auth_time) });
  return value.refresh_token;
}
async function oldPasswordDenied(actor) {
  const tab = await page(), started = await firstFactor(tab, actor, password, { acr: '2' });
  await assertNativePasswordRefusal(tab, started.response, issuer(actor.realm));
  assert.equal(results.has(started.state), false);
}
async function removedFactorDenied(actor, currentPassword, removedSeed) {
  const tab = await page(), started = await firstFactor(tab, actor, currentPassword, { acr: '2' });
  await assertNativeOtpChallenge(tab, started.response, issuer(actor.realm));
  const valid = new Set([-30000, 0, 30000].map(offset => totpCode(seeds.get(actor.user), { nowMs: Date.now() + offset })));
  const invalid = [-30000, 0, 30000].map(offset => totpCode(removedSeed, { nowMs: Date.now() + offset })).find(value => !valid.has(value));
  assert(invalid, 'Distinct removed-factor control unavailable');
  await tab.locator('#otp').fill(invalid); const refused = await submit(tab, '#kc-login');
  await assertNativeOtpRefusal(tab, refused, issuer(actor.realm)); assert.equal(results.has(started.state), false);
  return finish(tab, actor, { ...started, response: refused });
}
async function createUser(targetRealm, username) {
  await admin(targetRealm, '/users', { method: 'POST', body: JSON.stringify({ username, enabled: true, firstName: 'MFA', lastName: 'Fixture',
    email: `${username}@example.invalid`, credentials: [{ type: 'password', temporary: false, value: password }] }) });
  const users = await (await admin(targetRealm, '/users?' + new URLSearchParams({ username, exact: 'true' }))).json();
  assert.equal(users.length, 1); return users[0].id;
}
function client(clientId) {
  return { clientId, enabled: true, protocol: 'openid-connect', publicClient: true, standardFlowEnabled: true, implicitFlowEnabled: false,
    directAccessGrantsEnabled: false, serviceAccountsEnabled: false, redirectUris: [callback.origin + '/callback'], webOrigins: [callback.origin],
    // Native basic carries subject/auth_time in26.7.4. Explicit scopes must not
    // accidentally remove it before the signed API identity checks.
    defaultClientScopes: ['basic', 'profile', 'email', 'roles', 'acr'], attributes: { 'pkce.code.challenge.method': 'S256' },
    ...(apiRequired ? { protocolMappers: [{ name: 'accesslobby-api-audience', protocol: 'openid-connect', protocolMapper: 'oidc-audience-mapper',
      config: { 'included.client.audience': 'accesslobby-api', 'access.token.claim': 'true', 'id.token.claim': 'false' } }] } : {}) };
}

// Match the canonical realm's non-interactive resource client. Keycloak26.8.4
// emits an included-client audience only while that target exists and is enabled.
const apiAudienceClient = { clientId: 'accesslobby-api', name: 'AccessLobby API audience', enabled: true, protocol: 'openid-connect',
  publicClient: false, standardFlowEnabled: false, implicitFlowEnabled: false, directAccessGrantsEnabled: false, serviceAccountsEnabled: false };

try {
  assert.equal(process.env.CI, 'true', 'Disposable CI required'); assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Disposable GitHub runner required');
  assert(process.env.IAM_MFA_API_REQUIRED === undefined || ['true', 'false'].includes(process.env.IAM_MFA_API_REQUIRED), 'Explicit native API qualification switch required');
  if (apiRequired) assert(process.env.IAM_MFA_API_DATABASE_URL, 'Required actual compiled-API database was not provided');
  await command('docker', ['version']);
  const image = process.env.IAM_IMAGE ?? 'accesslobby-iam:ci';
  const imageId = await docker(['image', 'inspect', '--format', '{{.Id}}', image]); assert.match(imageId, /^sha256:[0-9a-f]{64}$/);
  report.imageId = imageId; report.source = await command('git', ['rev-parse', 'HEAD']); report.dirtyWorktree = Boolean(await command('git', ['status', '--porcelain']));
  // Checkout ancestors may be shared/writable on CI. Inputs and receipts must
  // still pass the production helper's unchanged full-ancestry protection.
  privateDirectory = await mkdtemp(join(await realpath(homedir()), '.accesslobby-mfa-native-'));
  const server = http.createServer(async (request, response) => {
    const diagnostic = { requestPathMatched: false, originalFlowBound: false, issuerErrorPresent: false, codePresent: false,
      exchangeStatus: null, idSignatureVerified: false, nonceMatched: false, idSubjectMatched: false,
      accessSignatureVerified: false, accessSubjectMatched: false, clientMatched: false, accepted: false, verificationStage: 'request', refusal: null };
    try {
      const url = new URL(request.url, callback.origin), state = url.searchParams.get('state'), context = pending.get(state);
      diagnostic.requestPathMatched = url.pathname === '/callback';
      diagnostic.originalFlowBound = Boolean(context && context.expires > Date.now());
      diagnostic.issuerErrorPresent = url.searchParams.has('error'); diagnostic.codePresent = Boolean(url.searchParams.get('code'));
      assert(diagnostic.requestPathMatched && diagnostic.originalFlowBound);
      pending.delete(state);
      if (url.searchParams.has('error')) {
        assert(['interaction_required', 'login_required', 'consent_required'].includes(url.searchParams.get('error')));
        results.set(state, { denied: true }); response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }); response.end('<h1>Additional authentication required</h1>'); return;
      }
      const exchanged = await fetch(`${issuer(context.actor.realm)}/protocol/openid-connect/token`, { method: 'POST', redirect: 'error',
        body: new URLSearchParams({ grant_type: 'authorization_code', client_id: context.actor.client, redirect_uri: callback.origin + '/callback',
          code: url.searchParams.get('code'), code_verifier: context.verifier }), signal: AbortSignal.timeout(8000) });
      diagnostic.exchangeStatus = exchanged.status; assert.equal(exchanged.status, 200); const tokens = await exchanged.json();
      const keys = createRemoteJWKSet(new URL(`${issuer(context.actor.realm)}/protocol/openid-connect/certs`));
      diagnostic.verificationStage = 'id_token';
      const id = (await jwtVerify(tokens.id_token, keys, { issuer: issuer(context.actor.realm), audience: context.actor.client, algorithms: ['RS256'], requiredClaims: ['iss', 'sub', 'iat', 'exp'] })).payload;
      diagnostic.idSignatureVerified = true;
      diagnostic.verificationStage = 'access_token';
      const nativeConsole = consoleProfile(context.actor);
      const access = (await jwtVerify(tokens.access_token, keys, { issuer: issuer(context.actor.realm), algorithms: ['RS256'], ...apiAudience(context.actor),
        requiredClaims: nativeConsole ? ['iss', 'iat', 'exp'] : ['iss', 'sub', 'iat', 'exp'] })).payload;
      diagnostic.verificationStage = 'identity_binding'; diagnostic.accessSignatureVerified = true; diagnostic.nonceMatched = id.nonce === context.nonce;
      diagnostic.idSubjectMatched = id.sub === context.actor.user; diagnostic.accessSubjectMatched = access.sub === id.sub;
      diagnostic.clientMatched = access.azp === context.actor.client;
      const binding = assertNativeMfaTokenBinding({ id, access, actor: context.actor, issuer: issuer(context.actor.realm), nonce: context.nonce,
        consoleProfile: nativeConsole, ...(nativeConsole ? { authority: await nativeConsoleAuthority(tokens.access_token) } : {}) });
      if (nativeConsole) {
        consoleEvidence('callback', id, access); retainConsoleRefresh(tokens.refresh_token, context.actor, id, context.nonce);
        diagnostic.nativeConsoleWhoamiVerified = true; diagnostic.signedSessionMatched = true;
      }
      report.signedTokenEvidence.push({ profile: context.actor.client === 'security-admin-console' ? 'iam-console' : context.actor.client === 'accesslobby-web' ? 'platform' : 'ordinary-control',
        idAcr: ['0', '1', '2'].includes(id.acr) ? id.acr : 'other_or_absent', accessAcr: ['0', '1', '2'].includes(access.acr) ? access.acr : 'other_or_absent',
        signedIdAuthTimePresent: Number.isSafeInteger(id.auth_time), signedAccessAuthTimePresent: Number.isSafeInteger(access.auth_time) });
      diagnostic.accepted = true; signedCallbacks++;
      results.set(state, { idAcr: id.acr, accessAcr: access.acr, accessToken: tokens.access_token, refreshToken: tokens.refresh_token, ...binding });
      response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }); response.end('<h1>MFA sign-in complete</h1>');
    } catch (error) { diagnostic.refusal = error?.name === 'AssertionError' ? nativeMfaAssertionFailureCode(error) : nativeMfaJwtFailureCode(error); response.writeHead(403); response.end('Sign-in refused'); }
    finally { record(report.callbackDiagnostics, diagnostic); }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done)); callback = { origin: `http://127.0.0.1:${server.address().port}`, server };
  base = `http://127.0.0.1:${await freePort()}`;
  phase = 'engine_start';
  volume = 'al-mfa-data-' + tag;
  await docker(['volume', 'create', '--label', `accesslobby.mfa-fixture=${tag}`, volume]);
  assert.equal(await docker(['volume', 'inspect', '--format', '{{index .Labels "accesslobby.mfa-fixture"}}', volume]), tag);
  container = await docker(['create', '--name', realm, '--label', `accesslobby.mfa-fixture=${tag}`, '--network', 'host', '--memory', '1536m',
    '--mount', `type=volume,source=${volume},target=/opt/keycloak/data`, '-e', 'KC_DB=dev-file',
    '-e', `KC_BOOTSTRAP_ADMIN_USERNAME=${bootstrapName}`, '-e', 'KC_BOOTSTRAP_ADMIN_PASSWORD', imageId,
    'start-dev', '--http-host=127.0.0.1', `--http-port=${new URL(base).port}`]);
  assert.match(container, /^[0-9a-f]{64}$/); await docker(['start', container]);
  for (let attempt = 0; attempt < 90; attempt++) {
    try { await token(); break; } catch {}
    if (attempt === 89) throw new Error('owned_engine_not_ready');
    await new Promise(done => setTimeout(done, 500));
  }
  const info = await fetch(`${base}/admin/serverinfo`, { headers: { authorization: `Bearer ${await token()}` }, signal: AbortSignal.timeout(8000) });
  assert.equal((await info.json()).systemInfo?.version, '26.8.4'); report.engineVersion = '26.8.4';
  phase = 'owned_realm_create';
  await fetch(`${base}/admin/realms`, { method: 'POST', headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ realm, enabled: true, sslRequired: 'none', registrationAllowed: false, resetPasswordAllowed: false, bruteForceProtected: true, loginTheme: 'accesslobby',
      accessTokenLifespan: 300, adminEventsEnabled: true, adminEventsDetailsEnabled: false,
      otpPolicyType: 'totp', otpPolicyAlgorithm: 'HmacSHA1', otpPolicyDigits: 6, otpPolicyPeriod: 30, otpPolicyLookAheadWindow: 1,
      clients: [...(apiRequired ? [apiAudienceClient] : []), client('accesslobby-web'), client('wordpress-ordinary-control')] }), signal: AbortSignal.timeout(8000) }).then(response => assert.equal(response.status, 201));
  if (apiRequired) {
    phase = 'owned_api_audience_readback';
    const clients = await (await admin(realm, '/clients?clientId=accesslobby-api')).json(); assert.equal(clients.length, 1);
    const resource = await (await admin(realm, '/clients/' + clients[0].id)).json();
    for (const [key, expected] of Object.entries(apiAudienceClient)) assert.equal(resource[key], expected, 'Native API resource client changed');
    report.checks.nonInteractiveApiAudienceClientReadBack = true;
  }
  const actor = { realm, client: 'accesslobby-web', username: `al-mfa-operator-${tag}` };
  phase = 'owned_actor_create';
  actor.user = await createUser(realm, actor.username);
  const control = { realm, client: 'accesslobby-web', username: `al-mfa-control-${tag}` };
  phase = 'owned_control_create';
  control.user = await createUser(realm, control.username);
  const realmBefore = await (await admin(realm)).json();
  const config = { contract: 'accesslobby.privileged-mfa.v1', base, realm, profile: 'platform', client_id: actor.client, targets: [actor.user], reference: 'owned-native-mfa-platform' };
  phase = 'platform_policy_plan';
  const planned = await python('plan', config);
  phase = 'platform_policy_apply';
  const applied = await python('apply', config, planned.baselineHash);
  assert.equal(applied.nativeBrowserQualified, false); assert.equal(applied.changed, true);
  report.platformPolicyReadbackHash = applied.baselineHash;
  phase = 'platform_policy_readback';
  const currentRealm = await (await admin(realm)).json(); assert.equal(currentRealm.browserFlow, realmBefore.browserFlow);
  assert.equal(currentRealm.registrationAllowed, false); assert.equal(currentRealm.accessTokenLifespan, 300);
  if (apiRequired) {
    phase = 'compiled_assurance_api_start';
    apiBridge = await createNativeApiQualification({ source: process.env.IAM_MFA_API_DATABASE_URL, repository,
      issuer: issuer(realm), privateDirectory, sourceSha: report.source });
  }
  browser = await chromium.launch({ headless: true, executablePath: process.env.AL_MFA_CHROMIUM || undefined });
  phase = 'ordinary_default_and_one';
  for (const acr of [undefined, '1']) {
    phase = acr === undefined ? 'ordinary_default' : 'ordinary_acr_one';
    const tab = await page(), started = await firstFactor(tab, control, password, { acr });
    await tab.getByRole('heading', { name: 'MFA sign-in complete', exact: true }).waitFor(); weak(results.get(started.state));
    assert.equal(await tab.locator('#kc-totp-settings-form').count(), 0);
    if (apiBridge) await apiBridge.ordinary(control, results.get(started.state));
  }
  report.checks.freshOrdinaryDefaultAndAcrOneDoNotForceEnrollment = true;
  phase = 'weak_sso_cannot_satisfy_stepup';
  const stepup = await page(), weakStart = await firstFactor(stepup, actor, password, { acr: '1' });
  await stepup.getByRole('heading', { name: 'MFA sign-in complete', exact: true }).waitFor(); weak(results.get(weakStart.state));
  const silent = await start(stepup, actor, { acr: '2', prompt: 'none' });
  await stepup.getByRole('heading', { name: 'Additional authentication required', exact: true }).waitFor(); assert.equal(results.get(silent.state)?.denied, true);
  // Explicit interactive request; no required-action assignment alone is acceptance.
  const interactive = await start(stepup, actor, { acr: '2', prompt: '' });
  if (await stepup.locator('#username').isVisible()) {
    await stepup.locator('#username').fill(actor.username); await stepup.locator('#password').fill(password); interactive.response = await submit(stepup, '#kc-login');
  }
  const enrolled = await finish(stepup, actor, interactive, { rejectWrong: true }); strong(enrolled);
  if (apiBridge) {
    phase = 'compiled_api_real_role_and_assurance';
    await apiBridge.initial(actor, results.get(weakStart.state), enrolled);
  }
  report.checks.realNativeEnrollmentAndSignedIdAndAccessLoaTwo = true;
  report.checks.weakSsoAndPromptNoneCannotBypassOtp = true;
  phase = 'fresh_wrong_missing_and_sso_repeat';
  const fresh = await page(); strong(await finish(fresh, actor, await firstFactor(fresh, actor, password, { acr: '2' }), { rejectWrong: true }));
  const repeat = await start(fresh, actor, { acr: '2', prompt: '' });
  await assertNativeOtpChallenge(fresh, repeat.response, issuer(realm));
  assert.equal(results.has(repeat.state), false); strong(await finish(fresh, actor, repeat));
  report.checks.wrongMissingAndAlreadyAuthenticatedSessionStillRequireFreshFactor = true;
  phase = 'unrelated_client_control';
  const unchanged = { ...control, client: 'wordpress-ordinary-control' }, unchangedPage = await page();
  const unchangedStart = await firstFactor(unchangedPage, unchanged); await unchangedPage.getByRole('heading', { name: 'MFA sign-in complete', exact: true }).waitFor(); weak(results.get(unchangedStart.state));
  report.checks.unrelatedClientAndOrdinaryUserRemainOutsideOperatorStepup = true;
  phase = 'independent_private_recovery';
  // A startup admin is not a lost-administrator recovery proof. Stop the only
  // owned node and use the engine's offline native bootstrap-admin service
  // against the SAME owned persistent database/configuration, then restart.
  assert.equal(await docker(['inspect', '--format', '{{index .Config.Labels "accesslobby.mfa-fixture"}}', container]), tag);
  await command('docker', ['stop', '--time=20', container], 30000);
  assert.equal(await docker(['inspect', '--format', '{{.State.Running}}', container]), 'false');
  recoveryContainer = await docker(['create', '--name', 'al-mfa-offline-' + tag, '--label', `accesslobby.mfa-fixture=${tag}`,
    '--network', 'none', '--memory', '1536m', '--mount', `type=volume,source=${volume},target=/opt/keycloak/data`,
    '-e', 'KC_DB=dev-file', '-e', 'AL_MFA_BREAKGLASS_SECRET', imageId,
    'bootstrap-admin', 'service', '--client-id', breakglassClient, '--client-secret:env', 'AL_MFA_BREAKGLASS_SECRET', '--no-prompt']);
  assert.match(recoveryContainer, /^[0-9a-f]{64}$/);
  await command('docker', ['start', '--attach', recoveryContainer], 90000);
  assert.equal(await docker(['inspect', '--format', '{{.State.ExitCode}}', recoveryContainer]), '0');
  assert.equal(await docker(['inspect', '--format', '{{index .Config.Labels "accesslobby.mfa-fixture"}}', recoveryContainer]), tag);
  await docker(['rm', '--volumes', recoveryContainer]); recoveryContainer = undefined;
  independentService = true; adminToken = undefined; adminTokenUntil = 0;
  await docker(['start', container]);
  for (let attempt = 0; attempt < 90; attempt++) {
    try { await token(); break; } catch {}
    if (attempt === 89) throw new Error('owned_offline_recovery_service_unavailable');
    await new Promise(done => setTimeout(done, 500));
  }
  report.checks.offlineNativeBootstrapServiceUsesSameOwnedDatabaseAfterAllOwnedNodesStop = true;
  const controlRefresh = await refresh(unchanged, results.get(unchangedStart.state).refreshToken);
  const activeTargetRefresh = await refresh(actor, enrolled.refreshToken);
  if (apiBridge) {
    phase = 'compiled_api_current_mfa_recovery_controls';
    const currentActorPage = await page();
    const currentActor = await finish(currentActorPage, actor, await firstFactor(currentActorPage, actor, password, { acr: '2' })); strong(currentActor);
    const independent = { realm, client: 'accesslobby-web', username: `al-mfa-api-independent-${tag}` };
    independent.user = await createUser(realm, independent.username);
    const independentPage = await page();
    const independentTokens = await finish(independentPage, independent, await firstFactor(independentPage, independent, password, { acr: '2' })); strong(independentTokens);
    await apiBridge.beforeRecovery(actor, currentActor, independent, independentTokens);
    // A new owned peer obtains its own genuine native assurance. It is never
    // the accepted WordPress control and receives no first-party API authority.
    const webClients = await (await admin(realm, '/clients?clientId=accesslobby-web')).json(); assert.equal(webClients.length, 1);
    const webClient = await (await admin(realm, '/clients/' + webClients[0].id)).json();
    await admin(realm, '/clients', { method: 'POST', body: JSON.stringify({ ...client('mfa-peer-assurance'),
      authenticationFlowBindingOverrides: webClient.authenticationFlowBindingOverrides,
      attributes: { 'pkce.code.challenge.method': 'S256', 'acr.loa.map': '{"1":1,"2":2}' } }) });
    const peer = { ...independent, client: 'mfa-peer-assurance' }, peerPage = await page();
    const peerTokens = await finish(peerPage, peer, await firstFactor(peerPage, peer, password, { acr: '2' })); strong(peerTokens);
    await apiBridge.peer(peer, peerTokens);
  }
  phase = 'independent_private_recovery';
  const priorSeed = seeds.get(actor.user), beforeRecovery = await python('plan', config);
  const credentialFile = join(privateDirectory, 'temporary-password'); await writeFile(credentialFile, temporaryPassword, { mode: 0o600 });
  const recovered = await python('recover', config, beforeRecovery.targetStateHash, credentialFile);
  assert.equal(recovered.nativeAuditObserved, true); assert.equal(recovered.recoveryQualified, false);
  if (apiBridge) {
    phase = 'protected_api_recovery_cutoff';
    await apiBridge.invalidateAfterNativeRecovery();
    phase = 'independent_private_recovery';
  }
  const userAfter = await (await admin(realm, '/users/' + actor.user)).json();
  await new Promise(done => setTimeout(done, Math.max(0, userAfter.notBefore * 1000 - Date.now() + 100)));
  await refresh(actor, activeTargetRefresh, 400);
  await refresh(unchanged, controlRefresh);
  const endedBrowser = await start(stepup, actor, { acr: '2', prompt: 'none' });
  await stepup.getByRole('heading', { name: 'Additional authentication required', exact: true }).waitFor();
  assert.equal(results.get(endedBrowser.state)?.denied, true);
  report.checks.independentCurrentControlSurvivesOwnedRestartAndTargetedRecovery = true;
  await oldPasswordDenied(actor);
  const recovery = await page(), recoveryStart = await firstFactor(recovery, actor, temporaryPassword, { acr: '2' });
  const recoveredTokens = await finish(recovery, actor, recoveryStart, { newPassword: changedPassword, rejectWrong: true }); strong(recoveredTokens);
  if (apiBridge) {
    phase = 'compiled_api_fresh_native_mfa_after_cutoff';
    await apiBridge.afterRecovery(actor, recoveredTokens);
    phase = 'independent_private_recovery';
  }
  assert.notEqual(seeds.get(actor.user), priorSeed);
  strong(await removedFactorDenied(actor, changedPassword, priorSeed));
  report.checks.privateSeparateAuthorityRecoveryEndsOldSessionsRotatesPasswordAndFactor = true;
  report.checks.recoveryNativeAuditAndMandatoryReenrollmentAreObserved = true;
  phase = 'iam_console_minimum';
  // Only the owned engine's master realm is touched here; no existing host exists.
  await admin('master', '', { method: 'PUT', body: JSON.stringify({ adminEventsEnabled: true, adminEventsDetailsEnabled: false }) });
  const consoleActor = { realm: 'master', client: 'security-admin-console', username: `al-mfa-browser-admin-${tag}` };
  consoleActor.user = await createUser('master', consoleActor.username);
  const adminRole = await (await admin('master', '/roles/admin')).json();
  await admin('master', '/users/' + consoleActor.user + '/role-mappings/realm', { method: 'POST', body: JSON.stringify([adminRole]) });
  const consoleClients = await (await admin('master', '/clients?clientId=security-admin-console')).json(); assert.equal(consoleClients.length, 1);
  await admin('master', '/clients/' + consoleClients[0].id, { method: 'PUT', body: JSON.stringify({ ...client('security-admin-console') }) });
  const consoleScopes = await (await admin('master', '/clients/' + consoleClients[0].id + '/default-client-scopes')).json();
  assert(Array.isArray(consoleScopes) && consoleScopes.length <= 30, 'Expected bounded native console scopes');
  const basicScope = consoleScopes.filter(scope => scope.name === 'basic');
  let basicMappers = [];
  if (basicScope.length === 1) basicMappers = await (await admin('master', '/client-scopes/' + basicScope[0].id + '/protocol-mappers/models')).json();
  assert(Array.isArray(basicMappers) && basicMappers.length <= 30, 'Expected bounded native console mappers');
  const consoleClientReadback = await (await admin('master', '/clients/' + consoleClients[0].id)).json();
  report.iamConsoleNativeScopeFacts = { basicAssigned: basicScope.length === 1, acrAssigned: consoleScopes.some(scope => scope.name === 'acr'),
    nativeSubjectMapper: basicMappers.some(mapper => mapper.protocolMapper === 'oidc-sub-mapper' && mapper.config?.['access.token.claim'] === 'true'),
    nativeAuthTimeMapper: basicMappers.some(mapper => mapper.config?.['claim.name'] === 'auth_time'),
    nativeLightweightClient: consoleClientReadback.attributes?.['client.use.lightweight.access.token.enabled'] === 'true',
    nativeUserinfoWithLightweightAllowed: consoleClientReadback.attributes?.['allow.userinfo.with.lightweight.access.token'] === 'true',
    nativeSubjectIncludedInLightweight: basicMappers.some(mapper => mapper.protocolMapper === 'oidc-sub-mapper' && mapper.config?.['lightweight.claim'] === 'true') };
  const nativeConsoleClient = await (await admin('master', '/clients/' + consoleClients[0].id)).json();
  nativeConsoleProfileVerified = nativeConsoleClient.clientId === 'security-admin-console' &&
    nativeConsoleClient.attributes?.['client.use.lightweight.access.token.enabled'] === 'true';
  assert(nativeConsoleProfileVerified, 'Expected the native lightweight master console profile');
  report.nativeConsoleProfile = { nativeLightweightClient: true, changedByFixture: false,
    accessSubjectOrAcrFabricated: false, nativeAuthority: 'bearer_authenticated_admin_console_whoami' };
  const consoleConfig = { ...config, realm: 'master', profile: 'iam-console', client_id: consoleActor.client, targets: [consoleActor.user], reference: 'owned-native-mfa-console' };
  const consolePlan = await python('plan', consoleConfig); const consoleApplied = await python('apply', consoleConfig, consolePlan.baselineHash);
  report.iamConsolePolicyReadbackHash = consoleApplied.baselineHash;
  const consolePage = await page(); strong(await finish(consolePage, consoleActor, await firstFactor(consolePage, consoleActor), { rejectWrong: true }));
  const downgrade = await page(); let consoleTokens = await finish(downgrade, consoleActor, await firstFactor(downgrade, consoleActor, password, { acr: '1' }), { rejectWrong: true }); strong(consoleTokens);
  const permitted = await fetch(`${base}/admin/serverinfo`, { headers: { authorization: `Bearer ${consoleTokens.accessToken}` }, redirect: 'error', signal: AbortSignal.timeout(8000) });
  assert.equal(permitted.status, 200); await permitted.body?.cancel();
  report.checks.iamBrowserAdministratorRequiresNativeMfaDespiteLowerRequestedAcr = true;
  report.checks.separatePrivateRecoveryAuthorityDoesNotDependOnBrowserFactor = true;
  phase = 'iam_administrator_factor_recovery';
  const oldConsoleSeed = seeds.get(consoleActor.user), oldConsoleRefresh = await refresh(consoleActor, consoleTokens.refreshToken);
  const consoleRecoveryPlan = await python('plan', consoleConfig);
  const consoleTemporary = 'Mfa4!' + randomBytes(24).toString('hex'), consoleChanged = 'Mfa5!' + randomBytes(24).toString('hex');
  const consoleCredential = join(privateDirectory, 'console-temporary-password'); await writeFile(consoleCredential, consoleTemporary, { mode: 0o600 });
  const consoleRecovery = await python('recover', consoleConfig, consoleRecoveryPlan.targetStateHash, consoleCredential);
  assert.equal(consoleRecovery.nativeAuditObserved, true); assert.equal(consoleRecovery.enrollmentPending, true);
  await refresh(consoleActor, oldConsoleRefresh, 400); await oldPasswordDenied(consoleActor);
  const endedAdminBrowser = await start(downgrade, consoleActor, { acr: '1', prompt: 'none' });
  await downgrade.getByRole('heading', { name: 'Additional authentication required', exact: true }).waitFor();
  assert.equal(results.get(endedAdminBrowser.state)?.denied, true);
  const nextConsole = await page(); consoleTokens = await finish(nextConsole, consoleActor,
    await firstFactor(nextConsole, consoleActor, consoleTemporary, { acr: '1' }), { newPassword: consoleChanged, rejectWrong: true }); strong(consoleTokens);
  assert.notEqual(seeds.get(consoleActor.user), oldConsoleSeed);
  consoleTokens = await removedFactorDenied(consoleActor, consoleChanged, oldConsoleSeed); strong(consoleTokens);
  report.checks.iamAdministratorRecoveryUsesIndependentServiceAndRequiresNewFactor = true;
  phase = 'temporary_recovery_authority_removed';
  const temporaryClients = await fetch(`${base}/admin/realms/master/clients?${new URLSearchParams({ clientId: breakglassClient })}`, {
    headers: { authorization: `Bearer ${consoleTokens.accessToken}` }, redirect: 'error', signal: AbortSignal.timeout(8000) });
  assert.equal(temporaryClients.status, 200); const selected = await temporaryClients.json(); assert.equal(selected.length, 1);
  const removed = await fetch(`${base}/admin/realms/master/clients/${selected[0].id}`, { method: 'DELETE',
    headers: { authorization: `Bearer ${consoleTokens.accessToken}` }, redirect: 'error', signal: AbortSignal.timeout(8000) });
  assert.equal(removed.status, 204);
  const noLongerUsable = await fetch(`${base}/realms/master/protocol/openid-connect/token`, { method: 'POST', redirect: 'error',
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: breakglassClient, client_secret: breakglassSecret }), signal: AbortSignal.timeout(8000) });
  assert.equal(noLongerUsable.status, 401); await noLongerUsable.body?.cancel();
  report.checks.temporaryOfflineRecoveryClientRemovedAndCredentialsDenied = true;
  assert.equal(runtimeErrors, 0); assert(signedCallbacks >= 9); report.signedCallbackCount = signedCallbacks;
  if (apiRequired) { report.api = apiBridge.qualifiedSummary(); report.applicationApiPolicyTested = true; }
  report.passed = true;
} catch (error) {
  if (activeTab && activeActor) await diagnose('failure_snapshot', activeTab, activeActor);
  report.failure = { phase, reason: nativeMfaAssertionFailureCode(error), category: ['AssertionError', 'TimeoutError'].includes(error?.name) ? error.name : 'owned_fixture_failure' };
  process.exitCode = 1;
} finally {
  let cleanupFailed = false;
  for (const context of contexts) await context.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (apiBridge) {
    report.api ??= apiBridge.summary();
    try { await apiBridge.close(); }
    catch { cleanupFailed = true; report.passed = false; process.exitCode = 1; }
  }
  for (const selected of [recoveryContainer, container].filter(Boolean)) {
    try { assert.equal(await docker(['inspect', '--format', '{{index .Config.Labels "accesslobby.mfa-fixture"}}', selected]), tag);
      await docker(['rm', '--force', '--volumes', selected]); }
    catch { cleanupFailed = true; report.passed = false; process.exitCode = 1; }
  }
  if (volume) {
    try { assert.equal(await docker(['volume', 'inspect', '--format', '{{index .Labels "accesslobby.mfa-fixture"}}', volume]), tag);
      await docker(['volume', 'rm', volume]); }
    catch { cleanupFailed = true; report.passed = false; process.exitCode = 1; }
  }
  if (callback) await new Promise(done => callback.server.close(done));
  if (privateDirectory) { try { await rm(privateDirectory, { recursive: true, force: true }); } catch { cleanupFailed = true; report.passed = false; process.exitCode = 1; } }
  report.cleanup = cleanupFailed ? 'failed' : container ? 'owned_engine_volume_and_private_inputs_removed' : 'no_engine_created';
  pending.clear(); results.clear(); seeds.clear(); usedCodes.clear(); consoleRefreshBindings.clear();
  report.finishedAt = new Date().toISOString(); await mkdir(output, { recursive: true });
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
const marker = apiRequired ? 'IAM_PRIVILEGED_MFA_API_NATIVE' : 'IAM_PRIVILEGED_MFA_NATIVE';
console.info(report.passed ? marker + '_PASS' : `${marker}_FAIL:${report.failure?.phase ?? 'cleanup'}`);
