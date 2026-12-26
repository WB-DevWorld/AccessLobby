import { PWA_UPDATE_SAFE_PATH } from './pwa-update-policy';

/** A deliberately small worker: no identity document or API response enters Cache Storage. */
export function serviceWorkerSource(buildId: string) {
  return `const BUILD_ID = ${JSON.stringify(buildId)};
const CACHE_PREFIX = 'accesslobby-static-';
const CACHE_NAME = CACHE_PREFIX + BUILD_ID;
const OFFLINE_URL = '/offline.html';
const STATIC_SHELL = [OFFLINE_URL, '/icons/icon-192.png', '/icons/icon-512.png'];
const SAFE_UPDATE_PATH = ${JSON.stringify(PWA_UPDATE_SAFE_PATH)};
let activationInProgress = false;
let retainedCache;
let retainedCacheKnown = false;
const LINEAGE_HEADER = 'X-AccessLobby-Static-Lineage';

function optionalMetadata(work) {
  let timer;
  return Promise.race([work, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('optional_cache_metadata_unavailable')), 500);
  })]).finally(() => clearTimeout(timer));
}

function lineage(shell, owner = CACHE_NAME) {
  try {
    const raw = shell?.headers?.get(LINEAGE_HEADER);
    if (!raw || raw.length > 256) return null;
    const value = JSON.parse(raw);
    if (value.version !== 1 || !Number.isSafeInteger(value.sequence) || value.sequence < 1 ||
        !(value.previous === null || (typeof value.previous === 'string' &&
          value.previous.startsWith(CACHE_PREFIX) && value.previous !== owner))) return null;
    return value;
  } catch { return null; }
}

async function previousCache(shell) {
  if (retainedCacheKnown) return retainedCache;
  const record = lineage(shell === undefined
    ? await optionalMetadata(caches.match(OFFLINE_URL, { cacheName: CACHE_NAME })) : shell);
  if (record) {
    retainedCache = record.previous;
    retainedCacheKnown = true;
    return retainedCache;
  }
  // Legacy generations have no lineage header. Cache insertion order identifies
  // predecessors without confusing a newly installed, still-waiting generation.
  const names = (await caches.keys()).filter((name) => name.startsWith(CACHE_PREFIX));
  const current = names.indexOf(CACHE_NAME);
  return (current < 0 ? names : names.slice(0, current)).at(-1);
}

function neutralWindow(client) {
  const url = new URL(client.url);
  return url.origin === self.location.origin && url.pathname === SAFE_UPDATE_PATH;
}

function checkWindow(client) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const finish = (safe) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(safe);
    };
    const timer = setTimeout(() => finish(false), 1500);
    channel.port1.onmessage = (event) => finish(event.data?.safe === true);
    try {
      client.postMessage({ type: 'ACCESSLOBBY_CHECK_UPDATE_SAFETY' }, [channel.port2]);
    } catch { finish(false); }
  });
}

self.addEventListener('install', (event) => {
  // Cache Storage is optional. A storage failure must not prevent a worker
  // that can still deliver network responses and the neutral offline fallback.
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_SHELL)).catch(() => {}));
  // A new worker waits until the application explicitly reaches a safe update boundary.
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try {
      const names = (await caches.keys()).filter((name) => name.startsWith(CACHE_PREFIX));
      const records = await optionalMetadata(Promise.all(names.map(async (name) => {
        try { return { name, record: lineage(await caches.match(OFFLINE_URL, { cacheName: name }), name) }; }
        catch { return { name, record: null }; }
      }))).catch(() => []);
      const activated = records.filter((item) => item.name !== CACHE_NAME && item.record)
        .sort((left, right) => left.record.sequence - right.record.sequence);
      const previous = activated.at(-1)?.name || names.filter((name) => name !== CACHE_NAME).at(-1);
      retainedCache = previous;
      retainedCacheKnown = true;
      // This is replaceable, non-identity metadata on an already allowed neutral
      // cache entry. It survives worker suspension and distinguishes activated
      // predecessors from later waiting caches, including rollback to an old ID.
      try {
        await optionalMetadata((async () => {
        const cache = await caches.open(CACHE_NAME);
        const shell = await cache.match(OFFLINE_URL);
        if (shell) {
          const sequence = Math.max(0, ...records.map((item) => item.record?.sequence || 0)) + 1;
          if (Number.isSafeInteger(sequence)) {
            const headers = new Headers(shell.headers);
            headers.set(LINEAGE_HEADER, JSON.stringify({ version: 1, sequence, previous: previous || null }));
            await cache.put(OFFLINE_URL, new Response(shell.body, {
              status: shell.status, statusText: shell.statusText, headers,
            }));
          }
        }
        })());
      } catch { /* Optional lineage storage cannot prevent taking control. */ }
      await Promise.all(names.filter((name) => name !== CACHE_NAME && name !== previous)
        .map((name) => caches.delete(name)));
    } catch { /* Optional old-cache cleanup cannot prevent taking control. */ }
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'ACCESSLOBBY_ACTIVATE' || !event.source?.url ||
      new URL(event.source.url).origin !== self.location.origin) return;
  const reply = (status) => {
    event.ports?.[0]?.postMessage({ type: 'ACCESSLOBBY_ACTIVATION_RESULT', status });
    event.ports?.[0]?.close();
  };
  if (activationInProgress) { reply('blocked'); return; }
  activationInProgress = true;
  event.waitUntil((async () => {
    try {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (!clients.some((client) => client.id === event.source.id) ||
          !neutralWindow(event.source) || !clients.every(neutralWindow)) {
        reply('blocked'); return;
      }
      // Build B's caller has no safety-reply protocol. Its home has no forms;
      // the URL gate above keeps that first upgrade compatible and bounded.
      if (event.data.protocol === 2 && !(await Promise.all(clients.map(checkWindow))).every(Boolean)) {
        reply('blocked'); return;
      }
      const checkedIds = new Set(clients.map((client) => client.id));
      const current = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (!current.some((client) => client.id === event.source.id) ||
          !current.every((client) => checkedIds.has(client.id) && neutralWindow(client))) {
        reply('blocked'); return;
      }
      await self.skipWaiting();
      reply('accepted');
    } catch { reply('failed'); }
    finally { activationInProgress = false; }
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    // No options here: any would turn it into an ordinary fetch, and the website could no longer
    // see that a person opened the page (SES-009). The pages themselves say no-store.
    event.respondWith(fetch(request).catch(async () => {
      try {
        // Another same-origin app may own a cache with this URL. Only this
        // worker's neutral shell generations are eligible for offline pages.
        const cached = await caches.match(OFFLINE_URL, { cacheName: CACHE_NAME });
        if (cached) return cached;
        const previous = await previousCache(null);
        if (previous) {
          const retained = await caches.match(OFFLINE_URL, { cacheName: previous });
          if (retained) return retained;
        }
      } catch { /* The same neutral fallback works without browser storage. */ }
      return new Response('<h1>Connection required</h1><p>Reconnect before using AccessLobby.</p>',
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
    }));
    return;
  }

  // Only Next.js content-hashed build assets are eligible. All other requests use the network.
  if (!url.pathname.startsWith('/_next/static/')) return;
  let cacheWrite = Promise.resolve();
  const response = (async () => {
    let cache;
    try {
      cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;
    } catch { cache = undefined; }
    try {
      // An open page can still request its old content-hashed chunks after
      // activation. Read only the previous owned static generation retained
      // above, so a deployment need not keep serving that old build online.
      const previous = await previousCache();
      if (previous) {
        const cached = await caches.match(request, { cacheName: previous });
        if (cached) return cached;
      }
    } catch { /* Optional retained storage must not prevent network delivery. */ }
    const network = await fetch(request);
    if (cache && network.ok && network.type === 'basic' && !network.headers.has('set-cookie')) {
      try {
        // Clone before handing the response to the browser. Storage rejection
        // or a stalled write must not discard or delay a ready JS/CSS response.
        cacheWrite = Promise.resolve(cache.put(request, network.clone())).catch(() => {});
      } catch { /* A synchronous clone/storage failure is optional too. */ }
    }
    return network;
  })();
  event.respondWith(response);
  // Register the lifetime during dispatch, independently of response delivery.
  // A genuine network failure still rejects respondWith, not this cleanup task.
  event.waitUntil(response.then(() => cacheWrite).catch(() => {}));
});
`;
}
