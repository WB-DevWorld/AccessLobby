#!/usr/bin/env node
// Optional two-step sign-in and passkeys against a disposable, reconciled IAM.
//
// Proves with the engine's own pages and signed tokens that:
// - a person without a second step signs in with a password only;
// - a person who set up an authenticator app (kc_action=CONFIGURE_TOTP) is
//   asked for a code, and a wrong code is refused;
// - a passkey (kc_action=webauthn-register-passwordless, Chromium virtual
//   authenticator) signs that person in without a password or a second step;
// - recovery codes can be created, and delete_credential removes a credential
//   of the signed-in person only;
// - the person's own access token can read their credential types from the
//   engine's account API, which the AccessLobby security page uses;
// - the setup, code, passkey and removal pages carry the AccessLobby theme.
//
// CI only (or IAM_SIGN_IN_SMOKE_LOCAL=1 against a disposable local engine).
// It creates disposable people and never prints passwords, codes, secrets,
// tokens or action links. Writes a sanitized report and screenshots.
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { chromium } from 'playwright';

if (process.env.CI !== 'true' && process.env.IAM_SIGN_IN_SMOKE_LOCAL !== '1') {
  throw new Error('Run against a disposable engine only: set CI=true or IAM_SIGN_IN_SMOKE_LOCAL=1');
}
const base = process.env.IAM_SIGN_IN_SMOKE_BASE ?? 'http://localhost:8080';
const realm = process.env.IAM_SIGN_IN_SMOKE_REALM ?? 'accesslobby-first-party';
const adminUser = process.env.IAM_SIGN_IN_SMOKE_ADMIN_USERNAME;
const adminPassword = process.env.IAM_SIGN_IN_SMOKE_ADMIN_PASSWORD;
const output = process.env.IAM_SIGN_IN_SMOKE_OUTPUT ?? 'artifacts/iam-sign-in-methods';
if (!adminUser || !adminPassword) throw new Error('Disposable engine administrator required');
const baseUrl = new URL(base);
if (!['localhost', '127.0.0.1'].includes(baseUrl.hostname)) throw new Error('Loopback engine only');
// WebAuthn needs a domain RP ID; the engine derives it from this host name.
if (baseUrl.hostname !== 'localhost') throw new Error('Use http://localhost so the passkey RP ID is valid');

const issuer = `${base}/realms/${realm}`;
const clientId = 'accesslobby-web';
const redirectUri = 'http://localhost:3000/auth/callback';
const tag = randomBytes(4).toString('hex');
const report = { contract: 'accesslobby.iam-sign-in-methods.v1', engine: base, realm, passed: false, checks: [], pages: [] };
const people = [];
let browser, callbackServer, awaitingCallback = null;

const b64url = bytes => Buffer.from(bytes).toString('base64url');
const check = (name, details = {}) => { report.checks.push({ name, passed: true, ...details }); console.info(`ok - ${name}`); };

async function adminToken() {
  const response = await fetch(`${base}/realms/master/protocol/openid-connect/token`, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: adminUser, password: adminPassword }),
  });
  assert.equal(response.status, 200, 'administrator token');
  return (await response.json()).access_token;
}
async function admin(path, init = {}) {
  const response = await fetch(`${base}/admin/realms/${realm}${path}`, {
    ...init, headers: { authorization: `Bearer ${await adminToken()}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  if (!response.ok) throw new Error(`admin ${init.method ?? 'GET'} ${path.split('/')[1]} returned ${response.status}`);
  return response.status === 204 || response.status === 201 ? response : response.json();
}
async function createPerson(name) {
  const username = `al-sign-in-${name}-${tag}`;
  const password = b64url(randomBytes(18));
  await admin('/users', { method: 'POST', body: JSON.stringify({ username, enabled: true, email: `${username}@example.test`,
    emailVerified: true, firstName: 'Smoke', lastName: name, credentials: [{ type: 'password', value: password, temporary: false }] }) });
  const [user] = await admin(`/users?exact=true&username=${encodeURIComponent(username)}`);
  const person = { name, username, password, id: user.id };
  people.push(person);
  return person;
}
const credentialsOf = async person => admin(`/users/${person.id}/credentials`);

/** RFC 6238 TOTP with the realm's reconciled policy (HmacSHA1, 6 digits, 30 seconds). */
function totp(secretBase32, offsetSteps = 0) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of secretBase32.replace(/[\s=]/g, '').toUpperCase()) bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30) + offsetSteps));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1] & 0xf;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** One OIDC Code + PKCE request; the callback is intercepted, never served. */
async function start(page, { action, prompt } = {}) {
  const verifier = b64url(randomBytes(32)), state = b64url(randomBytes(16)), nonce = b64url(randomBytes(16));
  const url = new URL(`${issuer}/protocol/openid-connect/auth`);
  for (const [name, value] of Object.entries({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid profile email',
    state, nonce, code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256' })) url.searchParams.set(name, value);
  if (action) url.searchParams.set('kc_action', action);
  if (prompt) url.searchParams.set('prompt', prompt);
  const callback = new Promise(resolve => { awaitingCallback = resolve; });
  await page.goto(url.href);
  return { callback, verifier, state, nonce };
}
async function finish(page, flow) {
  const url = await Promise.race([flow.callback, page.waitForTimeout(20_000).then(() => { throw new Error(`no callback from ${page.url().split('?')[0]}`); })]);
  assert.equal(url.searchParams.get('state'), flow.state);
  assert.equal(url.searchParams.get('error'), null, 'authorization error');
  const response = await fetch(`${issuer}/protocol/openid-connect/token`, { method: 'POST', redirect: 'error', body: new URLSearchParams({
    grant_type: 'authorization_code', client_id: clientId, code: url.searchParams.get('code'), redirect_uri: redirectUri, code_verifier: flow.verifier }) });
  assert.equal(response.status, 200, 'code exchange');
  const tokens = await response.json();
  const claims = token => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
  const id = claims(tokens.id_token), access = claims(tokens.access_token);
  assert.equal(id.nonce, flow.nonce);
  return { status: url.searchParams.get('kc_action_status'), action: url.searchParams.get('kc_action'), sub: id.sub, access, accessToken: tokens.access_token };
}
async function signInWithPassword(page, person) {
  await page.fill('#username', person.username);
  await page.fill('#password', person.password);
  await page.click('#kc-login');
}

/** Theme evidence for one engine page. */
async function themed(page, name, secrets = []) {
  await page.waitForLoadState('networkidle');
  const facts = await page.evaluate(() => ({
    stylesheet: [...document.querySelectorAll('link[rel="stylesheet"]')].some(link => link.href.includes('/accesslobby.css')),
    ink: getComputedStyle(document.documentElement).getPropertyValue('--al-ink').trim(),
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    realmShown: document.body.innerText.toUpperCase().includes('ACCESSLOBBY-FIRST-PARTY'),
    heading: document.querySelector('#kc-page-title')?.textContent?.trim() ?? '',
  }));
  assert.ok(facts.stylesheet && facts.ink, `${name}: AccessLobby theme not applied`);
  assert.ok(!facts.overflow, `${name}: horizontal overflow`);
  assert.ok(!facts.realmShown, `${name}: technical realm name shown`);
  // Fixture secrets are masked even though the person is deleted afterwards.
  await page.screenshot({ path: join(output, `${name}.png`), fullPage: true, mask: secrets.map(selector => page.locator(selector)) });
  report.pages.push({ name, heading: facts.heading });
  return facts;
}

async function accountCredentials(accessToken) {
  const response = await fetch(`${issuer}/account/credentials`, { headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' }, redirect: 'error' });
  assert.equal(response.status, 200, 'account credentials API');
  const containers = await response.json();
  return Object.fromEntries(containers.map(container => [container.type, container.userCredentialMetadatas.map(item => item.credential.id)]));
}

async function newPage(viewport = { width: 390, height: 844 }) {
  const context = await browser.newContext({ viewport, colorScheme: 'light', reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.on('dialog', dialog => dialog.accept('Smoke passkey'));
  if (process.env.SMOKE_DEBUG) page.on('requestfailed', r => console.log('failed', r.url().slice(0, 90), r.failure()?.errorText));
  if (process.env.SMOKE_DEBUG) page.on('framenavigated', f => f === page.mainFrame() && console.log('nav', f.url().slice(0, 90)));
  return page;
}
async function virtualAuthenticator(page, credentials = []) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  for (const credential of credentials) await cdp.send('WebAuthn.addCredential', { authenticatorId, credential });
  return { cdp, authenticatorId };
}

/** Owned loopback stand-in for the web callback: records the redirect, serves nothing else. */
async function listenForCallbacks() {
  callbackServer = createServer((request, response) => {
    const url = new URL(request.url, redirectUri);
    if (url.pathname === new URL(redirectUri).pathname && awaitingCallback) {
      awaitingCallback(url);
      awaitingCallback = null;
    }
    response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
    response.end('<!doctype html><title>callback</title><p>callback</p>');
  });
  await new Promise((resolve, reject) => { callbackServer.once('error', reject); callbackServer.listen(Number(new URL(redirectUri).port), resolve); });
}

async function main() {
  await mkdir(output, { recursive: true });
  await listenForCallbacks();
  browser = await chromium.launch({ headless: true });
  const plain = await createPerson('password-only');
  const optional = await createPerson('two-step');

  // 1. No second step configured: password only, straight back to the app.
  let page = await newPage();
  let flow = await start(page);
  await themed(page, 'sign-in');
  await signInWithPassword(page, plain);
  let result = await finish(page, flow);
  assert.equal(result.sub, plain.id);
  const audiences = [result.access.aud].flat();
  assert.ok(audiences.includes('accesslobby-api'), 'API audience');
  let types = await accountCredentials(result.accessToken);
  assert.equal(types.password?.length, 1);
  for (const type of ['otp', 'webauthn-passwordless', 'webauthn', 'recovery-authn-codes']) {
    assert.ok(Array.isArray(types[type]) && types[type].length === 0, `${type} offered and empty`);
  }
  check('password-only person signs in without a second step', { accountAudience: audiences.includes('account') });
  check('own access token reads own credential types from the account API', { types: Object.keys(types).sort() });
  await page.context().close();

  // 2. The same browser session sets up an authenticator app via kc_action.
  page = await newPage();
  flow = await start(page);
  await signInWithPassword(page, optional);
  await finish(page, flow);
  flow = await start(page, { action: 'CONFIGURE_TOTP' });
  await page.waitForSelector('#kc-totp-settings-form');
  await themed(page, 'authenticator-app-setup', ['#kc-totp-secret-qr-code', '#kc-totp-secret-key']);
  await page.click('#mode-manual');
  const secret = (await page.textContent('#kc-totp-secret-key')).trim();
  await page.fill('#totp', totp(secret));
  await page.fill('#userLabel', 'Smoke phone');
  await page.click('#saveTOTPBtn');
  result = await finish(page, flow);
  assert.deepEqual([result.status, result.action, result.sub], ['success', 'CONFIGURE_TOTP', optional.id]);
  types = await accountCredentials(result.accessToken);
  assert.equal(types.otp.length, 1);
  const otpId = types.otp[0];
  check('application-initiated CONFIGURE_TOTP adds an authenticator app for the signed-in person');

  // 3. The next sign-in asks that person for a code; a wrong code is refused.
  const second = await newPage();
  flow = await start(second);
  await signInWithPassword(second, optional);
  await second.waitForSelector('#kc-otp-login-form');
  await themed(second, 'authenticator-app-code');
  await second.fill('#otp', String((Number(totp(secret, 1)) + 1) % 1_000_000).padStart(6, '0'));
  await second.click('#kc-login');
  await second.waitForSelector('#kc-otp-login-form');
  assert.match(await second.locator('body').innerText(), /code|invalid/i);
  // The setup code may not be reused; the realm allows one step of look-ahead.
  await second.fill('#otp', totp(secret, 1));
  await second.click('#kc-login');
  result = await finish(second, flow);
  assert.equal(result.sub, optional.id);
  check('person with an authenticator app is asked for a code and a wrong code is refused');
  await second.context().close();

  // 4. Passkey registration through kc_action, then passkey sign-in skips the code.
  const { cdp, authenticatorId } = await virtualAuthenticator(page);
  flow = await start(page, { action: 'webauthn-register-passwordless' });
  await page.waitForSelector('#registerWebAuthn');
  await themed(page, 'passkey-setup');
  await page.click('#registerWebAuthn');
  result = await finish(page, flow);
  assert.deepEqual([result.status, result.action], ['success', 'webauthn-register-passwordless']);
  types = await accountCredentials(result.accessToken);
  assert.equal(types['webauthn-passwordless'].length, 1);
  const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
  assert.equal(credentials.length, 1);
  check('application-initiated passkey registration stores a discoverable passkey');

  // Load the page first: with an authenticator present, conditional mediation
  // (autofill) may complete the sign-in before the page can be inspected.
  const passkeyPage = await newPage();
  flow = await start(passkeyPage);
  await passkeyPage.waitForSelector('#username');
  const passkeyButton = passkeyPage.locator('#authenticateWebAuthnButton');
  await passkeyButton.waitFor();
  assert.match(await passkeyPage.getAttribute('#username', 'autocomplete') ?? '', /\bwebauthn\b/, 'passkey autofill offered');
  await themed(passkeyPage, 'sign-in-with-passkey-offered');
  await virtualAuthenticator(passkeyPage, credentials);
  // Either the pending autofill request or the explicit button completes it.
  await passkeyButton.click({ timeout: 5_000 }).catch(() => {});
  result = await finish(passkeyPage, flow);
  assert.equal(result.sub, optional.id);
  check('passkey signs in without a password and skips the second step');
  await passkeyPage.context().close();

  // 5. Recovery codes, then removal of the person's own credentials only.
  flow = await start(page, { action: 'CONFIGURE_RECOVERY_AUTHN_CODES' });
  await page.waitForSelector('#kc-recovery-codes-settings-form');
  await themed(page, 'recovery-codes-setup', ['#kc-recovery-codes-list']);
  await page.check('#kcRecoveryCodesConfirmationCheck');
  await page.click('#saveRecoveryAuthnCodesBtn');
  result = await finish(page, flow);
  assert.equal(result.status, 'success');
  types = await accountCredentials(result.accessToken);
  assert.equal(types['recovery-authn-codes'].length, 1);
  check('recovery codes can be created by the person');

  // Another person cannot remove this credential, even with its identifier.
  const other = await newPage();
  flow = await start(other, { action: `delete_credential:${otpId}` });
  await signInWithPassword(other, plain);
  result = await finish(other, flow);
  assert.equal(result.sub, plain.id);
  assert.ok((await credentialsOf(optional)).some(credential => credential.id === otpId), 'other person\'s credential survived');
  check('delete_credential with another person\'s credential identifier changes nothing');
  await other.context().close();

  for (const [type, id] of [['otp', otpId], ['recovery-authn-codes', types['recovery-authn-codes'][0]]]) {
    flow = await start(page, { action: `delete_credential:${id}` });
    await page.waitForSelector('#kc-accept');
    if (type === 'otp') await themed(page, 'remove-sign-in-method');
    await page.click('#kc-accept');
    result = await finish(page, flow);
    assert.deepEqual([result.status, result.action], ['success', 'delete_credential']);
  }
  types = await accountCredentials(result.accessToken);
  assert.deepEqual([types.otp.length, types['recovery-authn-codes'].length, types['webauthn-passwordless'].length], [0, 0, 1]);
  check('delete_credential removes the signed-in person\'s authenticator app and recovery codes');

  const after = await newPage();
  flow = await start(after);
  await signInWithPassword(after, optional);
  result = await finish(after, flow);
  assert.equal(result.sub, optional.id);
  check('after removal the person signs in with a password only again');
  await after.context().close();
  report.passed = true;
}

try {
  await main();
} catch (error) {
  report.failure = error instanceof Error ? error.message.split('\n')[0] : 'sign-in methods smoke failed';
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  callbackServer?.close();
  for (const person of people) await admin(`/users/${person.id}`, { method: 'DELETE' }).catch(() => { report.cleanup = 'incomplete'; process.exitCode = 1; });
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.info(report.passed ? 'Optional sign-in methods verified' : `Optional sign-in methods failed: ${report.failure}`);
}
