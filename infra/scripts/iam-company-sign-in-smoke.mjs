#!/usr/bin/env node
// Sign-in through an approved company's own system (SSO-001), against a disposable IAM.
// A second realm on the same engine plays the company's identity system.
//
//   node iam-company-sign-in-smoke.mjs prepare   makes the company; prints nothing secret
//   (run reconcile-realm.sh with COMPANY_SIGN_IN_PROVIDERS, see ci.yml)
//   node iam-company-sign-in-smoke.mjs on        proves how it works
//   (run reconcile-realm.sh without COMPANY_SIGN_IN_PROVIDERS)
//   node iam-company-sign-in-smoke.mjs off       proves that it stopped
//
// CI only (or IAM_COMPANY_SMOKE_LOCAL=1 against a disposable local engine).
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { chromium } from 'playwright';

if (process.env.CI !== 'true' && process.env.IAM_COMPANY_SMOKE_LOCAL !== '1') throw new Error('Run against a disposable engine only');
const base = process.env.IAM_SIGN_IN_SMOKE_BASE ?? 'http://localhost:8080', realm = 'accesslobby-first-party', company = 'acme';
// People arrive through the public gateway when one is running; administration never does.
const front = process.env.IAM_COMPANY_SMOKE_FRONT ?? base;
if ([base, front].some(address => new URL(address).hostname !== 'localhost')) throw new Error('Use a loopback engine on http://localhost');
const redirectUri = 'http://localhost:3000/auth/callback', phase = process.argv[2], secretPassword = `Company-${randomBytes(12).toString('hex')}`;
const b64url = bytes => Buffer.from(bytes).toString('base64url');
const check = name => console.info(`ok - ${name}`);

async function admin(path, init = {}) {
  const token = await fetch(`${base}/realms/master/protocol/openid-connect/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'password',
    client_id: 'admin-cli', username: process.env.IAM_SIGN_IN_SMOKE_ADMIN_USERNAME, password: process.env.IAM_SIGN_IN_SMOKE_ADMIN_PASSWORD }) });
  assert.equal(token.status, 200, 'administrator token');
  const response = await fetch(`${base}/admin/realms${path}`, { ...init,
    headers: { authorization: `Bearer ${(await token.json()).access_token}`, 'content-type': 'application/json' } });
  if (!response.ok) throw new Error(`admin ${init.method ?? 'GET'} ${path.split('?')[0]} returned ${response.status}`);
  return init.method ? response : response.json();
}
const post = (path, body) => admin(path, { method: 'POST', body: JSON.stringify(body) });
const person = (where, email, extra = {}) => post(`/${where}/users`, { username: email, email, enabled: true, emailVerified: true, firstName: 'Smoke', lastName: 'Person',
  credentials: [{ type: 'password', value: secretPassword, temporary: false }], ...extra });
const found = async email => (await admin(`/${realm}/users?exact=true&email=${encodeURIComponent(email)}`))[0];

if (phase === 'prepare') {
  await post('', { realm: company, enabled: true, sslRequired: 'none', registrationAllowed: false });
  await post(`/${company}/clients`, { clientId: 'accesslobby', secret: process.env.IAM_COMPANY_SMOKE_SECRET, publicClient: false,
    redirectUris: [`${front}/realms/${realm}/broker/company-${company}/endpoint`] });
  check('the company has its own sign-in system');
  process.exit(0);
}

const awaiting = [];
const server = createServer((request, response) => {
  const url = new URL(request.url, redirectUri);
  response.end('ok');
  awaiting.find(item => item.state === url.searchParams.get('state'))?.resolve(url);
});
await new Promise((resolve, reject) => server.once('error', reject).listen(3000, 'localhost', resolve));
const browser = await chromium.launch(process.env.UI_BROWSER_EXECUTABLE ? { executablePath: process.env.UI_BROWSER_EXECUTABLE, args: ['--no-sandbox'] } : {});
const pages = [];
async function newPage() {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })).newPage();
  page.setDefaultTimeout(10_000); pages.push(page);
  return page;
}
async function start(page, { hint = `company-${company}`, level } = {}) {
  const verifier = b64url(randomBytes(32)), state = b64url(randomBytes(16)), url = new URL(`${front}/realms/${realm}/protocol/openid-connect/auth`);
  for (const [name, value] of Object.entries({ client_id: 'accesslobby-web', redirect_uri: redirectUri, response_type: 'code', scope: 'openid profile email', state,
    code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256' })) url.searchParams.set(name, value);
  if (hint) url.searchParams.set('kc_idp_hint', hint);
  if (level) url.searchParams.set('acr_values', level);
  let answered = null;
  const callback = new Promise(resolve => awaiting.push({ state, resolve: value => { answered = value; resolve(value); } }));
  await page.goto(url.href);
  return { callback, verifier, answered: () => answered };
}
async function finish(page, flow) {
  const url = await Promise.race([flow.callback, page.waitForTimeout(10_000).then(() => { throw new Error(`no callback from ${page.url().split('?')[0]}`); })]);
  await page.waitForURL(url.href);
  assert.equal(url.searchParams.get('error'), null, 'authorization error');
  const response = await fetch(`${base}/realms/${realm}/protocol/openid-connect/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code',
    client_id: 'accesslobby-web', code: url.searchParams.get('code'), redirect_uri: redirectUri, code_verifier: flow.verifier }) });
  assert.equal(response.status, 200, 'code exchange');
  return JSON.parse(Buffer.from((await response.json()).access_token.split('.')[1], 'base64url').toString());
}
const shots = process.env.IAM_COMPANY_SMOKE_SHOTS;
async function shot(page, name) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}
async function atCompany(page, email) {
  await page.waitForURL(`${base}/realms/${company}/**`);
  await page.fill('#username', email); await page.fill('#password', secretPassword);
  await page.click('#kc-login');
}
const secret = Array.from(randomBytes(32), byte => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[byte % 32]).join('');
const ownPassword = `Own-${randomBytes(12).toString('hex')}`;
function totp(offset = 0) {
  let bits = '';
  for (const char of secret) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char).toString(2).padStart(5, '0');
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset));
  const digest = createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)))).update(counter).digest();
  return String((digest.readUInt32BE(digest[19] & 0xf) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

// Keycloak puts random codes of 20 characters or more into the page's addresses, and one can
// spell "acme" by chance. Without them, returns what stands around the name, or null.
function namesCompany(html) {
  return html.replace(/[\w-]{20,}/g, code => /company-acme|acme-ltd/i.test(code) ? code : '').match(/.{0,80}acme.{0,80}/i)?.[0] ?? null;
}

async function on() {
  let page = await newPage(), flow, token;
  await start(page, { hint: null });
  await page.waitForSelector('#password');
  const named = namesCompany(await page.content());
  assert.equal(named, null, `the ordinary page must not name a company: ${named}`);
  await start(page, { hint: 'company-unknown' });
  await page.waitForSelector('#password');
  check('the ordinary sign-in page names no company, and an unknown address shows that page');

  const ada = 'ada@acme.test';
  await person(company, ada);
  flow = await start(page); await atCompany(page, ada);
  token = await finish(page, flow);
  const account = await found(ada);
  assert.equal(token.sub, account.id); assert.equal(token.email_verified, true); assert.notEqual(token.acr, '2');
  assert.deepEqual((await admin(`/${realm}/users/${account.id}/credentials`)).map(item => item.type), []);
  check('a first company sign-in makes an account with a confirmed address and no password');
  assert.equal((await finish(page, await start(page, { hint: null }))).sub, account.id);
  check('returning to the website asks for nothing');

  // The operator console never opens on the company's word alone.
  flow = await start(page, { hint: null, level: '2' });
  await page.waitForSelector('#password');
  assert.equal(flow.answered(), null, 'operator access must wait for the person');
  const direct = await newPage();
  flow = await start(direct, { level: '2' }); await atCompany(direct, ada);
  await direct.waitForTimeout(1_500);
  if (flow.answered()) assert.notEqual((await finish(direct, flow)).acr, '2', 'a company must not grant operator access');
  check('a company sign-in never gives operator access');

  for (const [email, extra] of [['eve@elsewhere.test'], ['eve@acme.test.evil.test'], ['eve@notacme.test'], ['eve@sub.acme.test']]) {
    await person(company, email, extra);
    page = await newPage(); flow = await start(page); await atCompany(page, email);
    await page.waitForTimeout(800);
    assert.equal(flow.answered()?.searchParams.get('code') ?? null, null); assert.equal(await found(email), undefined);
    if (email.startsWith('eve@elsewhere')) await shot(page, 'wrong-domain');
  }
  check('an address outside the approved domains is refused and leaves no account');

  // The company's word is not enough to reach an account that already exists.
  const grace = 'grace@staff.acme.test';
  await person(company, grace);
  await person(realm, grace, { credentials: [{ type: 'password', value: ownPassword, temporary: false }] });
  page = await newPage(); flow = await start(page); await atCompany(page, grace);
  await page.waitForSelector('#linkAccount');
  await shot(page, 'link-account');
  await page.click('#linkAccount');
  await page.waitForSelector('#password');
  await shot(page, 'link-password');
  await page.fill('#password', secretPassword); await page.click('#kc-login');
  await page.waitForSelector('#password');
  const existing = await found(grace), links = () => admin(`/${realm}/users/${existing.id}/federated-identity`);
  assert.equal(flow.answered(), null); assert.deepEqual(await links(), []);
  await page.fill('#password', ownPassword); await page.click('#kc-login');
  assert.equal((await finish(page, flow)).sub, existing.id); assert.equal((await links()).length, 1);
  page = await newPage(); flow = await start(page); await atCompany(page, grace);
  assert.equal((await finish(page, flow)).sub, existing.id);
  check('an existing account is linked only after its own password, then opens directly');

  // The person's own second step still counts.
  const lin = 'lin@acme.test';
  await person(company, lin);
  await person(realm, lin, { credentials: [{ type: 'password', value: ownPassword, temporary: false },
    { type: 'otp', secretData: JSON.stringify({ value: Buffer.from(secret).toString() }), credentialData: JSON.stringify({ subType: 'totp', digits: 6, period: 30, algorithm: 'HmacSHA1', counter: 0, secretEncoding: 'BASE32' }) }] });
  page = await newPage(); flow = await start(page); await atCompany(page, lin);
  await page.click('#linkAccount'); await page.fill('#password', ownPassword); await page.click('#kc-login');
  await page.waitForSelector('#otp'); await page.fill('#otp', totp()); await page.click('#kc-login');
  await finish(page, flow);
  page = await newPage(); flow = await start(page); await atCompany(page, lin);
  await page.waitForSelector('#otp'); assert.equal(flow.answered(), null);
  await page.fill('#otp', '000000'); await page.click('#kc-login'); await page.waitForSelector('#otp'); assert.equal(flow.answered(), null);
  await page.fill('#otp', totp(1)); await page.click('#kc-login');
  assert.equal((await finish(page, flow)).email, lin);
  check('someone with their own second step is still asked for it after a company sign-in');
}

async function off() {
  const page = await newPage();
  await start(page); await page.waitForSelector('#password');
  assert.match(new URL(page.url()).pathname, new RegExp(`^/realms/${realm}/`));
  const [provider] = await admin(`/${realm}/identity-provider/instances`);
  assert.equal(provider.enabled, false);
  for (const flow of ['accesslobby-browser', 'accesslobby-step-up']) {
    const steps = await admin(`/${realm}/authentication/flows/${flow}/executions`);
    assert.equal(steps.some(step => step.providerId === 'identity-provider-redirector'), false, `${flow} is as before`);
  }
  check('without the approval the company address shows ordinary sign-in, and accounts stay');
}

let failure;
try { if (phase === 'on') await on(); else if (phase === 'off') await off(); else throw new Error('Use prepare, on or off'); }
catch (error) {
  failure = error;
  for (const page of pages) if (!page.isClosed()) console.error(`page: ${page.url().split('?')[0]} ${(await page.locator('body').innerText().catch(() => '')).slice(0, 300)}`);
} finally { await browser.close(); server.close(); }
if (failure) { console.error(failure); process.exit(1); }
