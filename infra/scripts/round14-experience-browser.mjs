#!/usr/bin/env node
/** Production UI with a synthetic loopback API. No live IAM, physical device,
 * provider, estate or production acceptance is implied by these checks. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const web = resolve(process.env.ROUND14_WEB_DIR || resolve(root, 'apps/web'));
const requireWeb = createRequire(resolve(web, 'package.json'));
const { EncryptJWT } = await import(pathToFileURL(requireWeb.resolve('jose')).href);
const port = Number(process.env.ROUND14_EXPERIENCE_WEB_PORT || 3337);
assert(Number.isInteger(port) && port >= 1024 && port <= 65535, 'A bounded unprivileged loopback port is required');
const origin = `http://127.0.0.1:${port}`;
const personId = '11111111-1111-4111-8111-111111111111';
const key = Buffer.alloc(32, 57);
let mode = 'operator', accessCalls = 0, accessDelay = 0;
const checks = [], pageErrors = [], requests = [];
const expectedChecks = 27;
const api = createServer(async (req, res) => {
  res.setHeader('content-type', 'application/json');
  res.setHeader('cache-control', 'private, no-store');
  const json = (status, body) => { res.statusCode = status; res.end(JSON.stringify(body)); };
  if (req.headers.authorization !== 'Bearer round14-experience-fixture-only') return json(401, { error: 'fixture_token_required' });
  requests.push({ method: req.method, path: req.url });
  if (req.method !== 'GET') return json(405, { error: 'fixture_read_only' });
  if (req.url === '/v1/me') return json(200, { contract: 'accesslobby.identity.v0.1', person: { id: personId, status: 'active' } });
  if (req.url === '/v1/contexts') return json(200, { person: { id: personId }, contexts: [{ type: 'personal' }], invitations: [] });
  if (req.url === '/v1/applications/visible') return json(200, { contract: 'accesslobby.applications.v0.1', applications: [] });
  if (req.url === '/v1/admin/access') {
    accessCalls++;
    const selected = mode;
    if (accessDelay) await new Promise(resolve => setTimeout(resolve, accessDelay));
    if (selected === 'unavailable') return json(503, { error: 'fixture_unavailable' });
    if (selected === 'step-up') return json(403, { error: 'operator_step_up_required' });
    if (selected !== 'operator') return json(403, { error: 'operator_permission_denied' });
    return json(200, { contract: 'accesslobby.admin.v0.1', roles: ['support_reader'], capabilities: { read: true, reviewApplications: false } });
  }
  return json(404, { error: 'fixture_route_missing' });
});
api.listen(0, '127.0.0.1'); await once(api, 'listening');
const apiOrigin = `http://127.0.0.1:${api.address().port}`;
const output = resolve(web, '.next/standalone/apps/web');
cpSync(resolve(web, 'public'), resolve(output, 'public'), { recursive: true });
cpSync(resolve(web, '.next/static'), resolve(output, '.next/static'), { recursive: true });
const server = spawn(process.execPath, [resolve(output, 'server.js')], {
  cwd: root,
  env: { ...process.env, WEB_BASE_URL: origin, API_INTERNAL_URL: apiOrigin,
    OIDC_ISSUER: `${apiOrigin}/iam`, OIDC_CLIENT_ID: 'accesslobby-web',
    SESSION_SECRET: key.toString('base64url'), PUBLIC_REGISTRATION_ENABLED: 'false',
    NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverOutput = '', browser;
server.stdout.on('data', chunk => { serverOutput += chunk; });
server.stderr.on('data', chunk => { serverOutput += chunk; });
const session = await new EncryptJWT({ accessToken: 'round14-experience-fixture-only' })
  .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setIssuedAt().setExpirationTime('1h').encrypt(key);
const sessionCookie = { name: 'al-session', value: session, url: origin, httpOnly: true, sameSite: 'Lax' };
const artifactDirectory = resolve(root, 'artifacts/round14-experience');
mkdirSync(artifactDirectory, { recursive: true });
async function check(name, run) {
  try { await run(); checks.push({ name, passed: true }); console.log(`PASS ${name}`); }
  catch (error) { checks.push({ name, passed: false, reason: String(error) }); console.error(`FAIL ${name}: ${error}`); }
}
async function contextAt(width, authenticated = true, fault, storedTheme) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
  if (authenticated) await context.addCookies([sessionCookie]);
  if (fault) await context.addInitScript(({ fault, storedTheme }) => {
    if (storedTheme) window.localStorage.setItem('accesslobby-theme', storedTheme);
    if (fault === 'getter') Object.defineProperty(window, 'localStorage', {
      configurable: true, get() { throw new DOMException('Fixture preference storage unavailable', 'SecurityError'); },
    });
    else {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'accesslobby-theme') throw new DOMException('Fixture preference write unavailable', 'QuotaExceededError');
        return original.call(this, key, value);
      };
    }
  }, { fault, storedTheme });
  const page = await context.newPage(); page.setDefaultTimeout(8000);
  page.on('pageerror', error => pageErrors.push({ message: String(error), path: new URL(page.url()).pathname }));
  return { context, page };
}
function menu(page, width) {
  return width < 768
    ? page.getByRole('navigation', { name: 'Mobile account navigation', exact: true }).locator('.mobile-more')
    : page.locator('.header-actions .account-menu').filter({ visible: true });
}
async function openMenu(page, width) {
  const selected = menu(page, width), summary = selected.locator('summary');
  await summary.focus(); await page.keyboard.press('Enter');
  assert.equal(await selected.getAttribute('open'), '');
  return selected;
}
async function waitForTheme(page, choice) {
  const label = `Color theme: ${choice}. Activate to switch theme.`;
  const expectedTheme = choice === 'system' ? null : choice;
  await page.waitForFunction(({ label, expectedTheme }) =>
    document.documentElement.getAttribute('data-theme') === expectedTheme &&
    [...document.querySelectorAll('button.theme-toggle')].some(button =>
      button.getAttribute('aria-label') === label && button.getClientRects().length > 0),
  { label, expectedTheme });
  await page.getByRole('button', { name: label, exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.locator('html').getAttribute('data-theme'), expectedTheme);
}
try {
  let listening = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error(`Owned web server exited before readiness: ${server.exitCode}`);
    try { listening = (await fetch(origin + '/manifest.webmanifest')).ok; } catch { /* wait only for our server */ }
    if (listening) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(listening, 'Owned production web server must become ready');
  browser = await chromium.launch({ ...(process.env.UI_BROWSER_EXECUTABLE ? {
    executablePath: process.env.UI_BROWSER_EXECUTABLE, args: ['--no-sandbox', '--disable-dev-shm-usage'],
  } : {}) });

  await check('three responsive operator placements share one render-local access request', async () => {
    mode = 'operator';
    const { context } = await contextAt(1366);
    try {
      const before = accessCalls;
      const response = await context.request.get(origin + '/account');
      assert.equal(response.status(), 200); await response.body();
      assert.equal(accessCalls - before, 1);
      assert.match(response.headers()['cache-control'] || '', /no-store/);
    } finally { await context.close(); }
  });
  for (const width of [390, 768, 1366]) {
    await check(`operator can discover and keyboard-open the console at ${width}px`, async () => {
      mode = 'operator';
      const { context, page } = await contextAt(width);
      try {
        await page.goto(origin + '/account'); await page.getByRole('heading', { name: "You're signed in", exact: true }).waitFor();
        const selected = await openMenu(page, width);
        const link = selected.getByRole('link', { name: 'Operator console', exact: true });
        await link.waitFor({ state: 'visible' }); assert.equal(await link.getAttribute('href'), '/admin');
        await link.focus(); await page.keyboard.press('Enter');
        await page.getByRole('heading', { name: 'Operator console', exact: true }).waitFor();
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      } finally { await context.close(); }
    });
    for (const state of ['ordinary', 'revoked', 'unavailable']) {
      await check(`${state} access cannot obtain an operator navigation link at ${width}px`, async () => {
        mode = state;
        const { context, page } = await contextAt(width);
        try {
          await page.goto(origin + '/account'); await page.getByRole('heading', { name: "You're signed in", exact: true }).waitFor();
          await openMenu(page, width);
          assert.equal(await page.locator('a[href="/admin"]').count(), 0);
          await page.goto(origin + '/admin');
          await page.getByRole('heading', { name: state === 'unavailable' ? 'Operator access could not be checked' : 'Operator access required', exact: true }).waitFor();
        } finally { await context.close(); }
      });
    }
  }
  await check('existing step-up remedy remains discoverable from the mobile menu', async () => {
    mode = 'step-up';
    const { context, page } = await contextAt(390);
    try {
      await page.goto(origin + '/account');
      await page.getByRole('heading', { name: "You're signed in", exact: true }).waitFor();
      const selected = await openMenu(page, 390);
      await selected.getByRole('link', { name: 'Operator console', exact: true }).click();
      await page.getByRole('heading', { name: 'Verify operator access', exact: true }).waitFor();
    } finally { await context.close(); }
  });
  await check('a delayed navigation hint does not hide the account content', async () => {
    mode = 'operator'; accessDelay = 1200;
    const { context, page } = await contextAt(390);
    try {
      await page.goto(origin + '/account', { waitUntil: 'commit' });
      await page.getByRole('heading', { name: 'Your account', exact: true }).waitFor({ state: 'visible', timeout: 800 });
      await page.getByRole('heading', { name: "You're signed in", exact: true }).waitFor({ state: 'visible', timeout: 800 });
      const selected = await openMenu(page, 390);
      await selected.getByRole('link', { name: 'Operator console', exact: true }).waitFor({ state: 'visible' });
    } finally { accessDelay = 0; await context.close(); }
  });
  await check('a visible old navigation link cannot preserve revoked console access', async () => {
    mode = 'operator';
    const { context, page } = await contextAt(390);
    try {
      await page.goto(origin + '/account');
      await page.getByRole('heading', { name: "You're signed in", exact: true }).waitFor();
      const selected = await openMenu(page, 390);
      const link = selected.getByRole('link', { name: 'Operator console', exact: true }); await link.waitFor();
      mode = 'revoked'; await link.click();
      await page.getByRole('heading', { name: 'Operator access required', exact: true }).waitFor();
    } finally { await context.close(); }
  });
  for (const fault of ['getter', 'writer']) for (const authenticated of [false, true]) {
    await check(`blocked preference ${fault} preserves ${authenticated ? 'account' : 'public'} controls and current theme`, async () => {
      mode = 'ordinary';
      const { context, page } = await contextAt(390, authenticated, fault);
      try {
        const previousErrors = pageErrors.length;
        await page.goto(origin + (authenticated ? '/account' : '/'));
        if (authenticated) await page.getByRole('heading', { name: "You're signed in", exact: true }).waitFor();
        await page.getByRole('button', { name: 'Color theme: system. Activate to switch theme.', exact: true }).click();
        await waitForTheme(page, 'light');
        await page.getByRole('button', { name: 'Color theme: light. Activate to switch theme.', exact: true }).click();
        await waitForTheme(page, 'dark');
        await page.evaluate(() => { window.round14ExperienceNavigation = 'preserve-document-preference'; });
        if (authenticated) await page.getByRole('link', { name: 'View identity', exact: true }).click();
        else await page.getByRole('link', { name: 'Privacy information', exact: true }).click();
        await page.waitForURL('**/' + (authenticated ? 'identity' : 'privacy'));
        await waitForTheme(page, 'dark');
        assert.equal(await page.evaluate(() => window.round14ExperienceNavigation), 'preserve-document-preference');
        assert.equal(pageErrors.length, previousErrors);
        const cookies = await context.cookies();
        assert.equal(cookies.find(cookie => cookie.name === 'al-session')?.value, authenticated ? session : undefined);
      } finally { await context.close(); }
    });
  }
  for (const stored of ['light', 'dark']) for (const authenticated of [false, true]) {
    const selected = stored === 'light' ? 'dark' : 'system';
    await check(`denied preference writes retain ${selected} over stale ${stored} storage on ${authenticated ? 'account' : 'public'} client navigation`, async () => {
      mode = 'ordinary';
      const { context, page } = await contextAt(390, authenticated, 'writer', stored);
      try {
        const previousErrors = pageErrors.length;
        await page.goto(origin + (authenticated ? '/account' : '/'));
        if (authenticated) await page.getByRole('heading', { name: "You're signed in", exact: true }).waitFor();
        await page.getByRole('button', { name: `Color theme: ${stored}. Activate to switch theme.`, exact: true }).click();
        await waitForTheme(page, selected);
        assert.equal(await page.evaluate(() => localStorage.getItem('accesslobby-theme')), stored, 'The old persisted choice must actually remain unchanged');
        await page.evaluate(() => { window.round14ExperienceNavigation = 'seeded-write-refusal'; });
        if (authenticated) await page.getByRole('link', { name: 'View identity', exact: true }).click();
        else await page.getByRole('link', { name: 'Privacy information', exact: true }).click();
        await page.waitForURL('**/' + (authenticated ? 'identity' : 'privacy'));
        await waitForTheme(page, selected);
        assert.equal(await page.evaluate(() => window.round14ExperienceNavigation), 'seeded-write-refusal');
        assert.equal(await page.evaluate(() => localStorage.getItem('accesslobby-theme')), stored);
        assert.equal(pageErrors.length, previousErrors);
        assert.equal((await context.cookies()).find(cookie => cookie.name === 'al-session')?.value, authenticated ? session : undefined);
      } finally { await context.close(); }
    });
  }
  for (const fault of [undefined, 'getter']) {
    await check(`lightweight browsing is reversible with ${fault ? 'blocked' : 'available'} storage`, async () => {
      const { context, page } = await contextAt(390, false, fault);
      try {
        await page.goto(origin + '/help#display');
        const control = page.getByRole('combobox', { name: 'Browsing mode' });
        await control.selectOption('lightweight');
        await page.waitForFunction(() => document.documentElement.dataset.browsing === 'lightweight');
        await page.getByRole('link', { name: 'Privacy information', exact: true }).click();
        await page.getByRole('link', { name: 'Display and data use', exact: true }).click();
        assert.equal(await control.inputValue(), 'lightweight');
        if (!fault) {
          await page.reload();
          await page.waitForFunction(() => document.documentElement.dataset.browsing === 'lightweight');
          assert.equal(await control.inputValue(), 'lightweight');
        }
        await control.selectOption('system');
        await page.waitForFunction(() => !document.documentElement.hasAttribute('data-browsing'));
        if (!fault) assert.equal(await page.evaluate(() => localStorage.getItem('accesslobby-browsing-mode')), null);
      } finally { await context.close(); }
    });
  }
  await check('without JavaScript the ordinary public sign-in entry remains a native link', async () => {
    const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block' });
    try {
      const page = await context.newPage(); await page.goto(origin);
      await page.getByRole('heading', { name: 'Your identity. Your apps. One sign-in.', exact: true }).waitFor();
      assert.equal(await page.getByRole('link', { name: 'Sign in', exact: true }).first().getAttribute('href'), '/auth/login');
    } finally { await context.close(); }
  });
  assert.equal(pageErrors.length, 0, 'The production browser must have no unhandled page errors');
  assert(requests.every(request => request.method === 'GET'), 'This fixture never mutates the synthetic identity API');
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  if (server.exitCode === null) await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 3000))]);
  if (server.exitCode === null) server.kill('SIGKILL');
  await new Promise(resolve => api.close(resolve));
  const report = { contract: 'accesslobby.round14-experience-browser.v1', passed: checks.length === expectedChecks && checks.every(check => check.passed) && pageErrors.length === 0,
    checks, pageErrors, scope: 'compiled production UI with loopback-only synthetic identity API',
    sourceCodeExecutedFrom: web, liveChanges: false, physicalDeviceAccepted: false, productionAccepted: false };
  writeFileSync(resolve(artifactDirectory, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
if (checks.length !== expectedChecks || checks.some(check => !check.passed)) throw new Error('Round14 experience browser qualification failed');
