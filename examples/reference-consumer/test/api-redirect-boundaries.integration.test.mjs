import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import { loadAppEntry } from '../app-entry.mjs';
import { loadMemberships } from '../memberships.mjs';
import { notesFixture } from './notes-fixture.mjs';

const listen = async server => {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
};
const close = server => new Promise(resolve => server.close(resolve));
const personId = '8b233ee8-1111-4444-8888-e53089a74eca';
const clientId = 'reference-consumer';
const applicationId = '8b233ee8-3333-4444-8888-e53089a74eca';

test('identity callback refuses a redirected unsigned person mapping before contacting its destination', async () => {
  let contacted = 0;
  const destination = createServer((request, response) => {
    contacted++;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ contract: 'accesslobby.identity.v0.1',
      person: { id: personId, status: 'active' } }));
  });
  const otherOrigin = await listen(destination);
  const f = await notesFixture({ identityRedirect: otherOrigin + '/identity' });
  try {
    const response = await f.callback('alice');
    assert.equal(response.status, 502, 'An unsigned identity reply must come from the pinned API request');
    assert.equal(response.headers.get('location'), null);
    assert.equal(response.headers.get('set-cookie'), null, 'No account-choice or app session may be issued');
    assert.equal(contacted, 0);
    f.assertPrivate(await response.text());
  } finally { await f.close(); await close(destination); }
});

for (const kind of ['admission', 'membership']) {
  test(kind + ' reads refuse redirected matching contracts', async () => {
    let contacted = 0;
    const destination = createServer((request, response) => {
      contacted++;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(kind === 'admission'
        ? { contract: 'accesslobby.app-entry.v0.1', clientId, admitted: true, applicationId }
        : { contract: 'accesslobby.memberships.v0.1', person: { id: personId },
          organizations: [{ id: applicationId, name: 'Owned fixture', role: 'member' }] }));
    });
    const otherOrigin = await listen(destination);
    const upstream = createServer((request, response) => {
      response.writeHead(307, { location: otherOrigin + '/matching-contract' });
      response.end();
    });
    const api = await listen(upstream);
    const session = { accessToken: randomBytes(32).toString('base64url'), personId };
    try {
      if (kind === 'admission') await assert.rejects(loadAppEntry(api, session, clientId));
      else await assert.rejects(loadMemberships(api, session));
      assert.equal(contacted, 0, kind + ' must not trust a redirected unsigned response');
    } finally { await close(upstream); await close(destination); }
  });
}
