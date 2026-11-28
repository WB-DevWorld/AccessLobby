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
  assertNativeResetAcknowledgement, humanExpiryDelayMs, verifiedHumanActionDeadline } from './iam-human-native-assertions.mjs';

const execute = promisify(execFile), repository = resolve(new URL('../..', import.meta.url).pathname);
const require = createRequire(import.meta.url);
const { createRemoteJWKSet, jwtVerify } = await import(pathToFileURL(require.resolve('jose', { paths: [join(repository, 'apps/web')] })).href);
const tag = randomUUID(), realm = `al-human-${tag}`, clientId = 'accesslobby-human-fixture';
const username = `al-human-${tag}`, recipient = `${username}@example.test`;
const password = 'Human1!' + randomBytes(20).toString('hex'), nextPassword = 'Human2!' + randomBytes(20).toString('hex');
const pilotPassword = 'Human3!' + randomBytes(20).toString('hex');
const adminPassword = randomBytes(32).toString('hex');
const childEnv = { ...process.env, KC_BOOTSTRAP_ADMIN_PASSWORD: adminPassword };
const output = resolve(process.env.IAM_HUMAN_OUTPUT ?? 'artifacts/iam-human-recovery');
const report = { contract: 'accesslobby.iam-human-recovery-native.v1', disposable: true, scope: 'isolated_iam_only',
  deployedMailProviderTested: false, protectedPilotRecoveryTested: false, stagingQualified: false, productionQualified: false,
  startedAt: new Date().toISOString(), checks: {}, passed: false };
let phase = 'prerequisites', container, base, issuer, adminToken, adminTokenUntil = 0, mailbox, callback, browser;
const contexts = [], pending = new Map(), results = new Map(), nativeResponses = new WeakMap();
let runtimeErrors = 0;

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
async function page() {
  const context = await browser.newContext(); contexts.push(context);
  const tab = await context.newPage(); tab.setDefaultTimeout(15000); tab.on('pageerror', () => { runtimeErrors++; }); return tab;
}
async function start(tab, prompt = 'login') {
  const verifier = randomBytes(32).toString('base64url'), state = randomBytes(32).toString('base64url'), nonce = randomBytes(32).toString('base64url');
  pending.set(state, { verifier, nonce, expiresAt: Date.now() + 300000 });
  const url = new URL(`${issuer}/protocol/openid-connect/auth`);
  for (const [key, value] of Object.entries({ client_id: clientId, redirect_uri: callback.origin + '/callback', response_type: 'code',
    scope: 'openid profile email', prompt, state, nonce, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url') })) url.searchParams.set(key, value);
  nativeResponses.set(tab, await tab.goto(url.href, { waitUntil: 'domcontentloaded' })); return state;
}
async function signedIn(tab, state) {
  await tab.getByRole('heading', { name: 'Sign-in complete', exact: true }).waitFor();
  const result = results.get(state); assert(result && result.verified, 'Native verified callback did not complete'); return result.subject;
}
async function login(tab, secret, succeeds = true) {
  const state = await start(tab); await tab.locator('#username').fill(username); await tab.locator('#password').fill(secret);
  const [response] = await Promise.all([tab.waitForNavigation({ waitUntil: 'domcontentloaded' }), tab.locator('#kc-login').click()]);
  if (succeeds) return signedIn(tab, state);
  await assertNativeCredentialRefusal(tab, response, issuer);
  assert.equal(results.has(state), false); return null;
}
async function reset(tab, name = username) {
  await start(tab); await tab.getByRole('link', { name: 'Forgot your password?', exact: true }).click();
  await tab.locator('#kc-reset-password-form #username').fill(name);
  const after = mailbox.count();
  const [response] = await Promise.all([tab.waitForNavigation({ waitUntil: 'domcontentloaded' }), tab.locator('#kc-reset-password-form input[type="submit"]').click()]);
  await assertNativeResetAcknowledgement(tab, response, issuer);
  return after;
}
async function updatePassword(tab, link, secret) {
  await tab.goto(link, { waitUntil: 'domcontentloaded' });
  // execute-actions email may require deliberate confirmation before its action.
  if (await tab.locator('#kc-proceed-link').count()) await tab.locator('#kc-proceed-link').click();
  await tab.locator('#kc-passwd-update-form').waitFor();
  await tab.locator('#password-new').fill(secret); await tab.locator('#password-confirm').fill(secret);
  await tab.locator('#kc-passwd-update-form input[type="submit"]').click();
  await tab.waitForLoadState('domcontentloaded');
  assert.equal(await tab.locator('#kc-passwd-update-form').count(), 0, 'Native password action did not complete');
}
async function refused(link, reason = 'replayed') {
  const tab = await page(), response = await tab.goto(link, { waitUntil: 'domcontentloaded' });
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
    try {
      const url = new URL(request.url, callback.origin), state = url.searchParams.get('state'), flow = pending.get(state);
      if (url.pathname !== '/callback' || !flow || flow.expiresAt <= Date.now() || !url.searchParams.get('code') || url.searchParams.has('error')) {
        response.writeHead(403); response.end('Sign-in refused'); return;
      }
      pending.delete(state);
      const exchanged = await fetch(`${issuer}/protocol/openid-connect/token`, { method: 'POST', redirect: 'error',
        body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, redirect_uri: callback.origin + '/callback',
          code: url.searchParams.get('code'), code_verifier: flow.verifier }), signal: AbortSignal.timeout(8000) });
      assert.equal(exchanged.status, 200); const tokens = await exchanged.json();
      const { payload } = await jwtVerify(tokens.id_token, createRemoteJWKSet(new URL(`${issuer}/protocol/openid-connect/certs`)),
        { issuer, audience: clientId, algorithms: ['RS256'] });
      assert.equal(payload.nonce, flow.nonce); assert.equal(payload.email_verified, true);
      assert.equal(typeof payload.sub, 'string'); assert.equal(typeof tokens.access_token, 'string');
      results.set(state, { subject: payload.sub, verified: true, accessToken: tokens.access_token });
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
  assert.equal(engineVersion, '26.7.4', 'Unexpected native recovery engine version');
  report.engineVersion = engineVersion;
  phase = 'owned_realm';
  await admin('', { method: 'POST', body: JSON.stringify({ realm, enabled: true, sslRequired: 'none', loginTheme: 'accesslobby',
    registrationAllowed: true, verifyEmail: true, resetPasswordAllowed: true, duplicateEmailsAllowed: false, bruteForceProtected: true,
    accessTokenLifespan: 300, actionTokenGeneratedByUserLifespan: 180,
    smtpServer: { host: mailbox.host, port: String(mailbox.port), from: 'fixture@example.test', auth: 'false', ssl: 'false', starttls: 'false' },
    clients: [{ clientId, enabled: true, protocol: 'openid-connect', publicClient: true, standardFlowEnabled: true,
      implicitFlowEnabled: false, directAccessGrantsEnabled: false, serviceAccountsEnabled: false,
      redirectUris: [callback.origin + '/callback'], webOrigins: [callback.origin],
      defaultClientScopes: ['profile', 'email'], attributes: { 'pkce.code.challenge.method': 'S256' } }] }) });
  browser = await chromium.launch({ headless: true, executablePath: process.env.AL_HUMAN_CHROMIUM || undefined });
  phase = 'registration_verification_continuation';
  const signup = await page(), signupState = await start(signup, 'create');
  for (const [field, value] of Object.entries({ username, email: recipient, firstName: 'Human', lastName: 'Fixture', password, 'password-confirm': password })) {
    const input = signup.locator(`#kc-register-form [name="${field}"]`); if (await input.count()) await input.fill(value);
  }
  await signup.locator('#kc-register-form input[type="submit"]').click();
  await signup.getByRole('heading', { name: 'Verify your email', exact: true }).waitFor();
  const users = await (await admin(`/${realm}/users?${new URLSearchParams({ username, exact: 'true' })}`)).json();
  assert.equal(users.length, 1); const userId = users[0].id;
  assert.equal(users[0].emailVerified, false); assert.equal(results.has(signupState), false);
  const verification = humanActionLink((await mailbox.waitFor(recipient)).raw, issuer);
  await signup.goto(verification, { waitUntil: 'domcontentloaded' }); const subject = await signedIn(signup, signupState);
  assert.equal((await (await admin(`/${realm}/users/${userId}`)).json()).emailVerified, true);
  report.checks.nativeRegistrationRequiresMailProofAndContinues = true;

  phase = 'reset_request_enumeration';
  const recovery = await page(), beforeReset = await reset(recovery);
  const resetLink = humanActionLink((await mailbox.waitFor(recipient, beforeReset)).raw, issuer);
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

  phase = 'expired_reset';
  await admin(`/${realm}`, { method: 'PUT', body: JSON.stringify({ actionTokenGeneratedByUserLifespan: 3 }) });
  const expiring = await page(), after = await reset(expiring);
  const expired = humanActionLink((await mailbox.waitFor(recipient, after)).raw, issuer);
  const actionKeys = createRemoteJWKSet(new URL(`${issuer}/protocol/openid-connect/certs`));
  const deadline = await verifiedHumanActionDeadline(expired, issuer, token => jwtVerify(token, actionKeys, { issuer, algorithms: ['RS256'] }));
  await new Promise(resolveWait => setTimeout(resolveWait, humanExpiryDelayMs(deadline)));
  assert(Date.now() >= deadline * 1000 + 1000, 'Native expiry was tested before the verified deadline');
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
  await ordinary.locator('#kc-login').click(); assert.equal(await signedIn(ordinary, ordinaryState), subject);
  const beforeDenied = mailbox.count();
  const deniedAction = await fetch(`${base}/admin/realms/${realm}/users/${userId}/execute-actions-email`, {
    method: 'PUT', headers: { authorization: `Bearer ${results.get(ordinaryState).accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(['UPDATE_PASSWORD']), redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  assert.equal(deniedAction.status, 403); assert.equal(mailbox.count(), beforeDenied);
  await deniedAction.body?.cancel();
  report.checks.ordinarySessionCannotIssueProtectedRecoveryEmail = true;
  const pilotStart = mailbox.count();
  await admin(`/${realm}/users/${userId}/execute-actions-email?${new URLSearchParams({ client_id: clientId,
    redirect_uri: callback.origin + '/callback', lifespan: '180' })}`, { method: 'PUT', body: JSON.stringify(['UPDATE_PASSWORD']) });
  const pilotLink = humanActionLink((await mailbox.waitFor(recipient, pilotStart)).raw, issuer);
  await updatePassword(pilot, pilotLink, pilotPassword); await refused(pilotLink);
  assert.equal(await login(await page(), pilotPassword), subject);
  report.checks.privateActionEmailWorksWithPublicResetDisabled = true;
  const current = await (await admin(`/${realm}`)).json();
  assert.equal(current.accessTokenLifespan, 300); assert.equal(current.verifyEmail, true); assert.equal(current.duplicateEmailsAllowed, false);
  assert.equal(runtimeErrors, 0); report.checks.verificationAndTokenPolicyRetained = true;
  report.passed = true;
} catch (error) {
  report.failure = { phase, category: ['AssertionError', 'TimeoutError'].includes(error?.name) ? error.name : 'fixture_failure' };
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
  if (callback) await new Promise(resolveClose => callback.server.close(resolveClose));
  pending.clear(); results.clear(); report.finishedAt = new Date().toISOString();
  await mkdir(output, { recursive: true }); await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
console.info(report.passed ? 'IAM_HUMAN_RECOVERY_NATIVE_PASS' : `IAM_HUMAN_RECOVERY_NATIVE_FAIL:${report.failure?.phase ?? 'cleanup'}`);
