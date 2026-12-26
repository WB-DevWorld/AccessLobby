#!/usr/bin/env node
/** Native Keycloak + browser + loopback mail, in a NEW disposable CI engine.
 * This is not evidence of the deployed mail provider, private access, or pilot recovery.
 * No existing realm, user, SMTP setting, host route, or database is selected.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { createHumanMailCapture, humanActionLink } from './iam-human-mail-capture.mjs';
import { assertNativeActionRefusal, assertNativeCredentialRefusal, assertNativeLoginPage, assertNativeRegistrationClosed,
  assertNativeResetAcknowledgement, humanExpiryDelayMs, nativeResetSessionBinding, nativeValidatedHumanActionPayload, verifiedHumanActionDeadline } from './iam-human-native-assertions.mjs';

const execute = promisify(execFile), repository = resolve(new URL('../..', import.meta.url).pathname);
const require = createRequire(import.meta.url);
const { createRemoteJWKSet, jwtVerify } = await import(pathToFileURL(require.resolve('jose', { paths: [join(repository, 'apps/web')] })).href);
const tag = randomUUID(), realm = `al-human-${tag}`, clientId = 'accesslobby-human-fixture';
// The apostrophe proves the name survives message formatting and HTML escaping.
const appName = "Ama's Shop";
// Sign-up makes the email address the username (REG-002).
const recipient = `al-human-${tag}@example.test`, username = recipient;
const password = 'Human1!' + randomBytes(20).toString('hex'), nextPassword = 'Human2!' + randomBytes(20).toString('hex');
const pilotPassword = 'Human3!' + randomBytes(20).toString('hex');
const adminPassword = randomBytes(32).toString('hex');
const childEnv = { ...process.env, KC_BOOTSTRAP_ADMIN_PASSWORD: adminPassword };
const output = resolve(process.env.IAM_HUMAN_OUTPUT ?? 'artifacts/iam-human-recovery');
const report = { contract: 'accesslobby.iam-human-recovery-native.v1', disposable: true, scope: 'isolated_iam_only',
  deployedMailProviderTested: false, protectedPilotRecoveryTested: false, stagingQualified: false, productionQualified: false,
  startedAt: new Date().toISOString(), checks: {}, browserDiagnostics: [], callbackDiagnostics: [], passed: false };
let phase = 'prerequisites', container, base, issuer, adminToken, adminTokenUntil = 0, mailbox, tlsRefusalMailbox, callback, browser;
const contexts = [], pending = new Map(), results = new Map(), nativeResponses = new WeakMap();
let runtimeErrors = 0, diagnosticTab, expiryBinding;
const registerSubmit = '#kc-register-form input[type="submit"]';
const resetSubmit = '#kc-reset-password-form button#kc-form-buttons[type="submit"]';
const passwordSubmit = '#kc-passwd-update-form button#kc-submit[type="submit"]';

function boundedNote(notes, value, limit = 48) {
  if (notes.length >= limit) notes.shift();
  notes.push(value);
}
function safeFailureCategory(error) {
  const codes = ['ERR_JWT_EXPIRED', 'ERR_JWT_CLAIM_VALIDATION_FAILED', 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED', 'ERR_JWKS_NO_MATCHING_KEY',
    'ERR_JWKS_TIMEOUT', 'ERR_JWKS_INVALID', 'ERR_JOSE_ALG_NOT_ALLOWED', 'ERR_JWS_INVALID', 'ERR_JWT_INVALID'];
  if (codes.includes(error?.code)) return error.code;
  if (error?.message === 'fixture_mail_not_received') return 'mail_delivery_timeout';
  if (['fixture_action_link_not_unique', 'invalid_fixture_message', 'invalid_fixture_issuer'].includes(error?.message)) return 'mail_action_invalid';
  const native = { 'Native action metadata did not bind its original owned person/client/session': 'native_action_binding_rejected',
    'Native original reset session binding was unavailable': 'native_reset_session_binding_rejected',
    'Unexpected pinned native action signing profile': 'native_action_signing_profile_rejected',
    'Expected a verified fresh short-lived reset action': 'action_claims_or_deadline_rejected',
    'Action expiry wait is outside its bounded fixture window': 'action_wait_window_rejected',
    'Unexpected native recovery HTTP status': 'native_document_status_rejected' };
  if (Object.hasOwn(native, error?.message)) return native[error.message];
  if (['AssertionError', 'TimeoutError', 'AbortError'].includes(error?.name)) return error.name;
  if (error?.name === 'TypeError') return 'transport_or_type_failure';
  return 'fixture_failure';
}
function ownedActionTarget(value, current) {
  try {
    const target = new URL(value, current), expected = new URL(issuer);
    return target.href.length <= 16384 && target.origin === expected.origin && !target.username && !target.password && !target.hash &&
      target.pathname === expected.pathname + '/login-actions/action-token';
  } catch { return false; }
}
function remember(tab, response) {
  diagnosticTab = tab; nativeResponses.set(tab, response); return response;
}
async function diagnose(stage, tab = diagnosticTab) {
  if (!tab) return;
  // Only fixed labels, booleans and HTTP status survive. Never inspect text,
  // field values, query strings, error messages, screenshots or browser logs.
  const inspect = async () => {
    const response = nativeResponses.get(tab), status = response?.status();
    const visible = async selector => { const item = tab.locator(selector); return await item.count() === 1 && await item.isVisible(); };
    const safeForm = async selector => {
      const form = tab.locator(selector); if (await form.count() !== 1) return false;
      const action = await form.getAttribute('action');
      try {
        const target = new URL(action, tab.url()), expected = new URL(issuer);
        return action !== null && (await form.getAttribute('method'))?.toLowerCase() === 'post' &&
          target.origin === expected.origin && !target.username && !target.password && !target.hash &&
          ['/login-actions/registration', '/login-actions/reset-credentials', '/login-actions/authenticate', '/login-actions/required-action']
            .some(path => target.pathname === expected.pathname + path);
      } catch { return false; }
    };
    const info = tab.locator('#kc-info-message a[href]');
    const infoAction = await info.count() === 1 && await info.isVisible() && ownedActionTarget(await info.getAttribute('href'), tab.url());
    let issuerDocument = false, callbackDocument = false;
    try {
      const current = new URL(tab.url()), expected = new URL(issuer);
      issuerDocument = current.origin === expected.origin && current.pathname.startsWith(expected.pathname + '/');
      callbackDocument = current.origin === callback.origin && current.pathname === '/callback';
    } catch { /* Only booleans describe an unexpected location. */ }
    return { stage, inspected: true, lastResponseStatus: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
      htmlResponse: response?.headers()['content-type']?.split(';')[0]?.trim().toLowerCase() === 'text/html', issuerDocument, callbackDocument,
      registrationForm: await visible('#kc-register-form'), registrationSubmit: await visible(registerSubmit), registrationPostAction: await safeForm('#kc-register-form'),
      registrationUsernameField: await visible('#kc-register-form [name="username"]'), registrationEmailField: await visible('#kc-register-form [name="email"]'),
      registrationPasswordField: await visible('#kc-register-form [name="password"]'), registrationPasswordConfirmationField: await visible('#kc-register-form [name="password-confirm"]'),
      fieldErrorPresent: await tab.locator('[aria-invalid="true"]').count() > 0,
      verificationHeading: await tab.getByRole('heading', { name: 'Verify your email', exact: true }).isVisible(),
      nativeInfoAction: infoAction, resetForm: await visible('#kc-reset-password-form'), resetSubmit: await visible(resetSubmit), resetPostAction: await safeForm('#kc-reset-password-form'),
      passwordForm: await visible('#kc-passwd-update-form'), passwordSubmit: await visible(passwordSubmit), passwordPostAction: await safeForm('#kc-passwd-update-form'),
      callbackHeading: await tab.getByRole('heading', { name: 'Sign-in complete', exact: true }).isVisible() };
  };
  let timer;
  try {
    const value = await Promise.race([inspect().catch(() => ({ stage, inspected: false })),
      new Promise(done => { timer = setTimeout(() => done({ stage, inspected: false }), 2000); })]);
    boundedNote(report.browserDiagnostics, value);
  } finally { clearTimeout(timer); }
}
async function clickNavigation(tab, target) {
  diagnosticTab = tab;
  const locator = typeof target === 'string' ? tab.locator(target) : target;
  const [response] = await Promise.all([tab.waitForNavigation({ waitUntil: 'domcontentloaded' }), locator.click()]);
  return remember(tab, response);
}
async function nativeActionConfirmation(tab, prefix) {
  // Inherited base/info.ftl has no kc-proceed-link ID. Follow only its one
  // visible continuation to this owned realm's native action-token endpoint.
  const link = tab.locator('#kc-info-message a[href]');
  if (await link.count() === 1 && await link.isVisible() && ownedActionTarget(await link.getAttribute('href'), tab.url())) {
    phase = prefix + '_confirmation'; await clickNavigation(tab, link); await diagnose(phase, tab);
  }
}
async function registrationMetadata(userId, stage) {
  assert(typeof userId === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(userId), 'Expected the owned fixture user');
  const [userResponse, credentialsResponse] = await Promise.all([admin(`/${realm}/users/${userId}`), admin(`/${realm}/users/${userId}/credentials`)]);
  const user = await userResponse.json(), credentials = await credentialsResponse.json();
  const actions = user.requiredActions ?? [];
  assert(Array.isArray(actions) && actions.length <= 20 && actions.every(value => typeof value === 'string' && value.length <= 80),
    'Expected bounded native required-action metadata');
  assert(Array.isArray(credentials) && credentials.length <= 20 && credentials.every(value => value && typeof value.type === 'string'),
    'Expected bounded native credential-type metadata');
  // Read only the exact newly registered fixture. Public evidence contains no
  // raw user, required-action list, credential record, subject or secret.
  const facts = { stage, ownedUserMatched: user.id === userId && user.username === username, enabled: user.enabled === true,
    emailVerified: user.emailVerified === true, updatePasswordRequired: actions.includes('UPDATE_PASSWORD'),
    verifyEmailRequired: actions.includes('VERIFY_EMAIL'), otherRequiredActionPresent: actions.some(value => !['UPDATE_PASSWORD', 'VERIFY_EMAIL'].includes(value)),
    passwordCredentialPresent: credentials.some(value => value.type === 'password'), nonPasswordCredentialPresent: credentials.some(value => value.type !== 'password') };
  boundedNote(report.browserDiagnostics, facts);
  assert(facts.ownedUserMatched && facts.enabled, 'Native fixture ownership or status changed');
  return facts;
}
async function completeRegistrationPassword(tab, state, metadata) {
  phase = 'registration_verified_password_form';
  assert(metadata.emailVerified && !metadata.verifyEmailRequired && !metadata.otherRequiredActionPresent && !metadata.nonPasswordCredentialPresent,
    'Only the owned verified fixture native password action is supported');
  const response = nativeResponses.get(tab), form = tab.locator('#kc-passwd-update-form');
  assert(response?.status() === 200 && response.headers()['content-type']?.split(';')[0]?.trim().toLowerCase() === 'text/html',
    'Expected the successful native password document');
  const current = new URL(tab.url()), expected = new URL(issuer);
  assert(current.origin === expected.origin && !current.username && !current.password && !current.hash &&
    ['/login-actions/action-token', '/login-actions/required-action'].some(path => current.pathname === expected.pathname + path),
    'Native registration password action left its issuer');
  assert(await form.count() === 1 && await form.isVisible() && (await form.getAttribute('method'))?.toLowerCase() === 'post',
    'Expected one visible native password form');
  const action = new URL(await form.getAttribute('action'), tab.url());
  assert(action.origin === expected.origin && !action.username && !action.password && !action.hash &&
    action.pathname === expected.pathname + '/login-actions/required-action' && action.searchParams.getAll('execution').length === 1 &&
    action.searchParams.get('execution') === 'UPDATE_PASSWORD', 'Expected only the native UPDATE_PASSWORD action');
  assert(await tab.locator(passwordSubmit).isVisible() && !results.has(state), 'Native password step completed or changed unexpectedly');
  phase = 'registration_verified_password_fields';
  await tab.locator('#kc-passwd-update-form #password-new').fill(password);
  await tab.locator('#kc-passwd-update-form #password-confirm').fill(password);
  phase = 'registration_verified_password_submission'; await clickNavigation(tab, passwordSubmit); await diagnose(phase, tab);
  assert(await tab.locator('#kc-passwd-update-form').count() === 0, 'Native registration password action did not complete');
  assert(results.has(state), 'Native password action did not return through the original verified callback');
}

async function command(program, args, timeout = 20000) {
  try { return (await execute(program, args, { cwd: repository, env: childEnv, timeout, maxBuffer: 1024 * 1024 })).stdout.trim(); }
  catch { throw new Error('fixture_command_failed'); } // Command output can include private arguments: never print it.
}
const docker = args => command('docker', args);
async function port() {
  const server = net.createServer();
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const value = server.address().port; await new Promise(resolveClose => server.close(resolveClose)); return value;
}
async function getAdminToken() {
  if (adminToken && Date.now() < adminTokenUntil) return adminToken;
  const response = await fetch(`${base}/realms/master/protocol/openid-connect/token`, { method: 'POST', redirect: 'error',
    body: new URLSearchParams({ client_id: 'admin-cli', grant_type: 'password', username: 'al-human-fixture-admin', password: adminPassword }),
    signal: AbortSignal.timeout(8000) });
  assert.equal(response.status, 200, 'Disposable engine admin authentication failed');
  const token = await response.json(); assert.equal(typeof token.access_token, 'string');
  adminToken = token.access_token; adminTokenUntil = Date.now() + 20000; return adminToken;
}
async function admin(path = '', init = {}) {
  const response = await fetch(`${base}/admin/realms${path}`, { ...init, redirect: 'error', headers: {
    authorization: `Bearer ${await getAdminToken()}`, ...(init.body ? { 'content-type': 'application/json' } : {}),
  }, signal: AbortSignal.timeout(8000) });
  assert(response.ok, 'Disposable realm operation failed'); return response;
}
/** Both bodies must name the app and AccessLobby. Never print the message: it holds a live link. */
function assertAppMail(raw, subject, sentence) {
  const text = raw.replace(/=\r?\n/g, '').replace(/=([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replaceAll('&#39;', "'");
  assert(new RegExp(`^Subject: ${subject}\\r?$`, 'm').test(text), 'Unexpected mail subject');
  assert.equal(text.split(sentence).length - 1, 2, 'Both mail bodies must name the app');
  assert.equal(text.split(`Account: ${recipient}`).length - 1, 2, 'Both mail bodies must identify the account');
  assert.equal(text.split(`${appName} uses AccessLobby for secure sign-in.`).length - 1, 2, 'Both mail bodies must name AccessLobby');
}
async function page() {
  const context = await browser.newContext(); contexts.push(context);
  const tab = await context.newPage(); diagnosticTab = tab; tab.setDefaultTimeout(15000); tab.on('pageerror', () => { runtimeErrors++; }); return tab;
}
async function start(tab, prompt = 'login') {
  const verifier = randomBytes(32).toString('base64url'), state = randomBytes(32).toString('base64url'), nonce = randomBytes(32).toString('base64url');
  pending.set(state, { verifier, nonce, expiresAt: Date.now() + 300000 });
  const url = new URL(`${issuer}/protocol/openid-connect/auth`);
  for (const [key, value] of Object.entries({ client_id: clientId, redirect_uri: callback.origin + '/callback', response_type: 'code',
    scope: 'openid profile email', prompt, state, nonce, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url') })) url.searchParams.set(key, value);
  remember(tab, await tab.goto(url.href, { waitUntil: 'domcontentloaded' })); return state;
}
async function signedIn(tab, state) {
  await tab.getByRole('heading', { name: 'Sign-in complete', exact: true }).waitFor();
  const result = results.get(state); assert(result && result.verified, 'Native verified callback did not complete'); return result.subject;
}
async function login(tab, secret, succeeds = true) {
  const prefix = phase; phase = prefix + '_login_form';
  const state = await start(tab); await tab.locator('#username').fill(username); await tab.locator('#password').fill(secret);
  phase = prefix + '_login_submit'; const response = await clickNavigation(tab, '#kc-login'); await diagnose(phase, tab);
  if (succeeds) { phase = prefix + '_login_callback'; const subject = await signedIn(tab, state); phase = prefix; return subject; }
  await assertNativeCredentialRefusal(tab, response, issuer);
  assert.equal(results.has(state), false); phase = prefix; return null;
}
// Keycloak 26.8.3+ sends at most one reset email per user every 30 seconds
// (SEND_RESET_PASSWORD_ERROR slow_down). Wait out that cooldown before the
// same person asks again, so each request really sends mail.
const resetCooldownMs = 31000, lastResetAt = new Map();
async function reset(tab, name = username) {
  const waitMs = (lastResetAt.get(name) ?? 0) + resetCooldownMs - Date.now();
  if (waitMs > 0) await new Promise(resolveWait => setTimeout(resolveWait, waitMs));
  const prefix = phase; phase = prefix + '_login_open'; await start(tab);
  phase = prefix + '_reset_form_open'; await clickNavigation(tab, tab.getByRole('link', { name: 'Forgot your password?', exact: true }));
  await diagnose(phase, tab);
  phase = prefix + '_reset_form_fill';
  await tab.locator('#kc-reset-password-form #username').fill(name);
  if (prefix === 'expired_reset') {
    phase = prefix + '_original_session_binding';
    expiryBinding = await nativeResetSessionBinding(tab, nativeResponses.get(tab), issuer, clientId,
      facts => boundedNote(report.browserDiagnostics, { stage: phase, ...facts }));
  }
  const after = mailbox.count();
  phase = prefix + '_reset_submit'; lastResetAt.set(name, Date.now()); const response = await clickNavigation(tab, resetSubmit);
  // Preserve the three-second signed-expiry probe's existing timing budget.
  if (prefix === 'expired_reset') boundedNote(report.browserDiagnostics, { stage: phase, lastResponseStatus: response?.status() ?? null, resetSubmitted: true });
  else await diagnose(phase, tab);
  phase = prefix + '_reset_acknowledgement';
  await assertNativeResetAcknowledgement(tab, response, issuer);
  phase = prefix; return after;
}
async function updatePassword(tab, link, secret) {
  const prefix = phase; phase = prefix + '_action_open';
  remember(tab, await tab.goto(link, { waitUntil: 'domcontentloaded' })); await diagnose(phase, tab);
  // execute-actions email may require deliberate confirmation before its action.
  await nativeActionConfirmation(tab, prefix);
  phase = prefix + '_password_form';
  await tab.locator('#kc-passwd-update-form').waitFor();
  await tab.locator('#password-new').fill(secret); await tab.locator('#password-confirm').fill(secret);
  phase = prefix + '_password_submit'; await clickNavigation(tab, passwordSubmit); await diagnose(phase, tab);
  assert.equal(await tab.locator('#kc-passwd-update-form').count(), 0, 'Native password action did not complete');
  phase = prefix;
}
async function refused(link, reason = 'replayed') {
  const tab = await page(), response = remember(tab, await tab.goto(link, { waitUntil: 'domcontentloaded' })); await diagnose(phase, tab);
  await assertNativeActionRefusal(tab, response, issuer, reason);
}

try {
  assert.equal(process.env.CI, 'true', 'Disposable CI required');
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Disposable GitHub runner required');
  await command('docker', ['version']);
  const image = process.env.IAM_IMAGE ?? 'accesslobby-iam:ci';
  const imageId = await docker(['image', 'inspect', '--format', '{{.Id}}', image]); assert.match(imageId, /^sha256:[a-f0-9]{64}$/);
  report.imageId = imageId; report.source = await command('git', ['rev-parse', 'HEAD']);
  report.dirtyWorktree = Boolean(await command('git', ['status', '--porcelain']));
  mailbox = await createHumanMailCapture([recipient]);
  const callbackServer = http.createServer(async (request, response) => {
    const proof = { requestReceived: true, flowBound: false, codePresent: false, issuerError: false, exchangeStatus: null,
      idSignatureVerified: false, nonceMatched: false, verifiedEmail: false, subjectPresent: false, accessTokenPresent: false,
      accessSignatureVerified: false, accessSubjectMatched: false, accessClientMatched: false, accepted: false };
    boundedNote(report.callbackDiagnostics, proof, 16);
    try {
      const url = new URL(request.url, callback.origin), state = url.searchParams.get('state'), flow = pending.get(state);
      proof.flowBound = url.pathname === '/callback' && Boolean(flow && flow.expiresAt > Date.now());
      proof.codePresent = Boolean(url.searchParams.get('code')); proof.issuerError = url.searchParams.has('error');
      if (url.pathname !== '/callback' || !flow || flow.expiresAt <= Date.now() || !url.searchParams.get('code') || url.searchParams.has('error')) {
        response.writeHead(403); response.end('Sign-in refused'); return;
      }
      pending.delete(state);
      const exchanged = await fetch(`${issuer}/protocol/openid-connect/token`, { method: 'POST', redirect: 'error',
        body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, redirect_uri: callback.origin + '/callback',
          code: url.searchParams.get('code'), code_verifier: flow.verifier }), signal: AbortSignal.timeout(8000) });
      proof.exchangeStatus = exchanged.status;
      assert.equal(exchanged.status, 200); const tokens = await exchanged.json();
      const keys = createRemoteJWKSet(new URL(`${issuer}/protocol/openid-connect/certs`));
      const { payload } = await jwtVerify(tokens.id_token, keys,
        { issuer, audience: clientId, algorithms: ['RS256'], requiredClaims: ['iss', 'sub', 'iat', 'exp'] });
      proof.idSignatureVerified = true; proof.nonceMatched = payload.nonce === flow.nonce; proof.verifiedEmail = payload.email_verified === true;
      proof.subjectPresent = typeof payload.sub === 'string'; proof.accessTokenPresent = typeof tokens.access_token === 'string';
      assert.equal(payload.nonce, flow.nonce); assert.equal(payload.email_verified, true);
      assert.equal(typeof payload.sub, 'string'); assert.equal(typeof tokens.access_token, 'string');
      const access = (await jwtVerify(tokens.access_token, keys,
        { issuer, algorithms: ['RS256'], requiredClaims: ['iss', 'sub', 'iat', 'exp'] })).payload;
      proof.accessSignatureVerified = true; proof.accessSubjectMatched = access.sub === payload.sub; proof.accessClientMatched = access.azp === clientId;
      assert(proof.accessSubjectMatched && proof.accessClientMatched, 'Native recovery access subject/client binding failed');
      results.set(state, { subject: payload.sub, verified: true, accessToken: tokens.access_token });
      proof.accepted = true;
      response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }); response.end('<h1>Sign-in complete</h1>');
    } catch { response.writeHead(403); response.end('Sign-in refused'); }
  });
  await new Promise(resolveListen => callbackServer.listen(0, '127.0.0.1', resolveListen));
  callback = { origin: `http://127.0.0.1:${callbackServer.address().port}`, server: callbackServer };
  base = `http://127.0.0.1:${await port()}`; issuer = `${base}/realms/${realm}`;
  phase = 'engine_start';
  container = await docker(['create', '--name', realm, '--label', `accesslobby.human-fixture=${tag}`, '--network', 'host', '--memory', '1536m',
    '-e', 'KC_BOOTSTRAP_ADMIN_USERNAME=al-human-fixture-admin', '-e', 'KC_BOOTSTRAP_ADMIN_PASSWORD', imageId,
    'start-dev', '--http-host=127.0.0.1', `--http-port=${new URL(base).port}`]);
  assert.match(container, /^[a-f0-9]{64}$/); await docker(['start', container]);
  for (let attempt = 0; attempt < 90; attempt++) {
    try { await getAdminToken(); break; } catch {}
    if (attempt === 89) throw new Error('fixture_engine_not_ready');
    await new Promise(resolveWait => setTimeout(resolveWait, 500));
  }
  const versionResponse = await fetch(`${base}/admin/serverinfo`, { redirect: 'error',
    headers: { authorization: `Bearer ${await getAdminToken()}` }, signal: AbortSignal.timeout(8000) });
  assert.equal(versionResponse.status, 200, 'Disposable engine version readback failed');
  const engineVersion = (await versionResponse.json()).systemInfo?.version;
  assert.equal(engineVersion, '26.8.4', 'Unexpected native recovery engine version');
  report.engineVersion = engineVersion;
  phase = 'owned_realm';
  await admin('', { method: 'POST', body: JSON.stringify({ realm, enabled: true, sslRequired: 'none', loginTheme: 'accesslobby',
    registrationAllowed: true, verifyEmail: true, resetPasswordAllowed: true, duplicateEmailsAllowed: false, bruteForceProtected: true,
    accessTokenLifespan: 300, actionTokenGeneratedByUserLifespan: 180,
    smtpServer: { host: mailbox.host, port: String(mailbox.port), from: 'fixture@example.test', auth: 'false', ssl: 'false', starttls: 'false' },
    clients: [{ clientId, name: appName, enabled: true, protocol: 'openid-connect', publicClient: true, standardFlowEnabled: true,
      implicitFlowEnabled: false, directAccessGrantsEnabled: false, serviceAccountsEnabled: false,
      redirectUris: [callback.origin + '/callback'], webOrigins: [callback.origin],
      defaultClientScopes: ['basic', 'profile', 'email'], attributes: { 'pkce.code.challenge.method': 'S256' } }] }) });
  // Run the real deployment job against this real engine: it stores the app names that emails use.
  phase = 'owned_realm_reconciliation';
  await docker(['cp', 'infra/keycloak/reconcile-realm.sh', `${container}:/tmp/reconcile-realm.sh`]);
  const reconciled = await command('docker', ['exec', '-e', 'IAM_ADMIN_USERNAME=al-human-fixture-admin', '-e', `IAM_INTERNAL_URL=${base}`,
    '-e', `IAM_REALM=${realm}`, '-e', 'PUBLIC_REGISTRATION_ENABLED=true', '-e', 'IAM_VERIFY_EMAIL=true', '-e', 'IAM_RESET_PASSWORD_ENABLED=true',
    '-e', 'IAM_ACCESS_TOKEN_LIFESPAN=300', container, '/bin/bash', '-c',
    'IAM_ADMIN_PASSWORD="$KC_BOOTSTRAP_ADMIN_PASSWORD" exec /bin/bash /tmp/reconcile-realm.sh'], 180000);
  assert(reconciled.includes('App names available to emails: 1'), 'Reconciliation did not store the app name');
  const reconciledRealm = await (await admin(`/${realm}`)).json();
  assert.equal(reconciledRealm.attributes?.['actionTokenGeneratedByUserLifespan.verify-email'], '1800');
  report.checks.reconciliationAcceptedByNativeEngine = true;
  browser = await chromium.launch({ headless: true, executablePath: process.env.AL_HUMAN_CHROMIUM || undefined });
  phase = 'registration_signup_open';
  const signup = await page(), signupState = await start(signup, 'create');
  await diagnose(phase, signup);
  phase = 'registration_signup_form'; await signup.locator('#kc-register-form').waitFor({ state: 'visible' });
  await diagnose('registration_signup_before_fields', signup);
  phase = 'registration_app_branding';
  assert.equal(await signup.locator('#kc-page-title').innerText(), `Create an account to use ${appName}`);
  assert.equal(await signup.locator('#al-app-name').innerText(), appName);
  await signup.locator('#kc-header').screenshot({ path: join(output, 'app-header.png') });
  phase = 'registration_signup_fields';
  // This realm verifies the address first, so the engine asks for the password after the emailed link.
  for (const [field, value] of Object.entries({ email: recipient, firstName: 'Human Fixture' })) {
    await signup.locator(`#kc-register-form [name="${field}"]`).fill(value);
  }
  for (const field of ['username', 'lastName', 'password', 'password-confirm'])
    assert.equal(await signup.locator(`#kc-register-form [name="${field}"]`).filter({ visible: true }).count(), 0, `Sign-up still asks for ${field}`);
  await diagnose('registration_signup_after_fields', signup);
  phase = 'registration_signup_submission'; await clickNavigation(signup, registerSubmit); await diagnose(phase, signup);
  phase = 'registration_verification_screen';
  await signup.getByRole('heading', { name: 'Verify your email', exact: true }).waitFor();
  await diagnose(phase, signup);
  phase = 'registration_unverified_person_readback';
  const users = await (await admin(`/${realm}/users?${new URLSearchParams({ username, exact: 'true' })}`)).json();
  assert.equal(users.length, 1); const userId = users[0].id;
  assert.equal(users[0].emailVerified, false); assert.equal(results.has(signupState), false);
  const beforeVerification = await registrationMetadata(userId, 'registration_before_mail_metadata');
  assert.equal(beforeVerification.emailVerified, false);
  phase = 'registration_verification_mail_delivery';
  const verificationMessage = await mailbox.waitFor(recipient);
  boundedNote(report.browserDiagnostics, { stage: phase, messageCaptured: true });
  phase = 'registration_verification_mail_branding';
  assertAppMail(verificationMessage.raw, 'Verify your email to continue', `to continue to ${appName}.`);
  report.checks.verificationMailAndPagesNameTheApp = true;
  phase = 'registration_verification_action_extract';
  const verification = humanActionLink(verificationMessage.raw, issuer);
  boundedNote(report.browserDiagnostics, { stage: phase, ownedActionExtracted: true });
  phase = 'registration_verification_action_open';
  remember(signup, await signup.goto(verification, { waitUntil: 'domcontentloaded' })); await diagnose(phase, signup);
  await nativeActionConfirmation(signup, 'registration_verification');
  phase = 'registration_after_mail_metadata'; const afterVerification = await registrationMetadata(userId, phase);
  assert(afterVerification.emailVerified && !afterVerification.verifyEmailRequired && !afterVerification.otherRequiredActionPresent,
    'Native email proof or required actions are not in the expected state');
  phase = 'registration_verification_continuation_state';
  if (await signup.locator('#kc-passwd-update-form').count()) await completeRegistrationPassword(signup, signupState, afterVerification);
  else assert(results.has(signupState), 'Native verification did not reach the original callback or expected password action');
  phase = 'registration_verified_callback'; const subject = await signedIn(signup, signupState);
  await diagnose(phase, signup);
  phase = 'registration_verified_person_readback';
  const completedRegistration = await registrationMetadata(userId, phase);
  assert(completedRegistration.emailVerified && completedRegistration.passwordCredentialPresent && !completedRegistration.updatePasswordRequired &&
    !completedRegistration.verifyEmailRequired && !completedRegistration.otherRequiredActionPresent, 'Native registration is not complete');
  assert.equal(subject, userId, 'Native registration changed the fixture identity');
  phase = 'registration_fresh_login'; assert.equal(await login(await page(), password), subject);
  report.checks.nativeRegistrationRequiresMailProofAndContinues = true;
  report.checks.nativeRegistrationPasswordAndFreshLoginContinuity = true;

  phase = 'reset_request_enumeration';
  const recovery = await page(), beforeReset = await reset(recovery);
  phase = 'reset_request_mail_delivery';
  const resetMessage = await mailbox.waitFor(recipient, beforeReset);
  assertAppMail(resetMessage.raw, 'Reset your password', `to get back into ${appName}.`);
  report.checks.resetMailNamesTheApp = true;
  const resetLink = humanActionLink(resetMessage.raw, issuer);
  boundedNote(report.browserDiagnostics, { stage: phase, ownedActionExtracted: true });
  phase = 'reset_request_unknown_account';
  const unknown = await page(), beforeUnknown = await reset(unknown, 'al-human-absent-' + randomUUID());
  assert.equal(mailbox.count(), beforeUnknown); report.checks.knownAndUnknownResetAcknowledgementIsNeutral = true;
  phase = 'wrong_reset_link';
  const wrong = new URL(resetLink); const key = wrong.searchParams.get('key');
  wrong.searchParams.set('key', (key[0] === 'A' ? 'B' : 'A') + key.slice(1)); await refused(wrong.href, 'invalid');
  report.checks.invalidActionTokenCannotChangePassword = true;
  phase = 'native_reset_and_reentry';
  await updatePassword(recovery, resetLink, nextPassword);
  const fresh = await page(); assert.equal(await login(fresh, nextPassword), subject);
  await login(await page(), password, false); report.checks.nativeResetChangesPasswordAndFreshLoginKeepsSubject = true;
  phase = 'reset_replay'; await refused(resetLink); report.checks.successfulResetLinkCannotBeReplayed = true;

  phase = 'expired_reset_ttl_configure';
  await admin(`/${realm}`, { method: 'PUT', body: JSON.stringify({ actionTokenGeneratedByUserLifespan: 3 }) });
  phase = 'expired_reset_ttl_readback';
  const shortPolicy = await (await admin(`/${realm}`)).json();
  const resetOverride = shortPolicy.attributes?.['actionTokenGeneratedByUserLifespan.reset-credentials'];
  const shortFacts = { stage: phase, defaultActionTtlIsThree: shortPolicy.actionTokenGeneratedByUserLifespan === 3,
    resetOverrideAbsentOrThree: resetOverride === undefined || resetOverride === '3', accessTtlUnchanged: shortPolicy.accessTokenLifespan === 300,
    verificationRequired: shortPolicy.verifyEmail === true, resetAllowed: shortPolicy.resetPasswordAllowed === true };
  boundedNote(report.browserDiagnostics, shortFacts); assert(Object.values(shortFacts).slice(1).every(value => value === true), 'Native short-action policy readback differed');
  phase = 'expired_reset_public_jwks_prewarm';
  const publicKeys = createRemoteJWKSet(new URL(`${issuer}/protocol/openid-connect/certs`), { timeoutDuration: 5000 });
  await publicKeys.reload();
  boundedNote(report.browserDiagnostics, { stage: phase, actualIssuerJwksReady: true, publicJwksIsActionAuthority: false });
  const clientRows = await (await admin(`/${realm}/clients?${new URLSearchParams({ clientId })}`)).json();
  assert(clientRows.length === 1 && clientRows[0].clientId === clientId, 'Expected the owned action client');
  const nativeAuthority = await page(); assert((await nativeAuthority.context().cookies()).length === 0, 'Native action authority requires a fresh cookie-free context');
  let probePostObserved = false;
  nativeAuthority.on('request', request => { if (request.method() !== 'GET') probePostObserved = true; });
  phase = 'expired_reset';
  const expiring = await page(), after = await reset(expiring);
  phase = 'expired_reset_mail_delivery'; const shortMessage = await mailbox.waitFor(recipient, after);
  boundedNote(report.browserDiagnostics, { stage: phase, messageCaptured: true });
  phase = 'expired_reset_action_extract'; const expired = humanActionLink(shortMessage.raw, issuer);
  phase = 'expired_reset_native_signature_and_time_validation';
  const actionResponse = remember(nativeAuthority, await nativeAuthority.goto(expired, { waitUntil: 'domcontentloaded' }));
  const authority = await nativeValidatedHumanActionPayload(nativeAuthority, actionResponse, expired, issuer,
    { ...expiryBinding, userId, clientId, clientUuid: clientRows[0].id });
  assert(!probePostObserved, 'Native acceptance probe must not submit a password or finish required actions');
  phase = 'expired_reset_verified_claims_validation';
  const deadline = await verifiedHumanActionDeadline(expired, issuer, async token => {
    assert(token === new URL(expired).searchParams.get('key'), 'Native authority did not validate these same action bytes'); return authority;
  });
  boundedNote(report.browserDiagnostics, { stage: phase, nativeEngineAuthority: true, originalUserClientSessionBound: true,
    activeBeforeDeadline: true, noPasswordSubmission: true, actionNotCompleted: true });
  report.checks.nativeHs512ActionDeadlineValidatedByEngine = true;
  await nativeAuthority.context().close(); assert(!probePostObserved, 'Native acceptance probe unexpectedly submitted');
  phase = 'expired_reset_verified_deadline_wait';
  await new Promise(resolveWait => setTimeout(resolveWait, humanExpiryDelayMs(deadline)));
  assert(Date.now() >= deadline * 1000 + 1000, 'Native expiry was tested before the verified deadline');
  phase = 'expired_reset_native_expiry_refusal';
  await refused(expired, 'expired');
  report.checks.verifiedShortResetActionExpiresNatively = true;
  await admin(`/${realm}`, { method: 'PUT', body: JSON.stringify({ actionTokenGeneratedByUserLifespan: 180, resetPasswordAllowed: false, registrationAllowed: false }) });
  assert.equal(await login(await page(), nextPassword), subject); report.checks.expiredLinkRefusedAndFreshLoginRecovers = true;

  phase = 'protected_pilot_action_email';
  const pilot = await page(); await start(pilot);
  await assertNativeLoginPage(pilot, nativeResponses.get(pilot), issuer, { resetClosed: true });
  const closedSignup = await page(); await start(closedSignup, 'create');
  await assertNativeRegistrationClosed(closedSignup, nativeResponses.get(closedSignup), issuer);
  report.checks.disabledRegistrationAndPublicResetStayClosed = true;
  // Authenticate this control last; never mistake an expired bearer for a
  // current ordinary user's administrative denial.
  const ordinary = await page(), ordinaryState = await start(ordinary);
  await ordinary.locator('#username').fill(username); await ordinary.locator('#password').fill(nextPassword);
  phase = 'protected_pilot_ordinary_callback';
  await clickNavigation(ordinary, '#kc-login'); await diagnose(phase, ordinary); assert.equal(await signedIn(ordinary, ordinaryState), subject);
  const beforeDenied = mailbox.count();
  // Keycloak26.8.4 requires its native kc-admin-api scope AND Admin API
  // audience. This ordinary application token has neither; its first refusal
  // is therefore401 before the separate administrative-role permission check.
  const ordinaryClaims = (await jwtVerify(results.get(ordinaryState).accessToken,
    createRemoteJWKSet(new URL(`${issuer}/protocol/openid-connect/certs`)),
    { issuer, algorithms: ['RS256'], requiredClaims: ['iss', 'sub', 'iat', 'exp'] })).payload;
  assert.equal(ordinaryClaims.sub, subject);
  assert(Number.isSafeInteger(ordinaryClaims.exp) && ordinaryClaims.exp > Math.floor(Date.now() / 1000) + 60);
  assert(!String(ordinaryClaims.scope ?? '').split(' ').includes('kc-admin-api'));
  assert(![ordinaryClaims.aud].flat().includes(`${base}/admin/realms/${realm}`));
  const deniedAction = await fetch(`${base}/admin/realms/${realm}/users/${userId}/execute-actions-email`, {
    method: 'PUT', headers: { authorization: `Bearer ${results.get(ordinaryState).accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(['UPDATE_PASSWORD']), redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  assert.equal(deniedAction.status, 401); assert.equal(mailbox.count(), beforeDenied);
  await deniedAction.body?.cancel();
  report.checks.ordinarySessionCannotIssueProtectedRecoveryEmail = true;
  const pilotStart = mailbox.count();
  await admin(`/${realm}/users/${userId}/execute-actions-email?${new URLSearchParams({ client_id: clientId,
    redirect_uri: callback.origin + '/callback', lifespan: '180' })}`, { method: 'PUT', body: JSON.stringify(['UPDATE_PASSWORD']) });
  const pilotLink = humanActionLink((await mailbox.waitFor(recipient, pilotStart)).raw, issuer);
  await updatePassword(pilot, pilotLink, pilotPassword); await refused(pilotLink);
  assert.equal(await login(await page(), pilotPassword), subject);
  report.checks.privateActionEmailWorksWithPublicResetDisabled = true;
  phase = 'native_starttls_downgrade_refusal';
  // The deliberately hostile owned SMTP peer offers authentication but omits
  // STARTTLS. The engine must stop before credentials or mail are transmitted.
  // Dummy fixture credentials and command verbs never become public evidence.
  tlsRefusalMailbox = await createHumanMailCapture([recipient], { advertiseAuth: true });
  const originalSmtp = (await (await admin(`/${realm}`)).json()).smtpServer;
  assert.equal(originalSmtp.auth, 'false');
  try {
    await admin(`/${realm}`, { method: 'PUT', body: JSON.stringify({ smtpServer: { host: tlsRefusalMailbox.host,
      port: String(tlsRefusalMailbox.port), from: 'fixture@example.test', auth: 'true', ssl: 'false', starttls: 'true',
      user: 'owned-fixture', password: randomBytes(32).toString('hex') } }) });
    const refusedSend = await fetch(`${base}/admin/realms/${realm}/users/${userId}/execute-actions-email`, {
      method: 'PUT', headers: { authorization: `Bearer ${await getAdminToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify(['UPDATE_PASSWORD']), redirect: 'error', signal: AbortSignal.timeout(8000) });
    assert.equal(refusedSend.status, 500); await refusedSend.body?.cancel();
    const counts = tlsRefusalMailbox.commandCounts();
    assert(counts.connections >= 1 && counts.greetings >= 1, 'Owned SMTP peer was not contacted');
    assert.equal(counts.auth, 0); assert.equal(counts.mail, 0); assert.equal(counts.data, 0);
    assert.equal(tlsRefusalMailbox.count(), 0);
    report.smtpStarttlsRefusalEvidence = { nativeSendStatus: 500, peerAdvertisedAuthWithoutStarttls: true,
      contactedOwnedPeer: true, noAuthenticationAttempt: true, noMailOrDataAttempt: true, noMessageCaptured: true };
  } finally {
    await admin(`/${realm}`, { method: 'PUT', body: JSON.stringify({ smtpServer: originalSmtp }) });
  }
  report.checks.configuredStarttlsRejectsDowngradeBeforeAuthenticationOrMail = true;
  phase = 'final_policy_and_browser_readback';
  const current = await (await admin(`/${realm}`)).json();
  const finalFacts = { stage: phase, accessTtlUnchanged: current.accessTokenLifespan === 300,
    verificationRetained: current.verifyEmail === true, duplicateEmailRefusalRetained: current.duplicateEmailsAllowed === false,
    browserRuntimeErrorFree: runtimeErrors === 0 };
  boundedNote(report.browserDiagnostics, finalFacts);
  assert(Object.values(finalFacts).slice(1).every(value => value === true), 'Native final policy or browser state changed');
  report.checks.verificationAndTokenPolicyRetained = true;
  report.passed = true;
} catch (error) {
  await diagnose('failure_snapshot');
  report.failure = { phase, category: safeFailureCategory(error) };
  process.exitCode = 1;
} finally {
  for (const context of contexts) await context.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (container) {
    try {
      assert.equal(await docker(['inspect', '--format', '{{index .Config.Labels "accesslobby.human-fixture"}}', container]), tag);
      await docker(['rm', '--force', '--volumes', container]); report.cleanup = 'owned_engine_removed';
    } catch { report.cleanup = 'failed'; report.passed = false; process.exitCode = 1; }
  }
  await mailbox?.close();
  await tlsRefusalMailbox?.close();
  if (callback) await new Promise(resolveClose => callback.server.close(resolveClose));
  pending.clear(); results.clear(); report.finishedAt = new Date().toISOString();
  await mkdir(output, { recursive: true }); await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
console.info(report.passed ? 'IAM_HUMAN_RECOVERY_NATIVE_PASS' : `IAM_HUMAN_RECOVERY_NATIVE_FAIL:${report.failure?.phase ?? 'cleanup'}`);
