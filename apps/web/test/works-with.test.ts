import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { worksWithNames, worksWithWaitMs } from '../lib/works-with';

const app = (name: string) => ({ clientId: name.toLowerCase(), name, description: 'Order lunch from places near you.', category: 'food', signupOpen: true, logo: false,
  launchUrl: 'https://lunch.example.org/', organization: null });
const answer = (names: string[]) => ({ contract: 'accesslobby.directory.v0.1', query: '', kind: 'apps', category: null,
  applications: { items: names.map(app), nextCursor: null }, organizations: null });

test('the home page names at most four apps, and none when the directory is empty, closed or broken', async () => {
  const reply = (status: number, body: unknown) => (async () => Response.json(body, { status })) as unknown as typeof fetch;
  assert.deepEqual(await worksWithNames(reply(200, answer(['One', 'Two', 'Three', 'Four', 'Five']))), ['One', 'Two', 'Three', 'Four']);
  assert.deepEqual(await worksWithNames(reply(200, answer([]))), []);
  assert.deepEqual(await worksWithNames(reply(403, { error: 'directory_sign_in_required' })), []);
  assert.deepEqual(await worksWithNames(reply(503, {})), []);
});

test('an API that never answers does not hold the home page', async () => {
  const silent = createServer(() => { /* Accepts the question and says nothing. */ });
  await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
  const before = process.env.API_INTERNAL_URL;
  process.env.API_INTERNAL_URL = `http://127.0.0.1:${(silent.address() as AddressInfo).port}`;
  try {
    const started = performance.now();
    assert.deepEqual(await worksWithNames(), []);
    assert.ok(performance.now() - started < worksWithWaitMs + 1500, 'the wait is bounded');
  } finally {
    if (before === undefined) delete process.env.API_INTERNAL_URL; else process.env.API_INTERNAL_URL = before;
    silent.closeAllConnections(); await new Promise(resolve => silent.close(resolve));
  }
});
