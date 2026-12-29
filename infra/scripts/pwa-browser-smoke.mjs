#!/usr/bin/env node
/** Production-build, same-origin installed-worker/offline/update smoke. No IAM credentials required. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const web = resolve(process.env.PWA_SMOKE_WEB_DIR || resolve(root, 'apps/web'));
const output = resolve(web, '.next/standalone/apps/web');
const bin = resolve(output, 'server.js');
const port = 4177;
const origin = `http://127.0.0.1:${port}`;
let server;
let browser;
const retainedAssets = [
  { path: '/_next/static/chunks/round17-retained-a1b2c3.js', body: '/* owned previous-build JavaScript */' },
  { path: '/_next/static/chunks/round17-retained-a1b2c3.css', body: '/* owned previous-build stylesheet */' },
];

// Match the Dockerfile's runtime filesystem when running the standalone build locally.
mkdirSync(resolve(output, '.next'), { recursive: true });
cpSync(resolve(web, 'public'), resolve(output, 'public'), { recursive: true });
cpSync(resolve(web, '.next/static'), resolve(output, '.next/static'), { recursive: true });

async function start(sha) {
  const child = spawn(process.execPath, [bin], {
    cwd: root,
    env: { ...process.env, GIT_SHA: sha, WEB_BASE_URL: origin,
      OIDC_ISSUER: 'http://127.0.0.1:8080/realms/accesslobby-first-party',
      OIDC_CLIENT_ID: 'accesslobby-web', SESSION_SECRET: Buffer.alloc(32, 4).toString('base64url'),
      API_INTERNAL_URL: 'http://127.0.0.1:3001', NODE_ENV: 'production',
      HOSTNAME: '127.0.0.1', PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`Next exited: ${output.slice(-1200)}`);
    try { if ((await fetch(`${origin}/manifest.webmanifest`)).ok) return child; } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  child.kill('SIGTERM');
  throw new Error(`Next did not start: ${output.slice(-1200)}`);
}

async function stop(child) {
  if (!child || child.exitCode !== null) return;
  const done = once(child, 'exit');
  child.kill('SIGTERM');
  await done;
}

try {
  for (const asset of retainedAssets) writeFileSync(resolve(output, '.next/static', asset.path.slice('/_next/static/'.length)), asset.body);
  server = await start('a'.repeat(40));
  browser = await chromium.launch({ executablePath: process.env.UI_BROWSER_EXECUTABLE || undefined });
  const context = await browser.newContext({ serviceWorkers: 'allow' });
  const page = await context.newPage();
  const manifest = await (await fetch(`${origin}/manifest.webmanifest`)).json();
  assert.equal(manifest.name, 'AccessLobby');
  assert.equal(manifest.display, 'standalone');
  for (const icon of manifest.icons) assert.equal((await fetch(`${origin}${icon.src}`)).status, 200);
  const workerResponse = await fetch(`${origin}/sw.js`);
  assert.match(workerResponse.headers.get('cache-control') ?? '', /no-store/);
  assert.match(workerResponse.headers.get('content-type') ?? '', /javascript/);
  assert.match(await workerResponse.text(), /const BUILD_ID = "a{40}"/);
  await page.goto(origin);
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 15000 });
  for (const asset of retainedAssets) {
    assert.equal(await page.evaluate(async path => (await fetch(path)).text(), asset.path), asset.body);
    await page.waitForFunction(async ({ path, body }) => {
      const cache = await caches.open('accesslobby-static-' + 'a'.repeat(40));
      return (await (await cache.match(path))?.text()) === body;
    }, asset);
  }

  await page.goto(`${origin}/account`);
  assert.match((await page.request.get(`${origin}/account`)).headers()['cache-control'] ?? '', /no-store/);
  const keys = await page.evaluate(async () => {
    const names = await caches.keys();
    return (await Promise.all(names.map(async name => (await (await caches.open(name)).keys()).map(item => new URL(item.url).pathname)))).flat();
  });
  assert(keys.includes('/offline.html'));
  assert(keys.every(path => path === '/offline.html' || path.startsWith('/icons/') || path.startsWith('/_next/static/')));

  // CacheStorage is shared by same-origin applications. A failed owned
  // precache must never turn another app's document into our offline screen.
  await page.evaluate(async () => {
    const owned = await caches.open('accesslobby-static-' + 'a'.repeat(40));
    await owned.delete('/offline.html');
    const unrelated = await caches.open('unrelated-pwa-owned-smoke-fixture');
    await unrelated.put('/offline.html', new Response('<h1>Unrelated cached account fixture</h1>', {
      headers: { 'content-type': 'text/html' },
    }));
  });
  await context.setOffline(true);
  const isolatedFallback = await page.goto(`${origin}/account`);
  assert.equal(isolatedFallback.status(), 503, 'Missing owned shell uses a neutral no-store fallback');
  await page.getByRole('heading', { name: 'Connection required' }).waitFor();
  assert.equal(await page.getByText('Unrelated cached account fixture').count(), 0);
  await context.setOffline(false);
  await page.goto(origin);
  await page.evaluate(async () => {
    await (await caches.open('accesslobby-static-' + 'a'.repeat(40))).add('/offline.html');
    await caches.delete('unrelated-pwa-owned-smoke-fixture');
  });

  await context.setOffline(true);
  await page.goto(`${origin}/account`);
  await page.getByRole('heading', { name: 'Connection required' }).waitFor();
  assert.equal(await page.getByText('Sign in to continue').count(), 0);
  await page.goto(origin);
  await page.getByRole('heading', { name: 'Connection required' }).waitFor();
  await context.setOffline(false);
  await page.getByRole('link', { name: 'Retry connection' }).click();
  await page.getByRole('heading', { name: 'One account for your apps.', exact: true }).waitFor();

  await page.goto(`${origin}/account`);
  const peer = await context.newPage(), form = await context.newPage();
  await peer.goto(`${origin}/directory`); await form.goto(`${origin}/recovery/request`);
  for (const open of [page, peer, form]) await open.evaluate(() => { window.pwaSmokeDocument = 'open since the previous release'; });

  await stop(server);
  for (const asset of retainedAssets) rmSync(resolve(output, '.next/static', asset.path.slice('/_next/static/'.length)));
  server = await start('b'.repeat(40));
  // UPD-001: windows that were open before the release are offered it where they are.
  const updateNow = target => target.getByRole('button', { name: 'Update now', exact: true });
  const findRelease = target => target.evaluate(async () => { await (await navigator.serviceWorker.getRegistration()).update(); });
  const waitingWorker = target => target.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration()).waiting));
  const documentMark = target => target.evaluate(() => window.pwaSmokeDocument);
  await findRelease(page);
  for (const open of [page, peer, form]) await updateNow(open).waitFor({ timeout: 15000 });
  assert.equal(await page.locator('.pwa-update').getByText(/home/i).count(), 0);

  // A release that is still being installed: the page stays, and says when to try again.
  await page.route('**/sw.js', route => route.fulfill({ status: 503, body: '' }));
  await updateNow(page).click();
  await page.getByText('AccessLobby cannot be reached right now. Try again in a minute.', { exact: true }).waitFor();
  assert.equal(await documentMark(page), 'open since the previous release');
  assert(await waitingWorker(page), 'Nothing took over');
  await page.unroute('**/sw.js');

  // Typing that cannot be carried over holds the reload, on the page's own real form.
  await form.getByLabel('New email address').fill('ama@example.test');
  await updateNow(form).click();
  await form.getByText('Something on this page is not saved. Save it or leave the page first, then update.', { exact: true }).waitFor();
  assert.equal(await documentMark(form), 'open since the previous release');
  assert.equal(await form.getByLabel('New email address').inputValue(), 'ama@example.test');

  // The update works on the account page while the other windows show other pages.
  await context.addCookies([{ name: 'pwa-smoke-state', value: 'preserved', url: origin, httpOnly: true }]);
  await page.evaluate(() => localStorage.setItem('accesslobby-theme', 'dark'));
  await updateNow(page).click();
  await page.waitForFunction(() => window.pwaSmokeDocument === undefined, null, { timeout: 15000 });
  assert.equal(new URL(page.url()).pathname, '/account', 'The person stays on the page they were on');
  await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  await page.waitForFunction(async () => !(await navigator.serviceWorker.getRegistration()).waiting, null, { timeout: 15000 });
  await updateNow(page).waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => localStorage.getItem('accesslobby-theme')), 'dark');
  assert((await context.cookies()).some(cookie => cookie.name === 'pwa-smoke-state' && cookie.value === 'preserved' && cookie.httpOnly));
  // No other window reloads by itself, and each can still be updated where it is.
  assert.equal(await documentMark(peer), 'open since the previous release');
  assert.equal(await form.getByLabel('New email address').inputValue(), 'ama@example.test');
  for (const asset of retainedAssets) {
    assert.equal((await fetch(origin + asset.path)).status, 404, 'The new deployment no longer serves the previous asset');
    assert.equal(await peer.evaluate(async path => (await fetch(path)).text(), asset.path), asset.body,
      'The unchanged peer document can still load its exact old cached asset through the new worker');
  }
  await updateNow(form).waitFor();
  await form.reload({ waitUntil: 'load' });
  await updateNow(peer).click();
  await peer.waitForFunction(() => window.pwaSmokeDocument === undefined, null, { timeout: 15000 });
  assert.equal(new URL(peer.url()).pathname, '/directory');
  await peer.evaluate(() => { window.pwaSmokeDocument = 'unchanged'; });
  await form.close();
  await stop(server);
  server = await start('c'.repeat(40));
  await peer.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await peer.getByText('Update ready', { exact: true }).waitFor();
  const waitingCacheNames = await peer.evaluate(() => caches.keys());
  assert(waitingCacheNames.includes('accesslobby-static-' + 'c'.repeat(40)));
  assert.equal(await peer.evaluate(() => window.pwaSmokeDocument), 'unchanged');
  for (const asset of retainedAssets) {
    assert.equal((await fetch(origin + asset.path)).status, 404);
    // Isolate Cache Storage retention from the browser's separate HTTP cache.
    assert.equal(await peer.evaluate(async path => (await fetch(path, { cache: 'no-store' })).text(), asset.path), asset.body,
      'Installing waiting generation C must not hide retained A assets from active B');
  }
  assert(await waitingWorker(peer), 'The third worker remains waiting; this control must not activate it to obtain a pass');
  // Any full page load already brings the new release, so the worker follows without a message.
  await peer.goto(`${origin}/help`);
  await peer.waitForFunction(async () => !(await navigator.serviceWorker.getRegistration()).waiting, null, { timeout: 15000 });
  assert.equal(await updateNow(peer).count(), 0, 'A page that is new already asks for nothing');
  // Going back a release is an update too.
  await peer.evaluate(() => { window.pwaSmokeDocument = 'before going back'; });
  await stop(server);
  server = await start('b'.repeat(40));
  await findRelease(peer);
  await updateNow(peer).click();
  await peer.waitForFunction(() => window.pwaSmokeDocument === undefined, null, { timeout: 15000 });
  console.log('PWA_BROWSER_SMOKE_PASS manifest worker offline isolated-offline-cache protected-route update-on-the-same-page unreachable-release unsaved-form-held peer-no-reload state-preserved retained-build-assets waiting-generation-retention quiet-after-page-load going-back');
} finally {
  await browser?.close();
  await stop(server);
  for (const asset of retainedAssets) rmSync(resolve(output, '.next/static', asset.path.slice('/_next/static/'.length)), { force: true });
}
