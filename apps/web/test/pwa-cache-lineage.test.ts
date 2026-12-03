import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { serviceWorkerSource } from '../lib/pwa-worker';

const origin = 'https://accesslobby.example.test';
const name = (id: string) => 'accesslobby-static-' + id.repeat(40);
const shellUrl = origin + '/offline.html';
const oldAsset = origin + '/_next/static/chunks/retained-a1b2c3.js';

function storage() {
  const stores = new Map<string, Map<string, Response>>();
  const deleted: string[] = [];
  const url = (request: string | { url: string }) => typeof request === 'string' ? new URL(request, origin).href : request.url;
  const caches = {
    async open(cacheName: string) {
      if (!stores.has(cacheName)) stores.set(cacheName, new Map());
      return {
        async match(request: string | { url: string }) { return stores.get(cacheName)?.get(url(request))?.clone(); },
        async put(request: string | { url: string }, response: Response) { stores.get(cacheName)!.set(url(request), response.clone()); },
      };
    },
    async match(request: string | { url: string }, options: { cacheName: string }) {
      assert(options?.cacheName, 'Only an explicitly owned cache may supply an entry');
      return stores.get(options.cacheName)?.get(url(request))?.clone();
    },
    async keys() { return [...stores.keys()]; },
    async delete(cacheName: string) { deleted.push(cacheName); return stores.delete(cacheName); },
  };
  const seed = async (id: string, assets: Array<[string, string]> = []) => {
    const cache = await caches.open(name(id));
    await cache.put('/offline.html', new Response('neutral shell ' + id));
    for (const [path, body] of assets) await cache.put(path, new Response(body));
  };
  return { stores, deleted, caches, seed };
}

function worker(id: string, owned: ReturnType<typeof storage>, networkBody?: string) {
  const handlers = new Map<string, (event: any) => void>();
  const fetched: string[] = [];
  let claims = 0;
  vm.runInNewContext(serviceWorkerSource(id.repeat(40)), {
    URL, Response, Headers, setTimeout, clearTimeout,
    caches: owned.caches,
    self: { location: new URL(origin),
      addEventListener(type: string, handler: (event: any) => void) { handlers.set(type, handler); },
      clients: { async claim() { claims++; } } },
    async fetch(request: { url: string }) {
      fetched.push(request.url);
      if (networkBody !== undefined) return new Response(networkBody);
      throw new Error('Owned old asset no longer exists on origin');
    },
  });
  return { fetched, claims: () => claims,
    async activate() {
      let lifetime: Promise<unknown> | undefined;
      handlers.get('activate')!({ waitUntil(value: Promise<unknown>) { lifetime = value; } });
      assert(lifetime); await lifetime;
    },
    async request(path = oldAsset) {
      let response: Promise<Response> | undefined;
      handlers.get('fetch')!({ request: { url: path, method: 'GET', mode: 'cors' },
        respondWith(value: Promise<Response>) { response = value; },
        waitUntil(value: Promise<unknown>) { void value.catch(() => {}); } });
      assert(response); return response;
    },
  };
}

test('activated predecessor survives a waiting cache and worker restart without querying obsolete or unrelated data', async () => {
  const s = storage();
  await s.seed('a', [[oldAsset, 'retained A']]);
  await s.seed('b');
  const active = worker('b', s); await active.activate();
  assert.equal(active.claims(), 1);
  await s.seed('c'); // The next worker installed, but has not activated.
  assert.equal(await (await active.request()).text(), 'retained A');
  const restarted = worker('b', s);
  assert.equal(await (await restarted.request()).text(), 'retained A');
  assert.deepEqual(restarted.fetched, []);
  assert.deepEqual(await s.caches.keys(), [name('a'), name('b'), name('c')]);
});

test('rollback to an existing cache retains the latest activated worker rather than an unactivated future cache', async () => {
  const s = storage();
  const bAsset = origin + '/_next/static/chunks/build-b-b1c2d3.js';
  await s.seed('a');
  await s.seed('b', [[bAsset, 'retained B']]);
  await worker('b', s).activate();
  await s.seed('c'); // Installed but not activated.
  // Reusing a previous build ID mirrors a deliberate source rollback;
  // cache insertion order is not the order in which workers become active.
  await worker('a', s).activate();
  const restarted = worker('a', s);
  assert.equal(await (await restarted.request(bAsset)).text(), 'retained B');
  assert.deepEqual(await s.caches.keys(), [name('a'), name('b')]);
  assert.equal(s.deleted.includes(name('c')), true);
});

test('initial activation records an empty predecessor so future waiting data cannot become old-page truth', async () => {
  const s = storage(); await s.seed('a'); await worker('a', s).activate();
  await s.seed('b', [[oldAsset, 'waiting data']]);
  const restarted = worker('a', s);
  await assert.rejects(restarted.request(), /old asset no longer exists/);
  assert.deepEqual(restarted.fetched, [oldAsset]);
});

test('a stalled optional lineage write cannot prevent activation claiming its clients', { timeout: 5000 }, async () => {
  const s = storage(); await s.seed('a'); await s.seed('b');
  const open = s.caches.open;
  s.caches.open = async cacheName => ({ ...await open(cacheName), async put() { await new Promise(() => {}); } });
  const active = worker('b', s);
  await active.activate();
  assert.equal(active.claims(), 1);
  assert.deepEqual(await s.caches.keys(), [name('a'), name('b')]);
});

test('a restarted worker delivers a ready network asset when only optional lineage reading stalls', async () => {
  const s = storage(); await s.seed('a'); await s.seed('b');
  const match = s.caches.match;
  s.caches.match = async (request, options) => request === '/offline.html'
    ? new Promise(() => {}) : match(request, options);
  const restarted = worker('b', s, 'ready-network-response');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([restarted.request(), new Promise<null>(resolve => {
      timer = setTimeout(() => resolve(null), 1000);
    })]);
    assert(response, 'Optional lineage lookup must not hold a ready static network response');
    assert.equal(await response.text(), 'ready-network-response');
    assert.deepEqual(restarted.fetched, [oldAsset]);
  } finally { clearTimeout(timer); }
});
