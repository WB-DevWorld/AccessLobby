#!/usr/bin/env node
/** Production Next presentation/native-POST fixture; synthetic loopback API only.
 * Run after the integrated web build. This is not live IAM or host acceptance. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..'), web = resolve(root, 'apps/web');
const requireWeb = createRequire(resolve(web, 'package.json'));
const { EncryptJWT } = await import(pathToFileURL(requireWeb.resolve('jose')).href);
const origin = 'http://127.0.0.1:3437', apiOrigin = 'http://127.0.0.1:3237';
const key = Buffer.alloc(32, 64), personId = '11111111-1111-4111-8111-111111111111', targetPerson = '44444444-4444-4444-8444-444444444444';
const id = n => `70000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const hash = 'a'.repeat(64), at = '2026-12-01T19:00:00.000Z';
const applications = Array.from({ length: 31 }, (_, i) => ({ id: id(i + 1), clientId: `portfolio-${i + 1}`,
  name: i === 0 ? 'Guided integration' : i === 1 ? 'Granted portal' : `Portfolio app ${i + 1}`,
  platform: 'web', status: i === 0 ? 'requested' : i === 1 ? 'active' : 'cancelled', visibility: 'hidden', admission: 'grant_required', createdAt: at }));
let mode = 'domain', unavailable = false, legacyReads = 0;
const mutations = [], results = [], pageErrors = [];
const appDetail = app => ({ ...app, trustClass: app.status === 'active' ? 'first_party' : 'unreviewed',
  redirectUri: 'https://progress.invalid/callback', logoutUri: 'https://progress.invalid/', backchannelLogoutUri: null,
  originVerificationHost: '_accesslobby-verify.progress.invalid', originVerificationValue: 'accesslobby-verify=' + 'p'.repeat(43),
  originVerifiedAt: app.status === 'active' || mode !== 'domain' ? at : null,
  configurationHash: hash, reviewDecision: ['approved', 'stale', 'queued'].includes(mode) ? 'approved' : null });
const api = createServer(async (req, res) => {
  const json = (value, status = 200) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
  if (req.headers.authorization !== 'Bearer registry-ui-only') return json({ error: 'fixture_token_required' }, 401);
  const url = new URL(req.url, apiOrigin), path = url.pathname;
  if (path === '/v1/me') return json({ contract: 'accesslobby.identity.v0.1', person: { id: personId, status: 'active' } });
  if (path === '/v1/admin/access') return json({ error: 'operator_access_denied' }, 403);
  if (path === '/v1/applications/mine') { legacyReads++; return json({ error: 'legacy_route_must_not_be_used' }, 500); }
  if (path === '/v1/applications/mine-page') {
    if (unavailable) return json({ error: 'fixture_unavailable' }, 503);
    const q = url.searchParams.get('q') ?? '', status = url.searchParams.get('status') || null, after = url.searchParams.get('after');
    const filtered = applications.filter(app => (!status || app.status === status) && `${app.name} ${app.clientId}`.toLowerCase().includes(q.toLowerCase()));
    const remaining = filtered.filter(app => !after || app.id > after), page = remaining.slice(0, 25);
    return json({ contract: 'accesslobby.owned-applications-page.v0.1', applications: page,
      nextCursor: remaining.length > 25 ? page.at(-1).id : null, query: { q, status } });
  }
  const app = applications.find(item => path === `/v1/applications/${item.id}` || path.startsWith(`/v1/applications/${item.id}/`));
  if (!app) return json({ error: 'fixture_missing' }, 404);
  if (req.method !== 'GET') {
    let raw = ''; for await (const chunk of req) raw += chunk;
    mutations.push({ path, method: req.method, body: raw ? JSON.parse(raw) : null });
    if (path.endsWith('/verify-origin')) { mode = 'review'; return json({ applicationId: app.id, originVerified: true, originVerificationHost: '_accesslobby-verify.progress.invalid' }); }
    if (path.endsWith('/grants') && req.method === 'POST') return json({ applicationId: app.id, personId: targetPerson, status: 'active', expiresAt: null }, 201);
    return json({ error: 'fixture_mutation_missing' }, 404);
  }
  if (path.endsWith('/progress')) {
    if (mode === 'unavailable' && app.id === id(1)) return json({ error: 'fixture_unavailable' }, 503);
    const approved = ['approved', 'stale', 'queued'].includes(mode) && app.id === id(1), current = approved && mode !== 'stale';
    return json({ contract: 'accesslobby.owner-application-progress.v0.1', applicationId: app.id, configurationHash: hash,
      registryStatus: app.status, configurationValid: true,
      phase: app.status === 'active' ? 'active' : mode === 'domain' ? 'domain_required' : mode === 'queued' ? 'activation_queued' : current ? 'ready_for_operator' : 'review_required',
      recordedProof: { recordedAt: appDetail(app).originVerifiedAt, matchesCurrentCallback: appDetail(app).originVerifiedAt !== null },
      review: approved ? { recordedDecision: 'approved', configurationMatches: true, independent: true, authorizationCurrent: current } : null,
      approvalCurrent: current, activation: mode === 'queued' && app.id === id(1) ? { state: 'queued', configurationMatches: true, current: true } : null,
      canManageEntry: app.status === 'active', freshDnsChecked: false, consumerUsabilityChecked: false });
  }
  if (path.endsWith('/grants')) return json({ contract: 'accesslobby.application-grants.v0.1', application: {
    id: app.id, clientId: app.clientId, name: app.name, status: 'active', trustClass: 'first_party', admission: 'grant_required' }, grants: [], nextCursor: null });
  return json({ contract: 'accesslobby.application-lifecycle.v0.1', application: appDetail(app) });
});
api.listen(3237, '127.0.0.1'); await once(api, 'listening');
const output = resolve(web, '.next/standalone/apps/web');
cpSync(resolve(web, 'public'), resolve(output, 'public'), { recursive: true });
cpSync(resolve(web, '.next/static'), resolve(output, '.next/static'), { recursive: true });
const server = spawn(process.execPath, [resolve(output, 'server.js')], { cwd: root, env: { ...process.env, NODE_ENV: 'production',
  WEB_BASE_URL: origin, API_INTERNAL_URL: apiOrigin, OIDC_ISSUER: `${apiOrigin}/iam`, OIDC_CLIENT_ID: 'accesslobby-web',
  SESSION_SECRET: key.toString('base64url'), PUBLIC_REGISTRATION_ENABLED: 'false', HOSTNAME: '127.0.0.1', PORT: '3437' }, stdio: ['ignore', 'pipe', 'pipe'] });
let diagnostic = ''; server.stdout.on('data', chunk => { diagnostic += chunk; }); server.stderr.on('data', chunk => { diagnostic += chunk; });
let browser;
async function check(name, fn) { await fn(); results.push({ name, passed: true }); console.log(`PASS ${name}`); }
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(origin + '/manifest.webmanifest')).ok) { ready = true; break; } } catch {}
    if (server.exitCode !== null) throw new Error(diagnostic);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(ready, 'owned web server ready');
  browser = await chromium.launch({ ...(process.env.UI_BROWSER_EXECUTABLE ? { executablePath: process.env.UI_BROWSER_EXECUTABLE,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] } : {}) });
  const context = await browser.newContext({ serviceWorkers: 'block' }), page = await context.newPage();
  page.setDefaultTimeout(8000); page.on('pageerror', error => pageErrors.push(String(error)));
  await check('signed-out owner pages do not assert owned applications', async () => {
    for (const path of ['/apps/manage', `/apps/manage/${id(1)}`]) {
      await page.goto(origin + path); await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
      assert.equal(await page.getByRole('heading', { name: 'Guided integration', exact: true }).count(), 0);
    }
  });
  const token = await new EncryptJWT({ accessToken: 'registry-ui-only' }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setIssuedAt().setExpirationTime('1h').encrypt(key);
  await context.addCookies([{ name: 'al-session', value: token, url: origin, httpOnly: true, sameSite: 'Lax' }]);
  await check('portfolio native search/filter/pagination is bounded and never falls back to legacy', async () => {
    await page.goto(origin + '/apps/manage');
    await page.getByRole('heading', { name: 'Portfolio app 25', exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Portfolio app 31', exact: true }).count(), 0);
    await page.getByRole('link', { name: 'Next page', exact: true }).click();
    await page.getByRole('heading', { name: 'Portfolio app 31', exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Guided integration', exact: true }).count(), 0);
    await page.getByLabel('Application name or client ID', { exact: true }).fill('Portfolio app 31');
    await page.getByRole('button', { name: 'Filter applications', exact: true }).click();
    await page.getByRole('heading', { name: 'Portfolio app 31', exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.has('after'), false);
    await page.getByLabel('Application name or client ID', { exact: true }).fill('');
    await page.getByLabel('Status', { exact: true }).selectOption('active');
    await page.getByRole('button', { name: 'Filter applications', exact: true }).click();
    await page.getByRole('heading', { name: 'Granted portal', exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Portfolio app 31', exact: true }).count(), 0);
    unavailable = true; await page.reload(); await page.getByRole('heading', { name: 'Your applications cannot be checked', exact: true }).waitFor();
    unavailable = false; assert.equal(legacyReads, 0); assert.equal(mutations.length, 0);
  });
  await check('owner progress reaches the existing deliberate DNS action', async () => {
    mode = 'domain'; await page.goto(`${origin}/apps/manage/${id(1)}`);
    await page.getByText('Verify your domain', { exact: true }).waitFor();
    await page.getByRole('link', { name: 'Go to domain verification', exact: true }).click();
    await page.getByRole('button', { name: 'Verify DNS record', exact: true }).click();
    await page.waitForURL('**/apps/manage?notice=verified');
    assert.deepEqual(mutations.at(-1), { path: `/v1/applications/${id(1)}/verify-origin`, method: 'POST', body: null });
    await page.goto(`${origin}/apps/manage/${id(1)}`); await page.getByText('Independent review required', { exact: true }).waitFor();
  });
  await check('owner progress distinguishes current review, changed authority, queue and unavailable snapshots', async () => {
    mode = 'approved'; await page.reload(); await page.getByText('Ready for the operator’s activation step', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: /^activate(?:\s|$)/i }).count(), 0);
    mode = 'stale'; await page.reload(); await page.getByText('Independent review required', { exact: true }).waitFor();
    await page.getByText('Independent review: Approval is recorded, but is no longer current for this request.', { exact: true }).waitFor();
    mode = 'queued'; await page.reload(); await page.getByText('Activation queued', { exact: true }).waitFor();
    mode = 'unavailable'; await page.reload(); await page.getByRole('alert').filter({ hasText: 'Current progress could not be confirmed' }).waitFor();
    assert.equal(await page.getByText('Ready for the operator’s activation step', { exact: true }).count(), 0);
  });
  await check('registered detail links to existing grant form and native POST works with scripts disabled', async () => {
    mode = 'review'; await page.goto(`${origin}/apps/manage/${id(2)}`);
    await page.getByText('Registration active', { exact: true }).waitFor();
    await page.getByRole('link', { name: 'Manage entry grants', exact: true }).click();
    await page.getByLabel('Person ID', { exact: true }).fill(targetPerson);
    const button = page.getByRole('button', { name: 'Grant or renew entry', exact: true }); await button.scrollIntoViewIfNeeded();
    const box = await button.boundingBox(), protocol = await context.newCDPSession(page);
    await protocol.send('Emulation.setScriptExecutionDisabled', { value: true });
    const before = mutations.length; await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForURL(`**/apps/manage/${id(2)}/grants?notice=granted`, { waitUntil: 'commit' });
    assert.equal(mutations.length, before + 1); assert.deepEqual(mutations.at(-1), { path: `/v1/applications/${id(2)}/grants`, method: 'POST', body: { personId: targetPerson } });
    await protocol.send('Emulation.setScriptExecutionDisabled', { value: false });
  });
  await check('new owner views remain usable at mobile widths without hydration errors', async () => {
    mode = 'stale';
    for (const width of [360, 390, 1280]) for (const path of ['/apps/manage', `/apps/manage/${id(1)}`]) {
      await page.setViewportSize({ width, height: 900 }); await page.goto(origin + path);
      await page.getByRole('heading', { name: path.endsWith('/manage') ? 'Developer tools' : 'Guided integration', exact: true }).waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${path} overflow at${width}`);
    }
    assert.deepEqual(pageErrors, []); assert.equal(legacyReads, 0);
  });
  const target = resolve(root, 'artifacts/round14-registry'); mkdirSync(target, { recursive: true });
  writeFileSync(resolve(target, 'report.json'), JSON.stringify({ contract: 'accesslobby.round14-registry-ui.v1', passed: true,
    checks: results, scope: 'production Next presentation and native POST with synthetic loopback API; no live IAM/host evidence', liveChanges: false }, null, 2) + '\n');
} finally {
  if (browser) await browser.close(); server.kill('SIGTERM'); api.close();
}
