#!/usr/bin/env node
/** Production Next/browser checks with an owned loopback discovery fixture and
 * explicit browser fault injection. No native IAM, host or device acceptance. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(new URL('../..', import.meta.url).pathname);
const web = resolve(root, 'apps/web'), output = resolve(web, '.next/standalone/apps/web');
const requireWeb = createRequire(resolve(web, 'package.json'));
const { jwtDecrypt } = await import(pathToFileURL(requireWeb.resolve('jose')).href);
const port = Number(process.env.ROUND15_ACCOUNT_PWA_WEB_PORT || 3349);
assert(Number.isInteger(port) && port >= 1024 && port <= 65535);
const origin = `http://127.0.0.1:${port}`, key = randomBytes(32);
const report = { contract: 'accesslobby.round15-account-pwa-browser.v1', productionNextRuntime: true,
  syntheticLoopbackDiscovery: true, browserFaultInjection: true, nativeIamQualified: false,
  installedDeviceQualified: false, liveChanges: false, startedAt: new Date().toISOString(), checks: [], passed: false };
const issuer = createServer((request, response) => {
  if (!request.url.endsWith('/.well-known/openid-configuration')) {
    response.writeHead(404); response.end(); return;
  }
  discoveries++;
  response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify({ issuer: issuerOrigin,
    authorization_endpoint: issuerOrigin + '/authorize', token_endpoint: issuerOrigin + '/token',
    jwks_uri: issuerOrigin + '/jwks', end_session_endpoint: issuerOrigin + '/logout' }));
});
let discoveries = 0, issuerOrigin, child, browser, serverOutput = '';
const contexts = [];
async function check(name, work) {
  await work(); report.checks.push({ name, result: 'PASS' }); console.log('PASS ' + name);
}
try {
  issuer.listen(0, '127.0.0.1'); await once(issuer, 'listening');
  issuerOrigin = `http://127.0.0.1:${issuer.address().port}`;
  cpSync(resolve(web, 'public'), resolve(output, 'public'), { recursive: true });
  cpSync(resolve(web, '.next/static'), resolve(output, '.next/static'), { recursive: true });
  child = spawn(process.execPath, [resolve(output, 'server.js')], { cwd: root,
    env: { ...process.env, WEB_BASE_URL: origin, OIDC_ISSUER: issuerOrigin, API_INTERNAL_URL: issuerOrigin,
      OIDC_CLIENT_ID: 'accesslobby-web', SESSION_SECRET: key.toString('base64url'),
      PUBLIC_REGISTRATION_ENABLED: 'false', NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', chunk => { serverOutput += chunk; });
  child.stderr.on('data', chunk => { serverOutput += chunk; });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error('Owned web server exited before readiness');
    try { ready = (await fetch(origin + '/manifest.webmanifest')).ok; } catch { /* owned startup only */ }
    if (ready) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(ready, 'Owned production web server must become ready');
  await check('automatic production HEAD has no issuer request, redirect or cookie write', async () => {
    const before = discoveries;
    for (const query of ['', '?intent=switch&returnTo=%2Fsecurity', '?intent=operator&returnTo=%2Fadmin']) {
      const response = await fetch(origin + '/auth/login' + query, { method: 'HEAD', redirect: 'manual',
        headers: { cookie: 'al-flow=synthetic-pending-flow-must-survive' } });
      assert.equal(response.status, 204); assert.equal(response.headers.get('location'), null);
      assert.equal(response.headers.get('set-cookie'), null); assert.equal(await response.text(), '');
      assert.match(response.headers.get('cache-control') || '', /private, no-store/);
    }
    assert.equal(discoveries, before);
  });
  await check('deliberate production GET retains PKCE and its sealed finite continuation', async () => {
    const before = discoveries;
    const response = await fetch(origin + '/auth/login?intent=switch&returnTo=%2Fsecurity', { redirect: 'manual',
      headers: { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' } });
    assert.equal(response.status, 307); assert.equal(discoveries, before + 1);
    const destination = new URL(response.headers.get('location'));
    assert.equal(destination.origin, issuerOrigin); assert.equal(destination.searchParams.get('prompt'), 'login');
    assert.equal(destination.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(destination.searchParams.has('returnTo'), false);
    const cookie = response.headers.get('set-cookie').match(/(?:^|[,;] *)al-flow=([^;,]+)/)?.[1];
    assert(cookie); const { payload } = await jwtDecrypt(decodeURIComponent(cookie), key);
    assert.equal(payload.returnTo, '/security'); assert.equal(payload.state, destination.searchParams.get('state'));
    assert.equal(payload.nonce, destination.searchParams.get('nonce'));
    assert.equal(typeof payload.verifier, 'string');
    assert.match(payload.verifier, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(destination.searchParams.get('code_challenge'),
      createHash('sha256').update(payload.verifier).digest('base64url'));
    assert(Number.isSafeInteger(payload.iat) && Number.isSafeInteger(payload.exp));
    // setIssuedAt and relative expiry sample time separately; a second boundary
    // may occur between them, while the effective challenge remains300seconds.
    assert(payload.exp - payload.iat >= 300 && payload.exp - payload.iat <= 301);
    const observedNow = Math.floor(Date.now() / 1000);
    assert(payload.exp > observedNow && payload.exp <= observedNow + 300);
    assert(!response.headers.get('set-cookie').includes('al-session='));
  });
  browser = await chromium.launch({ ...(process.env.UI_BROWSER_EXECUTABLE ? {
    executablePath: process.env.UI_BROWSER_EXECUTABLE, args: ['--no-sandbox', '--disable-dev-shm-usage'],
  } : {}) });
  await check('initial worker registration failure recovers on online without reloading the document', async () => {
    const context = await browser.newContext({ serviceWorkers: 'allow' });
    contexts.push(context);
    await context.addInitScript(() => {
      const register = navigator.serviceWorker.register.bind(navigator.serviceWorker);
      window.__registrationAttempts = 0;
      navigator.serviceWorker.register = async (...args) => {
        window.__registrationAttempts++;
        if (window.__registrationAttempts === 1) throw new TypeError('Owned first-registration network fault');
        return register(...args);
      };
      window.__reconnectDocument = 'same-document';
    });
    const page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => window.__registrationAttempts === 1);
    assert.equal(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)), false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    assert.equal(await page.evaluate(() => window.__registrationAttempts), 2);
    assert.equal(await page.evaluate(() => window.__reconnectDocument), 'same-document');
  });
  for (const width of [390, 1366]) {
    await check(`denied optional channels/storage preserve actual worker and theme at ${width}px`, async () => {
      const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'allow' });
      contexts.push(context);
      await context.addInitScript(() => {
        window.__channelDenials = 0;
        window.BroadcastChannel = class {
          constructor() { window.__channelDenials++; throw new DOMException('Owned optional channel fault', 'SecurityError'); }
        };
        Object.defineProperty(window, 'localStorage', { configurable: true,
          get() { throw new DOMException('Owned optional preference fault', 'SecurityError'); } });
      });
      const page = await context.newPage(), errors = [];
      page.on('pageerror', error => errors.push(String(error)));
      await page.goto(origin); await page.getByRole('heading', { name: 'Your identity. Your apps. One sign-in.' }).waitFor();
      await page.waitForFunction(async () => {
        const worker = await navigator.serviceWorker.getRegistration('/');
        return worker?.active?.scriptURL === new URL('/sw.js', location.origin).href;
      }, undefined, { timeout: 15000 });
      assert(await page.evaluate(() => window.__channelDenials > 0), 'The browser actually exercised constructor denial');
      await page.getByRole('button', { name: 'Color theme: system. Activate to switch theme.', exact: true }).click();
      await page.getByRole('button', { name: 'Color theme: light. Activate to switch theme.', exact: true }).waitFor();
      assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
      await page.locator('.public-footer a[href="/privacy"]').click();
      await page.getByRole('button', { name: 'Color theme: light. Activate to switch theme.', exact: true }).waitFor();
      assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
      assert.equal((await context.cookies()).length, 0, 'PWA and presentation checks create no identity cookie');
      assert.deepEqual(errors, []);
      await context.close(); contexts.splice(contexts.indexOf(context), 1);
    });
  }
  await check('browser clock rollback permits a fresh real worker check and restores throttling', async () => {
    const context = await browser.newContext({ serviceWorkers: 'allow' });
    contexts.push(context);
    await context.addInitScript(() => {
      const physicalNow = Date.now;
      window.__round16ClockOffset = 0;
      window.__round16WorkerUpdates = 0;
      Date.now = () => physicalNow() + window.__round16ClockOffset;
      const actualUpdate = ServiceWorkerRegistration.prototype.update;
      ServiceWorkerRegistration.prototype.update = function (...args) {
        window.__round16WorkerUpdates++;
        return actualUpdate.apply(this, args);
      };
    });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto(origin);
    await page.waitForFunction(() => window.__round16WorkerUpdates >= 1, undefined, { timeout: 15000 });
    const initial = await page.evaluate(() => window.__round16WorkerUpdates);
    await page.evaluate(() => {
      window.__round16ClockOffset = -86400000;
      window.dispatchEvent(new Event('focus'));
    });
    await page.waitForFunction(count => window.__round16WorkerUpdates > count, initial, { timeout: 15000 });
    const afterRollback = await page.evaluate(() => window.__round16WorkerUpdates);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    assert.equal(await page.evaluate(() => window.__round16WorkerUpdates), afterRollback,
      'An ordinary immediate focus remains throttled after the fresh check');
    await page.evaluate(() => {
      window.__round16ClockOffset += 60000;
      window.dispatchEvent(new Event('focus'));
    });
    await page.waitForFunction(count => window.__round16WorkerUpdates > count, afterRollback, { timeout: 15000 });
    assert.equal((await context.cookies()).length, 0);
    assert.deepEqual(errors, []);
    await context.close(); contexts.splice(contexts.indexOf(context), 1);
  });
  report.passed = true;
} catch (error) {
  report.failure = String(error); console.error(error);
  process.exitCode = 1;
} finally {
  for (const context of contexts) await context.close();
  await browser?.close();
  if (child && child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
  await new Promise(resolve => issuer.close(resolve));
  report.finishedAt = new Date().toISOString();
  const directory = resolve(root, 'artifacts/round15-account-pwa'); mkdirSync(directory, { recursive: true });
  writeFileSync(resolve(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  // Only the owned loopback runtime's startup/errors are retained here.
  writeFileSync(resolve(directory, 'server.log'), serverOutput);
  console.log(`Round15 account/PWA: ${report.checks.length} passed; ${report.passed ? 'PASS' : 'FAIL'}`);
}
