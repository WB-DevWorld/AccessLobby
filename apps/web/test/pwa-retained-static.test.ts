import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { serviceWorkerSource } from '../lib/pwa-worker';

const origin = 'https://accesslobby.example.test';
const currentName = 'accesslobby-static-' + 'c'.repeat(40);
const previousName = 'accesslobby-static-' + 'b'.repeat(40);
const obsoleteName = 'accesslobby-static-' + 'a'.repeat(40);

function worker(cached: Map<string, Map<string, string>>) {
  const handlers = new Map<string, (event: any) => void>();
  const lookups: string[] = [], network: string[] = [];
  vm.runInNewContext(serviceWorkerSource('c'.repeat(40)), {
    URL, Response, setTimeout, clearTimeout,
    self: { location: new URL(origin), addEventListener: (type: string, action: (event: any) => void) => handlers.set(type, action) },
    caches: {
      async open(name: string) {
        return { async match(request: { url: string }) {
          lookups.push(name);
          const body = cached.get(name)?.get(request.url);
          return body === undefined ? undefined : new Response(body);
        } };
      },
      async keys() { return [...cached.keys()]; },
      async match(request: { url: string }, options?: { cacheName?: string }) {
        assert(options?.cacheName, 'Retained assets must name a single owned static cache');
        if (typeof request === 'string') return undefined; // No neutral-shell lineage in this legacy fixture.
        lookups.push(options.cacheName);
        const body = cached.get(options.cacheName)?.get(request.url);
        return body === undefined ? undefined : new Response(body);
      },
    },
    fetch: async (request: { url: string }) => { network.push(request.url); throw new Error('owned old-build asset no longer on network'); },
  });
  return { lookups, network,
    request(path: string) {
      let response: Promise<Response> | undefined;
      handlers.get('fetch')!({ request: { url: new URL(path, origin).href, method: 'GET', mode: 'cors' },
        respondWith(value: Promise<Response>) { response = value; },
        waitUntil(value: Promise<unknown>) { void value.catch(() => {}); },
      });
      assert(response, 'Owned static assets are handled by the actual worker');
      return response;
    },
  };
}

for (const path of ['/_next/static/chunks/old-page-a1b2c3.js', '/_next/static/css/old-page-a1b2c3.css']) {
  test(`retained previous build serves ${path} to an old open page without network`, async () => {
    const url = origin + path;
    const h = worker(new Map([
      [previousName, new Map([[url, 'previous-build-static-asset']])],
      [currentName, new Map()],
    ]));
    assert.equal(await (await h.request(path)).text(), 'previous-build-static-asset');
    assert.deepEqual(h.lookups, [currentName, previousName]);
    assert.deepEqual(h.network, []);
  });
  test(`installing a waiting next worker cannot hide retained ${path} from the active worker`, async () => {
    const url = origin + path;
    const h = worker(new Map([
      [previousName, new Map([[url, 'previous-build-static-asset']])],
      [currentName, new Map()],
      ['accesslobby-static-' + 'd'.repeat(40), new Map()],
    ]));
    assert.equal(await (await h.request(path)).text(), 'previous-build-static-asset');
    assert.deepEqual(h.network, []);
  });
}

test('current build cache wins over a retained previous copy', async () => {
  const path = '/_next/static/chunks/shared-a1b2c3.js', url = origin + path;
  const h = worker(new Map([
    [previousName, new Map([[url, 'previous']])],
    [currentName, new Map([[url, 'current']])],
  ]));
  assert.equal(await (await h.request(path)).text(), 'current');
  assert.deepEqual(h.lookups, [currentName]);
  assert.deepEqual(h.network, []);
});

test('unrelated and obsolete caches cannot supply an old page asset', async () => {
  const path = '/_next/static/chunks/missing-a1b2c3.js', url = origin + path;
  const h = worker(new Map([
    [obsoleteName, new Map([[url, 'obsolete']])],
    [previousName, new Map()],
    [currentName, new Map()],
    ['another-app-cache', new Map([[url, 'unrelated']])],
  ]));
  await assert.rejects(h.request(path), /old-build asset no longer on network/);
  assert.deepEqual(h.lookups, [currentName, previousName]);
  assert.deepEqual(h.network, [url]);
});

test('retained build matches the exact static URL including its query', async () => {
  const path = '/_next/static/chunks/old-page-a1b2c3.js';
  const h = worker(new Map([
    [previousName, new Map([[origin + path, 'different exact URL']])],
    [currentName, new Map()],
  ]));
  await assert.rejects(h.request(path + '?variant=other'), /old-build asset no longer on network/);
  assert.deepEqual(h.lookups, [currentName, previousName]);
  assert.deepEqual(h.network, [origin + path + '?variant=other']);
});
