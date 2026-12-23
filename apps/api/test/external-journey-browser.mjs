/** The whole outside sign-in journey in a real browser: Keycloak's sign-in page,
 * AccessLobby's permission pages and the outside sign-in service (EXT-002).
 * Everything is disposable and on loopback. See docs/runbooks/outside-company-trial.md. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { externalFixture } from './external-sign-in-fixture.js';

const issuer = process.env.EXTERNAL_LIVE_ISSUER, password = process.env.EXTERNAL_LIVE_PASSWORD, database = process.env.TEST_DATABASE_URL;
const webPort = process.env.EXTERNAL_LIVE_WEB_PORT, apiPort = process.env.EXTERNAL_LIVE_API_PORT;
if (!issuer || new URL(issuer).hostname !== '127.0.0.1' || !password || !database || !webPort || !apiPort) throw new Error('Disposable loopback fixture required');
const webOrigin = `http://127.0.0.1:${webPort}`, apiOrigin = `http://127.0.0.1:${apiPort}`, api = resolve(import.meta.dirname, '..'), web = resolve(api, '../web');
const screens = resolve(api, '../../artifacts/external-journey');
mkdirSync(screens, { recursive: true });

const children = [];
async function start(name, args, env, ready) {
  let output = '';
  const child = spawn(process.execPath, args, { cwd: api, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null) break;
    if (await fetch(ready).then(response => response.ok, () => false)) return () => output;
    await new Promise(done => setTimeout(done, 250));
  }
  throw new Error(`${name} did not start: ${output.slice(-1500)}`);
}

/** Every company's own website, answered here so that nothing leaves this machine. */
async function companyWebsites() {
  const directory = mkdtempSync(join(tmpdir(), 'external-journey-')), [key, cert] = ['key.pem', 'cert.pem'].map(name => join(directory, name));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=example.test', '-keyout', key, '-out', cert], { stdio: 'ignore' });
    const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Test app</title><h1>Test app</h1>');
    });
    await new Promise(done => server.listen(0, '127.0.0.1', done));
    return server;
  } finally { rmSync(directory, { recursive: true }); }
}
const websites = await companyWebsites();

await externalFixture(async f => {
  const records = await f.recorded(), shop = await records.company('Test shop'), clinic = await records.company('Test clinic');
  const schema = (await f.db.pool.query('SELECT current_schema() AS name')).rows[0].name;
  const url = new URL(database);
  url.searchParams.set('options', `-c search_path=${schema}`);
  const outside = { OUTSIDE_APPS_ENABLED: 'true', OUTSIDE_SIGN_IN_ORIGIN: f.service.origin, OIDC_ISSUER: issuer };
  const apiLog = await start('API', ['--import', 'tsx', 'src/main.ts'], { ...outside, DATABASE_URL: url.href, OIDC_API_AUDIENCE: 'accesslobby-api', ALLOWED_CLIENT_IDS: 'accesslobby-web', PORT: apiPort }, `${apiOrigin}/health/ready`);
  const standalone = resolve(web, '.next/standalone/apps/web');
  cpSync(resolve(web, 'public'), resolve(standalone, 'public'), { recursive: true });
  cpSync(resolve(web, '.next/static'), resolve(standalone, '.next/static'), { recursive: true });
  const webLog = await start('Website', [resolve(standalone, 'server.js')], { ...outside, WEB_BASE_URL: webOrigin, API_INTERNAL_URL: apiOrigin, OIDC_CLIENT_ID: 'accesslobby-web',
    SESSION_SECRET: randomBytes(32).toString('base64url'), PUBLIC_REGISTRATION_ENABLED: 'false', NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: webPort }, webOrigin);

  const browser = await chromium.launch({ ...(process.env.EXTERNAL_LIVE_CHROMIUM ? { executablePath: process.env.EXTERNAL_LIVE_CHROMIUM } : {}),
    args: ['--no-proxy-server', `--host-resolver-rules=MAP *.example.test:443 127.0.0.1:${websites.address().port}`] });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true }), page = await context.newPage();
  try {
    const atApp = app => page.waitForURL(target => target.href.startsWith(app.callback)).then(() => new URL(page.url()).searchParams);
    const shot = name => page.screenshot({ path: resolve(screens, `${name}.png`), fullPage: true });
    const steps = f.browser();

    const first = steps.start(shop, { scope: 'openid profile email' });
    await page.goto(first.url);
    await page.locator('#username').fill('ama');
    await page.locator('#password').fill(password);
    await page.locator('#kc-login').click();
    await page.waitForURL(target => target.pathname === `/apps/sharing/${shop.id}/sign_in`);
    // The website signs the person in by itself. No second password and no second question.
    const allow = page.getByRole('button', { name: 'Allow', exact: true });
    await allow.waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Sign in to continue' }).count(), 0);
    assert.equal(new URL(page.url()).searchParams.has('continue'), true);
    assert.match(await page.locator('main').innerText(), /Test shop Limited/);
    await page.getByLabel(/Also share your email address/).check();
    await shot('1-permission');
    await allow.click();
    const seen = await f.complete(shop, { query: await atApp(shop), verifier: first.verifier });
    assert.equal(seen.userInfo.email, 'ama@example.test');
    assert(!('name' in seen.userInfo));

    // Next time nothing is asked: straight back to the app.
    const again = steps.start(shop);
    await page.goto(again.url);
    assert((await atApp(shop)).get('code'));

    const second = steps.start(clinic);
    await page.goto(second.url);
    await page.getByRole('button', { name: 'Don’t allow' }).click();
    assert.equal((await atApp(clinic)).get('error'), 'access_denied');

    await page.goto(`${webOrigin}/apps/sharing`);
    await shot('2-what-you-share');
    await page.getByRole('button', { name: /stop sharing/i }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm change' }).click();
    await page.waitForURL(target => target.searchParams.has('notice'));
    assert.equal(new URL(page.url()).searchParams.get('notice'), 'withdrawn');
    assert.equal((await f.userinfo(seen.accessToken)).status, 401);
    assert.deepEqual(await f.endings.run(), { told: 1, failed: 0 });

    await page.goto(steps.start(shop).url);
    await allow.waitFor();
    await allow.click();
    assert((await atApp(shop)).get('code'));
    await page.goto(`${f.service.origin}/session/end?client_id=${shop.clientId}`);
    await shot('3-sign-out');
    await page.getByRole('button', { name: 'Sign out of this app' }).click();
    await page.getByRole('heading', { name: 'You signed out of this app' }).waitFor();
    await shot('4-signed-out');
    console.info('EXTERNAL_JOURNEY_PASS one-password permission-page allow refuse remembered stop app-told sign-out');
  } catch (error) {
    await page.screenshot({ path: resolve(screens, 'failed.png'), fullPage: true }).catch(() => {});
    console.error(`At ${page.url()}\n${(await page.locator('body').innerText().catch(() => '')).slice(0, 800)}\nAPI: ${apiLog().slice(-800)}\nWebsite: ${webLog().slice(-800)}`);
    throw error;
  } finally { await browser.close(); }
}, { issuer, webOrigin, page: () => { throw new Error('the browser signs in'); } }).finally(() => { for (const child of children) child.kill(); websites.close(); });
