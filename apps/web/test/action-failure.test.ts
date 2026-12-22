import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { actionFailurePage, sessionUnavailablePage } from '../lib/action-failure';
import { handleContextAction } from '../lib/context-action';

const origin = 'https://web.example';

test('a refused form opens as a page that says nothing changed, with a way on', async () => {
  for (const [reason, status, title] of [['Account unavailable', 503, 'We could not save that'],
    ['Operator access required', 403, 'You cannot make this change'], ['Origin rejected', 403, 'That form did not come from AccessLobby'],
    ['Invalid account action', 400, 'That form could not be used'], ['Organization unavailable', 404, 'That item is not available'],
    ['Method not allowed', 405, 'Use the form on the page']] as const) {
    const page = actionFailurePage(reason, status, { 'cache-control': 'private, no-store, max-age=0' }), html = await page.text();
    assert.equal(page.status, status);
    assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.match(page.headers.get('cache-control')!, /no-store/);
    assert.equal(page.headers.get('x-accesslobby-action-error'), reason);
    assert.ok(html.includes(`<h1>${title}</h1>`), reason);
    assert.match(html, /[Nn]othing was changed/);
    assert.match(html, /href="\/account"/); assert.match(html, /href="\/help"/);
    assert.doesNotMatch(html, /<script/);
    // Inline styles are refused by the site's policy, so the page must use its public stylesheet.
    assert.doesNotMatch(html, /<style|style="/); assert.match(html, /href="\/plain-page\.css"/);
    assert.match(page.headers.get('content-security-policy')!, /style-src 'self'/);
  }
});

test('an outage while sending a form is not a bare line of text', async () => {
  const response = await handleContextAction(new Request(`${origin}/contexts/action`, { method: 'POST',
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: 'intent=create&name=Example' }), origin,
  { getIdentity: async () => { throw new Error('private-network-value'); }, api: async () => { throw new Error('not reached'); } } as never);
  assert.equal(response.status, 503);
  const html = await response.text();
  assert.match(html, /nothing was changed/); assert.doesNotMatch(html, /private-network-value/);
});

test('no form handler answers a person with bare text', () => {
  const lib = new URL('../lib/', import.meta.url);
  for (const name of readdirSync(lib).filter(file => file.endsWith('.ts'))) {
    const source = readFileSync(new URL(name, lib), 'utf8');
    if (!/request\.method\s*!==\s*'POST'/.test(source)) continue;
    assert.doesNotMatch(source, /new Response\((?:text|message|value),/, name);
  }
});

test('a page whose session check is down says the person is still signed in', async () => {
  const page = sessionUnavailablePage({ 'cache-control': 'no-store', 'retry-after': '30' }), html = await page.text();
  assert.equal(page.status, 503); assert.equal(page.headers.get('retry-after'), '30');
  assert.match(html, /You have not been signed out/); assert.match(html, /<a href="">Try again<\/a>/);
});
