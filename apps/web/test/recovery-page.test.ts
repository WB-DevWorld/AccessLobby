import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import RecoveryPage from '../app/recovery/page';

test('locked-out people can read recovery instructions without identity, email, or session authority', () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (() => { calls++; throw new Error('Identity service unavailable'); }) as typeof fetch;
  try {
    const html = renderToStaticMarkup(createElement(RecoveryPage));
    assert.match(html, /Recovery &amp; help/);
    assert.match(html, /Forgot your password\?/);
    assert.match(html, /if offered/);
    assert.match(html, /expired or already used link needs a new request/);
    assert.match(html, /same account/);
    assert.match(html, /Do not send passwords or sign-in links/);
    assert.match(html, /href="\/auth\/login\?intent=switch"/);
    assert.doesNotMatch(html, /Sign in to continue|You(?:&#x27;|')re signed in|AccessLobby ID|personId|accessToken|receiptSession/);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = original; }
});
