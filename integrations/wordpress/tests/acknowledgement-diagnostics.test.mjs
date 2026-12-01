import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { chromium } from 'playwright';
import { captureAcknowledgementState } from './acknowledgement-diagnostics.mjs';

test('actual DOM diagnostics distinguish checked, disabled, covered, hidden, duplicate and absent controls without private values', async () => {
  const secret = 'private-fixture-sentinel', input = '<input type="checkbox" name="accesslobby_sso[ack_unlinked]" value="' + secret + '">';
  const server = createServer((_request, response) => response.end('<!doctype html><html><body><label>' + input + 'Acknowledgement</label><input value="' + secret + '"></body></html>'));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.ALWP_CHROMIUM || undefined, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    const base = 'http://127.0.0.1:' + server.address().port;
    await page.goto(base + '/wp-admin/options-general.php?page=accesslobby-sso&nonce=' + secret);
    const read = () => captureAcknowledgementState(page, 'ack_unlinked', 1000);
    const normal = await read();
    assert.deepEqual(normal, { count: 1, visible: true, enabled: true, checked: false, documentReadyState: 'complete', pageCategory: 'settings', inViewport: true, hitOwnControlOrLabel: true });
    await page.locator('input[type=checkbox]').check(); assert.equal((await read()).checked, true);
    await page.evaluate(() => document.querySelector('input[type=checkbox]').disabled = true); assert.equal((await read()).enabled, false);
    await page.evaluate(() => { const overlay = document.createElement('div'); overlay.id = 'cover'; overlay.style = 'position:fixed;inset:0;z-index:999'; document.body.append(overlay); });
    const covered = await read(); assert.equal(covered.visible, true); assert.equal(covered.hitOwnControlOrLabel, false);
    await page.evaluate(() => { document.querySelector('#cover').remove(); document.querySelector('label').style.display = 'none'; });
    const hidden = await read(); assert.equal(hidden.visible, false); assert.equal(hidden.inViewport, false);
    await page.evaluate(() => { const label = document.querySelector('label'); label.style = 'position:absolute;top:2000px'; });
    assert.equal((await read()).inViewport, false);
    await page.evaluate(() => document.body.append(document.querySelector('input[type=checkbox]').cloneNode()));
    assert.equal((await read()).count, 2);
    await page.evaluate(() => document.querySelectorAll('input[type=checkbox]').forEach(input => input.remove()));
    assert.equal((await read()).count, 0);
    await page.goto(base + '/wp-login.php?nonce=' + secret); assert.equal((await read()).pageCategory, 'login');
    await page.goto(base + '/elsewhere?nonce=' + secret); assert.equal((await read()).pageCategory, 'other');
    assert(!JSON.stringify([normal, covered, await read()]).includes(secret));
  } finally {
    try { await browser?.close(); } finally { await new Promise(resolve => server.close(resolve)); }
  }
});

test('diagnostic exceptions and missing replies produce bounded null evidence without exposing errors', async () => {
  assert.equal(await captureAcknowledgementState({ evaluate: async () => { throw new Error('private browser failure'); } }, 'ack_privileged'), null);
  const started = performance.now();
  assert.equal(await captureAcknowledgementState({ evaluate: () => new Promise(() => {}) }, 'ack_invalidate', 10), null);
  assert(performance.now() - started < 1000);
  await assert.rejects(captureAcknowledgementState({ evaluate: () => assert.fail('Invalid key reached browser') }, 'foreign'), /invalid_acknowledgement_diagnostic_input/);
});
