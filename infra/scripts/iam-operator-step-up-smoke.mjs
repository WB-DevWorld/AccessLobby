#!/usr/bin/env node
// Operator step-up (MFA-001) against a disposable, reconciled IAM.
//
// Run after reconcile-realm.sh with OPERATOR_MFA_REQUIRED=true. Proves with the
// engine's own pages and tokens that:
// - ordinary website sign-in still asks for a password only and gives level 1;
// - the operator request (acr_values=2) makes a person without an authenticator
//   app set one up, and only then gives level 2;
// - a later operator request in the same browser asks for a new code only, also
//   when an earlier sign-in used one, and never answers silently;
// - an operator who enters a code while signing in is not asked for a second;
// - a wrong code gives no access;
// - an open session alone cannot add or remove an authenticator, while a recovery
//   code lets someone who lost their phone remove it;
// - an operator may use a security key or a passkey instead, set up before the
//   first console visit, and signing in with a passkey already counts;
// - returning to the website asks for nothing, and an app keeps the realm flow;
// - a password reset ends in an ordinary sign-in with the methods the person
//   already has (RST-001).
//
// CI only (or IAM_STEP_UP_SMOKE_LOCAL=1 against a disposable local engine).
// Creates disposable people and an app, never prints passwords, codes, secrets
// or tokens, and removes what it created.
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createMailServer } from 'node:net';
import { join } from 'node:path';
import { chromium } from 'playwright';

if (process.env.CI !== 'true' && process.env.IAM_STEP_UP_SMOKE_LOCAL !== '1') {
  throw new Error('Run against a disposable engine only: set CI=true or IAM_STEP_UP_SMOKE_LOCAL=1');
}
const base = process.env.IAM_SIGN_IN_SMOKE_BASE ?? 'http://localhost:8080';
const realm = process.env.IAM_SIGN_IN_SMOKE_REALM ?? 'accesslobby-first-party';
const adminUser = process.env.IAM_SIGN_IN_SMOKE_ADMIN_USERNAME;
const adminPassword = process.env.IAM_SIGN_IN_SMOKE_ADMIN_PASSWORD;
const output = process.env.IAM_STEP_UP_SMOKE_OUTPUT ?? 'artifacts/iam-operator-step-up';
if (!adminUser || !adminPassword) throw new Error('Disposable engine administrator required');
// WebAuthn needs a domain RP ID; the engine derives it from this host name.
if (new URL(base).hostname !== 'localhost') throw new Error('Use a loopback engine on http://localhost');

const issuer = `${base}/realms/${realm}`;
const redirectUri = 'http://localhost:3000/auth/callback';
const tag = randomBytes(4).toString('hex');
const peer = `al-step-up-peer-${tag}`;
const report = { contract: 'accesslobby.iam-operator-step-up.v1', realm, passed: false, checks: [] };
const people = [];
// Where the engine reaches this script's mailbox; a container needs its host's address.
const mailHost = process.env.IAM_STEP_UP_SMOKE_MAIL_HOST ?? '127.0.0.1';
let browser, callbackServer, mailServer, realmMail, peerId;
const mails = [];
const awaiting = [];

const b64url = bytes => Buffer.from(bytes).toString('base64url');
const check = name => { report.checks.push({ name, passed: true }); console.info(`ok - ${name}`); };

async function admin(path, init = {}) {
  const token = await fetch(`${base}/realms/master/protocol/openid-connect/token`, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: adminUser, password: adminPassword }),
  });
  assert.equal(token.status, 200, 'administrator token');
  const response = await fetch(`${base}/admin/realms/${realm}${path}`, {
    ...init, headers: { authorization: `Bearer ${(await token.json()).access_token}`, 'content-type': 'application/json' },
  });
  if (!response.ok) throw new Error(`admin ${init.method ?? 'GET'} ${path.split('/')[1]} returned ${response.status}`);
  return init.method ? response : response.json();
}
async function createPerson(name) {
  const username = `al-step-up-${name}-${tag}`, password = b64url(randomBytes(18));
  await admin('/users', { method: 'POST', body: JSON.stringify({ username, enabled: true, email: `${username}@example.test`,
    emailVerified: true, firstName: 'Smoke', lastName: name, credentials: [{ type: 'password', value: password, temporary: false }] }) });
  const [user] = await admin(`/users?exact=true&username=${encodeURIComponent(username)}`);
  const person = { username, password, id: user.id };
  people.push(person);
  return person;
}

/** RFC 6238 codes with the realm's policy. The engine accepts each code once. */
const usedSteps = new Set();
function totp(secretBase32, counterValue) {
  let bits = '';
  for (const char of secretBase32.replace(/[\s=]/g, '').toUpperCase()) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(counterValue));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1] & 0xf;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
async function freshCode(secret) {
  for (;;) {
    const now = Math.floor(Date.now() / 30_000);
    const step = [now, now + 1].find(value => !usedSteps.has(value));
    if (step !== undefined) { usedSteps.add(step); return totp(secret, step); }
    await new Promise(done => setTimeout(done, 1_000));
  }
}

async function start(page, { client = 'accesslobby-web', level, prompt, action } = {}) {
  const verifier = b64url(randomBytes(32)), state = b64url(randomBytes(16)), nonce = b64url(randomBytes(16));
  const url = new URL(`${issuer}/protocol/openid-connect/auth`);
  for (const [name, value] of Object.entries({ client_id: client, redirect_uri: redirectUri, response_type: 'code', scope: 'openid profile email',
    state, nonce, code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256' })) url.searchParams.set(name, value);
  if (level) url.searchParams.set('acr_values', level);
  if (prompt) url.searchParams.set('prompt', prompt);
  if (action) url.searchParams.set('kc_action', action);
  const callback = new Promise(resolve => awaiting.push({ state, resolve }));
  await page.goto(url.href);
  return { callback, verifier, state, nonce, client };
}
async function returned(page, flow) {
  const url = await Promise.race([flow.callback, page.waitForTimeout(15_000).then(() => { throw new Error(`no callback from ${page.url().split('?')[0]}`); })]);
  assert.equal(url.searchParams.get('state'), flow.state);
  await page.waitForURL(url.href); // The next request must not interrupt this page.
  return url;
}
async function finish(page, flow) {
  const url = await returned(page, flow);
  assert.equal(url.searchParams.get('error'), null, 'authorization error');
  const response = await fetch(`${issuer}/protocol/openid-connect/token`, { method: 'POST', redirect: 'error', body: new URLSearchParams({
    grant_type: 'authorization_code', client_id: flow.client, code: url.searchParams.get('code'), redirect_uri: redirectUri, code_verifier: flow.verifier }) });
  assert.equal(response.status, 200, 'code exchange');
  const tokens = await response.json();
  const claims = token => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
  const id = claims(tokens.id_token);
  assert.equal(id.nonce, flow.nonce);
  return { sub: id.sub, amr: id.amr, acr: claims(tokens.access_token).acr };
}
async function password(page, person) {
  await page.waitForSelector('#password');
  if (await page.locator('#username').isVisible()) await page.fill('#username', person.username);
  await page.fill('#password', person.password);
  await page.click('#kc-login');
}
async function code(page, value) {
  await page.waitForSelector('#kc-otp-login-form');
  await page.fill('#otp', value);
  await page.click('#kc-login');
}
/** A device that checks the person, or a plain key that only proves touch. */
async function virtualAuthenticator(page, { passkey, credentials = [] }) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2',
    transport: passkey ? 'internal' : 'usb', hasResidentKey: passkey, hasUserVerification: passkey, isUserVerified: passkey, automaticPresenceSimulation: true } });
  for (const credential of credentials) await cdp.send('WebAuthn.addCredential', { authenticatorId, credential });
  return async () => (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials;
}
async function register(page, action) {
  const flow = await start(page, { action });
  await page.waitForSelector('#registerWebAuthn');
  await page.click('#registerWebAuthn');
  return finish(page, flow);
}
async function useKey(page) {
  await page.waitForSelector('#authenticateWebAuthnButton');
  assert.equal(await page.locator('#password').count(), 0, 'only the second step is asked');
  await page.click('#authenticateWebAuthnButton');
}
async function newPage() {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })).newPage();
  page.on('dialog', dialog => dialog.accept('Smoke passkey'));
  return page;
}

/** Just enough SMTP to receive the engine's own messages. */
function receiveMail(socket) {
  let received = '', message = false;
  socket.on('error', () => {}).write('220 smoke\r\n');
  socket.on('data', data => {
    received += data;
    for (;;) {
      const mark = message ? '\r\n.\r\n' : '\r\n', end = received.indexOf(mark);
      if (end < 0) return;
      const part = received.slice(0, end);
      received = received.slice(end + mark.length);
      if (message) mails.push(part.replaceAll('\r\n..', '\r\n.')); // SMTP doubles a leading dot.
      message = !message && /^DATA/i.test(part);
      socket.write(message ? '354 go\r\n' : /^QUIT/i.test(part) ? '221 bye\r\n' : '250 ok\r\n');
    }
  });
}
// The engine sends one person at most one reset message every 30 seconds.
const lastReset = new Map();
async function resetLink(person) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const mail = mails.findLast(text => text.includes(`${person.username}@example.test`));
    const link = mail?.replaceAll('=\r\n', '').replaceAll('=3D', '=').match(/https?:\/\/[^\s"<>]*\/login-actions\/action-token[^\s"<>]*/);
    if (link) return link[0].replaceAll('&amp;', '&');
    await new Promise(done => setTimeout(done, 200));
  }
  throw new Error('no reset message arrived');
}
/** Resets with the message only, then returns a new browser at the ordinary sign-in with the new password entered. */
async function resetPassword(person, { level, device } = {}) {
  const methods = async () => (await admin(`/users/${person.id}/credentials`)).filter(item => item.type !== 'password').map(item => item.id).sort();
  const before = await methods();
  const wait = (lastReset.get(person.id) ?? 0) + 31_000 - Date.now();
  if (wait > 0) await new Promise(done => setTimeout(done, wait));
  mails.splice(0, mails.length, ...mails.filter(text => !text.includes(`${person.username}@example.test`)));
  let page = await newPage();
  const abandoned = await start(page);
  let answered = false;
  abandoned.callback.then(() => { answered = true; });
  await page.click('a[href*="reset-credentials"]');
  await page.fill('#kc-reset-password-form #username', person.username);
  await page.click('#kc-reset-password-form button[type="submit"]');
  const link = await resetLink(person);
  lastReset.set(person.id, Date.now());
  await page.goto(link);
  await page.waitForSelector('#password-new');
  person.password = b64url(randomBytes(18));
  await page.fill('#password-new', person.password);
  await page.fill('#password-confirm', person.password);
  await page.click('#kc-submit');
  await page.waitForSelector('#kc-info-message');
  assert.equal(answered, false, 'a reset must not finish the sign-in');
  // The same browser is not signed in either.
  assert.ok((await returned(page, await start(page, { prompt: 'none' }))).searchParams.get('error'), 'a reset must leave nobody signed in');
  assert.deepEqual(await methods(), before, 'a reset must not change the other sign-in methods');
  await page.context().close();
  page = await newPage();
  const flow = await start(page, { level });
  await password(page, person);
  // Only now: a passkey on the device could sign in before the password is tried.
  if (device) await virtualAuthenticator(page, device);
  return { page, flow };
}

async function prepare() {
  browser = await chromium.launch();
  mailServer = createMailServer(receiveMail);
  await new Promise((resolve, reject) => mailServer.once('error', reject).listen(0, resolve));
  realmMail = (await admin('')).smtpServer ?? {};
  await admin('', { method: 'PUT', body: JSON.stringify({ smtpServer: { host: mailHost, port: String(mailServer.address().port), from: 'smoke@example.test' } }) });
  callbackServer = createServer((request, response) => {
    const url = new URL(request.url, redirectUri);
    response.end('ok');
    if (url.pathname === '/auth/callback') awaiting.find(item => item.state === url.searchParams.get('state'))?.resolve(url);
  });
  await new Promise((resolve, reject) => callbackServer.once('error', reject).listen(3000, 'localhost', resolve));
  await admin('/clients', { method: 'POST', body: JSON.stringify({ clientId: peer, enabled: true, protocol: 'openid-connect', publicClient: true,
    standardFlowEnabled: true, directAccessGrantsEnabled: false, redirectUris: [redirectUri] }) });
  peerId = (await admin(`/clients?clientId=${peer}`))[0].id;
}

async function codes() {
  const ordinary = await createPerson('ordinary'), operator = await createPerson('operator');

  // Ordinary people notice nothing.
  let page = await newPage(), flow = await start(page), result;
  await password(page, ordinary);
  result = await finish(page, flow);
  assert.equal(result.sub, ordinary.id);
  assert.notEqual(result.acr, '2');
  result = await finish(page, await start(page));
  assert.notEqual(result.acr, '2');
  result = await finish(page, await start(page, { client: peer }));
  assert.equal(result.sub, ordinary.id);
  check('ordinary website sign-in needs a password only, returning needs nothing, and an app shares the sign-in');
  await page.context().close();
  ({ page, flow } = await resetPassword(ordinary));
  assert.equal((await finish(page, flow)).sub, ordinary.id);
  check('after a password reset, a person without a second step signs in with the new password');
  await page.context().close();

  // First operator visit: password, then authenticator setup.
  page = await newPage();
  await password(page, (flow = await start(page), operator));
  await finish(page, flow);
  flow = await start(page, { level: '2', prompt: 'none' });
  assert.ok((await returned(page, flow)).searchParams.get('error'), 'silent step-up must be refused');
  flow = await start(page, { level: '2' });
  await page.waitForSelector('#kc-totp-settings-form');
  await page.click('#mode-manual');
  const secret = (await page.textContent('#kc-totp-secret-key')).trim();
  await page.fill('#totp', await freshCode(secret));
  await page.fill('#userLabel', 'Smoke phone');
  await page.click('#saveTOTPBtn');
  result = await finish(page, flow);
  assert.deepEqual([result.sub, result.acr], [operator.id, '2']);
  check('first operator visit sets up an authenticator app, then gives level 2; a silent request is refused');

  // The same browser: ordinary pages stay open, each operator request needs a new code.
  result = await finish(page, await start(page));
  assert.notEqual(result.acr, '2', 'an ordinary request must not carry operator access');
  flow = await start(page, { level: '2' });
  await page.waitForSelector('#kc-otp-login-form');
  assert.equal(await page.locator('#password').count(), 0);
  await code(page, '000000');
  await page.waitForSelector('#kc-otp-login-form');
  await code(page, await freshCode(secret));
  assert.equal((await finish(page, flow)).acr, '2');
  check('a later operator visit asks for a new code only, and a wrong code gives nothing');
  await page.context().close();

  // Straight to the console in a new browser: one password, one code.
  page = await newPage();
  flow = await start(page, { level: '2' });
  await password(page, operator);
  await code(page, await freshCode(secret));
  assert.equal((await finish(page, flow)).acr, '2');
  check('an operator who enters a code while signing in is not asked for a second one');
  // That code belongs to the finished sign-in only.
  flow = await start(page, { level: '2' });
  await page.waitForSelector('#kc-otp-login-form');
  await code(page, await freshCode(secret));
  assert.equal((await finish(page, flow)).acr, '2');
  check('a code from an earlier sign-in is not carried over');
  await page.context().close();

  // Coming from another app: that sign-in has no website level yet.
  page = await newPage();
  flow = await start(page, { client: peer });
  await password(page, operator);
  await code(page, await freshCode(secret));
  result = await finish(page, flow);
  assert.deepEqual([...(result.amr ?? [])].sort(), process.env.IAM_STEP_UP_SMOKE_AMR === 'false' ? [] : ['otp', 'pwd']);
  result = await finish(page, await start(page));
  assert.notEqual(result.acr, '2');
  flow = await start(page, { level: '2' });
  await page.waitForSelector('#password, #kc-otp-login-form');
  if (await page.locator('#password').count()) await password(page, operator);
  await code(page, await freshCode(secret));
  assert.equal((await finish(page, flow)).acr, '2');
  check('an operator who signed in through an app opens the website freely and still proves a new code for the console');
  await page.context().close();

  // The second steps protect themselves; a recovery code replaces a lost phone.
  page = await newPage();
  flow = await start(page);
  await password(page, operator);
  await code(page, await freshCode(secret));
  await finish(page, flow);
  const authenticator = (await admin(`/users/${operator.id}/credentials`)).find(item => item.type === 'otp').id;
  for (const action of ['CONFIGURE_TOTP', `delete_credential:${authenticator}`]) {
    await start(page, { action });
    await page.waitForSelector('#kc-otp-login-form');
  }
  flow = await start(page, { action: 'CONFIGURE_RECOVERY_AUTHN_CODES' });
  await page.waitForSelector('#kc-otp-login-form, #kc-recovery-codes-settings-form');
  assert.equal(await page.locator('#kc-otp-login-form').count(), 1, 'recovery codes need the existing second step');
  await code(page, await freshCode(secret));
  await page.waitForSelector('#kc-recovery-codes-settings-form');
  const recovery = await page.locator('#kc-recovery-codes-list li').allInnerTexts();
  await page.check('#kcRecoveryCodesConfirmationCheck');
  await page.click('#saveRecoveryAuthnCodesBtn');
  await finish(page, flow);
  let after = await resetPassword(operator, { level: '2' });
  await code(after.page, '000000');
  await code(after.page, await freshCode(secret));
  assert.deepEqual((({ sub, acr }) => [sub, acr])(await finish(after.page, after.flow)), [operator.id, '2']);
  check('after a password reset, the console still asks for a code from the authenticator app set up before');
  await after.page.context().close();
  flow = await start(page, { action: `delete_credential:${authenticator}` });
  await page.waitForSelector('#kc-otp-login-form');
  await page.click('#try-another-way');
  await page.locator('.select-auth-box-parent, .pf-v5-c-data-list__item, [name="authenticationExecution"], button, li').filter({ hasText: /recovery/i }).first().click();
  await page.waitForSelector('#recoveryCodeInput');
  const number = Number((await page.locator('label[for="recoveryCodeInput"]').innerText()).match(/\d+/)?.[0] ?? 1);
  await page.fill('#recoveryCodeInput', recovery[number - 1].replace(/^\s*\d+\s*[:.]\s*/, '').replace(/[\s-]/g, ''));
  await page.click('#kc-login');
  await page.waitForSelector('#kc-accept');
  await page.click('#kc-accept');
  await finish(page, flow);
  assert.ok(!(await admin(`/users/${operator.id}/credentials`)).some(item => item.type === 'otp'));
  check('an open session cannot replace an authenticator, and a recovery code removes a lost one');
  await page.context().close();
  after = await resetPassword(operator);
  await after.page.waitForSelector('#recoveryCodeInput');
  check('after a password reset, a person with recovery codes only is asked for one');
  await after.page.context().close();
}

/** Any second step will do: a security key alone, or a passkey alone. */
async function keys() {
  let page, flow, result;
  let saved;
  for (const [name, action, passkey] of [['security key', 'webauthn-register', false], ['passkey', 'webauthn-register-passwordless', true]]) {
    const person = await createPerson(passkey ? 'passkey' : 'key');
    let latest;
    page = await newPage();
    await password(page, (flow = await start(page), person));
    await finish(page, flow);
    saved = await virtualAuthenticator(page, { passkey });
    assert.notEqual((await register(page, action)).acr, '2', 'setting one up opens nothing by itself');
    flow = await start(page, { level: '2' });
    await useKey(page);
    result = await finish(page, flow);
    assert.deepEqual([result.sub, result.acr], [person.id, '2']);
    // An open session alone cannot add another method for this person either.
    await start(page, { action: 'CONFIGURE_TOTP' });
    await page.waitForSelector('#authenticateWebAuthnButton');
    check(`a ${name} alone opens operator access and protects the account's other methods`);
    if (passkey) {
      const credentials = await saved();
      const fresh = await newPage();
      flow = await start(fresh, { level: '2' });
      await fresh.waitForSelector('#username');
      saved = await virtualAuthenticator(fresh, { passkey, credentials });
      await fresh.click('#authenticateWebAuthnButton', { timeout: 5_000 }).catch(() => {});
      result = await finish(fresh, flow);
      assert.deepEqual([result.sub, result.acr], [person.id, '2']);
      check('signing in with a passkey for the console needs nothing more');
      latest = await saved(); // The engine refuses a copy whose use counter is behind.
      await fresh.context().close();
    }
    const after = await resetPassword(person, { level: '2', device: { passkey, credentials: latest ?? await saved() } });
    await useKey(after.page);
    assert.deepEqual((({ sub, acr }) => [sub, acr])(await finish(after.page, after.flow)), [person.id, '2']);
    check(`after a password reset, the console still asks for the person's ${name}`);
    await after.page.context().close();
    await page.context().close();
  }
}

// Engine and page text stays in the job log; the saved report has only our own words.
let failure;
try {
  await prepare();
  // Codes work once per half minute, so the scenarios without codes run beside them.
  await Promise.all([codes(), keys()]);
  report.passed = true;
} catch (error) {
  failure = error instanceof Error ? error.message.split('\n')[0] : 'operator step-up smoke failed';
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  callbackServer?.close();
  mailServer?.close();
  if (realmMail) await admin('', { method: 'PUT', body: JSON.stringify({ smtpServer: realmMail }) }).catch(() => { report.cleanup = 'incomplete'; process.exitCode = 1; });
  const paths = [...people.map(person => `/users/${person.id}`), ...(peerId ? [`/clients/${peerId}`] : [])];
  for (const path of paths) await admin(path, { method: 'DELETE' }).catch(() => { report.cleanup = 'incomplete'; process.exitCode = 1; });
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.info(report.passed ? 'Operator step-up verified' : `Operator step-up failed: ${failure}`);
}
