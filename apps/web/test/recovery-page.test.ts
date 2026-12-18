import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import RecoveryPage from '../app/recovery/page';
import { resetLegalLinksCache } from '../lib/legal-links';

test('locked-out people can read recovery instructions without identity, email, or session authority', async () => {
  const original = globalThis.fetch, base = process.env.API_INTERNAL_URL;
  const urls: string[] = [];
  process.env.API_INTERNAL_URL = 'http://api.internal.test'; resetLegalLinksCache();
  globalThis.fetch = ((url: string) => { urls.push(String(url)); throw new Error('Identity service unavailable'); }) as typeof fetch;
  try {
    const html = renderToStaticMarkup(await RecoveryPage());
    assert.match(html, /Recovery &amp; help/);
    assert.match(html, /Forgot your password\?/);
    assert.match(html, /if offered/);
    assert.match(html, /expired or already used link needs a new request/);
    assert.match(html, /same account/);
    assert.match(html, /Do not send passwords or sign-in links/);
    assert.match(html, /href="\/auth\/login\?intent=switch"/);
    assert.doesNotMatch(html, /Sign in to continue|You(?:&#x27;|')re signed in|AccessLobby ID|personId|accessToken|receiptSession/);
    assert.match(html, /Contact the administrator of the app or organization that gave you access/, 'Without a support contact the page still says where to go');
    assert.deepEqual(urls, ['http://api.internal.test/v1/legal-links'], 'Only the public support contact is read');
  } finally { globalThis.fetch = original; if (base === undefined) delete process.env.API_INTERNAL_URL; else process.env.API_INTERNAL_URL = base; resetLegalLinksCache(); }
});
