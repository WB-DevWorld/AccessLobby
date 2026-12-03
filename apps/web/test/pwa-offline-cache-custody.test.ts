import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { serviceWorkerSource } from '../lib/pwa-worker';

const origin = 'https://accesslobby.example.test';
const current = 'accesslobby-static-' + 'c'.repeat(40);
const previous = 'accesslobby-static-' + 'b'.repeat(40);
const unrelated = 'unrelated-application-cache';

function offlineWorker(entries: Array<[string, string | undefined]>) {
  const cachesByName = new Map(entries);
  const lookups: Array<string | undefined> = [];
  const handlers = new Map<string, (event: any) => void>();
  vm.runInNewContext(serviceWorkerSource('c'.repeat(40)), {
    URL, Response,
    self: { location: new URL(origin), addEventListener: (type: string, action: (event: any) => void) => handlers.set(type, action) },
    caches: {
      async keys() { return [...cachesByName.keys()]; },
      async match(path: string, options?: { cacheName?: string }) {
        assert.equal(path, '/offline.html');
        lookups.push(options?.cacheName);
        // Model CacheStorage.match: an omitted cacheName searches every cache
        // in insertion order, including caches owned by other applications.
        const names = options?.cacheName ? [options.cacheName] : [...cachesByName.keys()];
        for (const name of names) {
          const body = cachesByName.get(name);
          if (body !== undefined) return new Response(body, { headers: { 'Content-Type': 'text/html' } });
        }
        return undefined;
      },
    },
    fetch: async () => { throw new TypeError('Synthetic offline network'); },
  });
  return { lookups, async navigate() {
    let response: Promise<Response> | undefined;
    handlers.get('fetch')!({ request: { url: origin + '/account', method: 'GET', mode: 'navigate' },
      respondWith(value: Promise<Response>) { response = value; },
    });
    assert(response, 'The actual worker handles an offline navigation');
    return response;
  } };
}

test('offline navigation selects the current owned neutral shell before unrelated cache entries', async () => {
  const worker = offlineWorker([[unrelated, 'Unrelated cached account document'], [current, 'Owned neutral offline shell']]);
  assert.equal(await (await worker.navigate()).text(), 'Owned neutral offline shell');
  assert.deepEqual(worker.lookups, [current]);
});

test('offline navigation may use the retained owned neutral shell after current precaching failed', async () => {
  const worker = offlineWorker([[unrelated, 'Unrelated cached account document'], [previous, 'Retained neutral offline shell'], [current, undefined]]);
  assert.equal(await (await worker.navigate()).text(), 'Retained neutral offline shell');
  assert.deepEqual(worker.lookups, [current, previous]);
});

test('unrelated cached documents cannot replace the neutral inline fallback when owned shells are absent', async () => {
  const worker = offlineWorker([[unrelated, 'Unrelated cached account document'], [current, undefined]]);
  const response = await worker.navigate();
  assert.equal(response.status, 503);
  const body = await response.text();
  assert.match(body, /Connection required/);
  assert.doesNotMatch(body, /Unrelated cached account document/);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(worker.lookups, [current]);
});
