import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { sealUntil, unseal } from '../lib/oidc';
import { negotiatedSessionReceipt, normalizeWebSession, peerSessionContract, protectedWebSession, SessionReceiptVerifier,
  webReceiptSessionContract, webSessionPayload, type SessionReceipt } from '../lib/session-receipt';
import { proxy, config, protectedPath } from '../proxy';

const issuedAt = 1_800_000_000;
const receipt = (value = 'A'): SessionReceipt => ({ contract: peerSessionContract, receipt: value.repeat(43),
  expiresAt: issuedAt + 300, checkAfterSeconds: 30, offlineGraceSeconds: 90 });
const status = (peer: SessionReceipt, active = true) => Response.json({ contract: peerSessionContract,
  active, expiresAt: peer.expiresAt, checkAfterSeconds: 30 });
const fetcher = (operation: (url: string, init: RequestInit) => Promise<Response> | Response) =>
  ((url: string, init: RequestInit) => operation(url, init)) as typeof fetch;

test('optional receipt negotiation validates every field and only absence permits legacy behavior', () => {
  const peer = receipt();
  assert.equal(negotiatedSessionReceipt({}, issuedAt, issuedAt + 300), undefined);
  assert.deepEqual(negotiatedSessionReceipt({ peerSession: { ...peer, ignored: 'never-copy' } }, issuedAt, issuedAt + 300), peer);
  for (const value of [undefined, null, [], {}, { ...peer, contract: 'other' }, { ...peer, receipt: 'A'.repeat(42) },
    { ...peer, receipt: 'A'.repeat(42) + '!' }, { ...peer, expiresAt: issuedAt }, { ...peer, expiresAt: issuedAt + 301 },
    { ...peer, expiresAt: issuedAt + 300.5 }, { ...peer, checkAfterSeconds: 0 }, { ...peer, checkAfterSeconds: 31 },
    { ...peer, offlineGraceSeconds: 91 }, { ...peer, offlineGraceSeconds: undefined }]) {
    assert.throws(() => negotiatedSessionReceipt({ peerSession: value }, issuedAt, issuedAt + 300), /invalid_session_receipt/);
  }
  assert.throws(() => negotiatedSessionReceipt({ peerSession: { ...peer, expiresAt: issuedAt + 3601 } },
    issuedAt, issuedAt + 4000), /invalid_session_receipt/);
});

test('cold checks use capability headers without a body and coalesce concurrent requests for 30 seconds', async () => {
  let now = issuedAt * 1000, calls = 0;
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const peer = receipt();
  const verifier = new SessionReceiptVerifier(fetcher(async (url, init) => {
    calls++;
    assert.equal(url, 'http://api/v1/peer-sessions/status');
    assert.equal(init.method, 'POST');
    assert.deepEqual(init.headers, { authorization: `PeerSession ${peer.receipt}`, 'x-accesslobby-client-id': 'accesslobby-web' });
    assert.equal(init.body, undefined); assert.equal(init.cache, 'no-store'); assert.equal(init.redirect, 'error'); assert.ok(init.signal);
    await pending; return status(peer);
  }), () => now);
  const check = () => verifier.check(peer, issuedAt, peer.expiresAt, 'http://api/', 'accesslobby-web');
  const requests = Array.from({ length: 20 }, check);
  assert.equal(calls, 1);
  finish();
  assert.deepEqual(await Promise.all(requests), Array(20).fill('active'));
  now += 29_999;
  for (let i = 0; i < 30; i++) assert.equal(await check(), 'active');
  assert.equal(calls, 1);
  now++;
  assert.equal(await check(), 'active'); assert.equal(calls, 2);
});

test('confirmed inactive or invalid receipts stay denied without ending IAM or another peer', async () => {
  for (const denial of ['inactive', 'invalid'] as const) {
    let now = issuedAt * 1000, calls = 0;
    const peer = receipt();
    const verifier = new SessionReceiptVerifier(fetcher((url) => {
      calls++;
      assert.ok(url.endsWith('/v1/peer-sessions/status'));
      if (calls > 1) return status(peer); // A stale positive cannot undo a recorded denial.
      return denial === 'inactive' ? status(peer, false) : new Response('', { status: 401 });
    }), () => now);
    assert.equal(await verifier.check(peer, issuedAt, peer.expiresAt, 'http://api', 'accesslobby-web'), 'signed-out');
    now += 60_000;
    assert.equal(await verifier.check(peer, issuedAt, peer.expiresAt, 'http://api', 'accesslobby-web'), 'signed-out');
    assert.equal(calls, 1);
    const independent = receipt('B');
    const control = new SessionReceiptVerifier(fetcher(() => status(independent)), () => now);
    assert.equal(await control.check(independent, issuedAt, independent.expiresAt, 'http://api', 'peer-control'), 'active');
  }
});

test('outage retries are bounded and exactly 90 seconds from the last confirmed check fails unavailable', async () => {
  let now = issuedAt * 1000, calls = 0, offline = false;
  const peer = receipt();
  const verifier = new SessionReceiptVerifier(fetcher(() => {
    calls++; if (offline) throw new Error('offline'); return status(peer);
  }), () => now);
  const check = () => verifier.check(peer, issuedAt, peer.expiresAt, 'http://api', 'accesslobby-web');
  assert.equal(await check(), 'active');
  offline = true; now += 30_000;
  for (let i = 0; i < 30; i++) assert.equal(await check(), 'active');
  assert.equal(calls, 2);
  now = (issuedAt + 89) * 1000 + 999;
  assert.equal(await check(), 'active'); assert.equal(calls, 3);
  now++;
  assert.equal(await check(), 'unavailable'); assert.equal(calls, 3);
  offline = false; now += 30_000;
  assert.equal(await check(), 'active'); assert.equal(calls, 4);
});

test('cold workers never reset grace, and no status can extend hard session/receipt expiry', async () => {
  const peer = receipt();
  let now = (issuedAt + 90) * 1000, calls = 0;
  for (let restart = 0; restart < 3; restart++) {
    const verifier = new SessionReceiptVerifier(fetcher(() => { calls++; return new Response('', { status: 503 }); }), () => now);
    assert.equal(await verifier.check(peer, issuedAt, peer.expiresAt, 'http://api', 'accesslobby-web'), 'unavailable');
    now += 1000;
  }
  assert.equal(calls, 3);
  const expiryVerifier = new SessionReceiptVerifier(fetcher(() => {
    calls++; now = peer.expiresAt * 1000; return status(peer);
  }), () => now);
  assert.equal(await expiryVerifier.check(peer, issuedAt, peer.expiresAt, 'http://api', 'accesslobby-web'), 'signed-out');
  assert.equal(calls, 4);
  assert.equal(await expiryVerifier.check(peer, issuedAt, peer.expiresAt, 'http://api', 'accesslobby-web'), 'signed-out');
  assert.equal(calls, 4);
});

test('malformed status or missing endpoint never switches a receipt session to legacy or advances grace', async () => {
  const peer = receipt();
  for (const response of [() => new Response('', { status: 404 }), () => Response.json({ contract: 'other', active: true }),
    () => Response.json({ contract: peerSessionContract, active: 1, expiresAt: peer.expiresAt, checkAfterSeconds: 30 }),
    () => Response.json({ contract: peerSessionContract, active: true, expiresAt: peer.expiresAt + 1, checkAfterSeconds: 30 }),
    () => Response.json({ contract: peerSessionContract, active: true, expiresAt: peer.expiresAt, checkAfterSeconds: 31 })]) {
    let now = (issuedAt + 89) * 1000;
    const verifier = new SessionReceiptVerifier(fetcher(response), () => now);
    assert.equal(await verifier.check(peer, issuedAt, peer.expiresAt, 'http://api', 'accesslobby-web'), 'active');
    now += 1000;
    assert.equal(await verifier.check(peer, issuedAt, peer.expiresAt, 'http://api', 'accesslobby-web'), 'unavailable');
  }
});

test('oversized streamed status is cancelled and cannot renew validation', async () => {
  let cancelled = false;
  const peer = receipt();
  const large = new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(new Uint8Array(4097)); },
    cancel() { cancelled = true; },
  });
  const verifier = new SessionReceiptVerifier(fetcher(() => new Response(large)), () => (issuedAt + 90) * 1000);
  assert.equal(await verifier.check(peer, issuedAt, peer.expiresAt, 'http://api', 'web'), 'unavailable');
  assert.equal(cancelled, true);
});

test('backward clocks fail unavailable before checking and after an awaited status', async () => {
  let now = issuedAt * 1000, calls = 0, rollback = false;
  const peer = receipt();
  const verifier = new SessionReceiptVerifier(fetcher(() => {
    calls++; if (rollback) now -= 1000; return status(peer);
  }), () => now);
  const check = () => verifier.check(peer, issuedAt, peer.expiresAt, 'http://api', 'web');
  assert.equal(await check(), 'active');
  now--;
  assert.equal(await check(), 'unavailable'); assert.equal(calls, 1);
  now = (issuedAt + 30) * 1000; rollback = true;
  assert.equal(await check(), 'unavailable'); assert.equal(calls, 2);
  now = (issuedAt + 30) * 1000;
  assert.equal(await check(), 'active'); assert.equal(calls, 2);
});

test('cache capacity bounds memory and status traffic without evicting unexpired receipts', async () => {
  let now = issuedAt * 1000, calls = 0;
  const verifier = new SessionReceiptVerifier(fetcher((_url, init) => {
    calls++;
    const capability = (init.headers as Record<string, string>).authorization.slice('PeerSession '.length);
    return status({ ...receipt(), receipt: capability, expiresAt: issuedAt + (now < (issuedAt + 300) * 1000 ? 300 : 600) });
  }), () => now, 2);
  for (const key of ['A', 'B']) assert.equal(await verifier.check(receipt(key), issuedAt, issuedAt + 300, 'http://api', 'web'), 'active');
  for (let i = 0; i < 30; i++) assert.equal(await verifier.check(receipt('C'), issuedAt, issuedAt + 300, 'http://api', 'web'), 'unavailable');
  assert.equal(calls, 2);
  assert.equal(await verifier.check(receipt(), issuedAt, issuedAt + 300, 'http://api', 'web'), 'active');
  assert.equal(calls, 2);
  now = (issuedAt + 300) * 1000;
  const fresh = { ...receipt('C'), expiresAt: issuedAt + 600 };
  // The status metadata must match the exact fresh receipt, including expiry.
  assert.equal(await verifier.check(fresh, issuedAt + 300, fresh.expiresAt, 'http://api', 'web'), 'active');
  assert.equal(calls, 3);
});

test('encrypted cookies preserve absent-receipt legacy sessions but reject malformed metadata and exact expiry', async () => {
  const previous = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = Buffer.alloc(32, 7).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const peer = { ...receipt(), expiresAt: now + 300 };
  const verifier = new SessionReceiptVerifier(fetcher(() => status(peer)));
  const options = { verifier, apiBase: 'http://api', client: 'accesslobby-web' };
  try {
    const cookie = await sealUntil(webSessionPayload('server-only-token', peer, now), peer.expiresAt);
    assert.equal(cookie.includes(peer.receipt), false); assert.equal(cookie.includes('server-only-token'), false);
    const decoded = await unseal(cookie);
    assert.deepEqual(decoded.receiptSession, { contract: webReceiptSessionContract, accessToken: 'server-only-token', peerSession: peer, receiptCheckedAt: now });
    assert.equal(Object.hasOwn(decoded, 'accessToken'), false);
    assert.equal(Object.hasOwn(decoded, 'peerSession'), false);
    assert.equal(Object.hasOwn(decoded, 'receiptCheckedAt'), false);
    assert.deepEqual(await protectedWebSession(cookie, options), { state: 'active', accessToken: 'server-only-token' });
    assert.deepEqual(await protectedWebSession(cookie, { ...options, now: () => peer.expiresAt * 1000 }), { state: 'signed-out' });
    const legacy = await sealUntil({ accessToken: 'legacy-token' }, now + 300);
    assert.deepEqual(await protectedWebSession(legacy), { state: 'active', accessToken: 'legacy-token' });
    assert.deepEqual(await protectedWebSession(legacy, { now: () => (now + 300) * 1000 }), { state: 'signed-out' });
    for (const data of [{ peerSession: null }, { peerSession: peer }, { peerSession: peer, receiptCheckedAt: now + 30 }]) {
      const invalid = await sealUntil({ accessToken: 'token', ...data }, now + 300);
      assert.deepEqual(await protectedWebSession(invalid, options), { state: 'signed-out' });
    }
    assert.deepEqual(await protectedWebSession(cookie.slice(0, -1) + '!'), { state: 'signed-out' });
  } finally {
    if (previous === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = previous;
  }
});

test('receipt envelopes fail closed on rollback and malformed or mixed versions never become legacy sessions', async () => {
  const previous = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = Buffer.alloc(32, 11).toString('base64url');
  const now = Math.floor(Date.now() / 1000), peer = { ...receipt('H'), expiresAt: now + 300 };
  // This is the pre-receipt release's extraction behavior. It ignores unknown
  // fields, so a usable top-level token would bypass per-app receipt ending.
  const preReceiptToken = (payload: Record<string, unknown>) =>
    typeof payload.accessToken === 'string' && payload.accessToken.length > 0 ? payload.accessToken : null;
  const envelope = { contract: webReceiptSessionContract, accessToken: 'nested-token', peerSession: peer, receiptCheckedAt: now };
  try {
    const cookie = await sealUntil(webSessionPayload('nested-token', peer, now), now + 300);
    assert.equal(preReceiptToken(await unseal(cookie)), null);
    const legacy = await sealUntil(webSessionPayload('legacy-token'), now + 300);
    assert.equal(preReceiptToken(await unseal(legacy)), 'legacy-token');
    assert.deepEqual(await protectedWebSession(legacy), { state: 'active', accessToken: 'legacy-token' });
    let calls = 0;
    const verifier = new SessionReceiptVerifier(fetcher(() => { calls++; return new Response('', { status: 401 }); }));
    const options = { verifier, apiBase: 'http://api', client: 'accesslobby-web' };
    assert.deepEqual(await protectedWebSession(cookie, options), { state: 'signed-out' });
    assert.equal(preReceiptToken(await unseal(cookie)), null); assert.equal(calls, 1);
    const malformed = [
      { receiptSession: null }, { receiptSession: [] }, { receiptSession: {} },
      { receiptSession: { ...envelope, contract: 'accesslobby.web-receipt-session.v2' } },
      { receiptSession: { ...envelope, accessToken: '' } }, { receiptSession: { ...envelope, accessToken: 123 } },
      { receiptSession: { ...envelope, peerSession: null } }, { receiptSession: { ...envelope, receiptCheckedAt: undefined } },
      { receiptSession: { ...envelope, receiptCheckedAt: now + 30 } },
      { receiptSession: envelope, accessToken: 'mixed-legacy-token' },
      { receiptSession: envelope, peerSession: peer }, { receiptSession: envelope, receiptCheckedAt: now },
      { accessToken: 'old-candidate-token', peerSession: peer, receiptCheckedAt: now },
      { accessToken: 'legacy-token', receiptCheckedAt: now },
    ];
    for (const payload of malformed) {
      const invalid = await sealUntil(payload, now + 300);
      assert.equal(normalizeWebSession(await unseal(invalid)), null);
      assert.deepEqual(await protectedWebSession(invalid, options), { state: 'signed-out' });
    }
    assert.equal(calls, 1);
  } finally {
    if (previous === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = previous;
  }
});

test('protected proxy denies inactive sessions without cookie writes, IAM logout, or peer operations', async () => {
  const keys = ['SESSION_SECRET', 'WEB_BASE_URL', 'OIDC_CLIENT_ID', 'API_INTERNAL_URL'] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const oldFetch = globalThis.fetch;
  process.env.SESSION_SECRET = Buffer.alloc(32, 8).toString('base64url');
  process.env.WEB_BASE_URL = 'http://localhost:3000'; process.env.OIDC_CLIENT_ID = 'accesslobby-web'; process.env.API_INTERNAL_URL = 'http://api';
  const now = Math.floor(Date.now() / 1000);
  let calls = 0;
  globalThis.fetch = fetcher((url, init) => {
    calls++; assert.equal(url, 'http://api/v1/peer-sessions/status');
    const capability = (init.headers as Record<string, string>).authorization.slice('PeerSession '.length);
    return status({ ...receipt(), receipt: capability, expiresAt: now + 300 }, capability[0] !== 'D');
  });
  try {
    for (const method of ['GET', 'HEAD', 'POST']) {
      const peer = { ...receipt('D'), expiresAt: now + 300 };
      const cookie = await sealUntil(webSessionPayload('do-not-return', peer, now), peer.expiresAt);
      const response = await proxy(new NextRequest('http://localhost:3000/account', {
        method, headers: { cookie: `al-session=${cookie}; al-context=keep-context; peer-control=keep-peer` },
      }));
      assert.equal(response.status, 303);
      assert.equal(response.headers.get('location'), 'http://localhost:3000/?notice=session_ended');
      assert.equal(response.headers.get('set-cookie'), null);
      assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    }
    assert.equal(calls, 1);
    const active = { ...receipt('E'), expiresAt: now + 300 };
    const cookie = await sealUntil(webSessionPayload('token', active, now), active.expiresAt);
    const allowed = await proxy(new NextRequest('http://localhost:3000/invitations/example', { headers: { cookie: `al-session=${cookie}` } }));
    assert.equal(allowed.headers.get('x-middleware-next'), '1'); assert.equal(allowed.headers.get('set-cookie'), null);
    assert.ok(protectedPath('/invitations/example')); assert.equal(config.matcher.length, 1);
    assert.equal((await proxy(new NextRequest('http://localhost:3000/account'))).headers.get('x-middleware-next'), '1');
  } finally {
    globalThis.fetch = oldFetch;
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  }
});

test('a held old-session denial cannot delete a fresh cookie installed before its response', async () => {
  const keys = ['SESSION_SECRET', 'WEB_BASE_URL', 'OIDC_CLIENT_ID', 'API_INTERNAL_URL'] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const oldFetch = globalThis.fetch;
  process.env.SESSION_SECRET = Buffer.alloc(32, 10).toString('base64url');
  process.env.WEB_BASE_URL = 'http://localhost:3000'; process.env.OIDC_CLIENT_ID = 'accesslobby-web'; process.env.API_INTERNAL_URL = 'http://api';
  const now = Math.floor(Date.now() / 1000);
  const oldPeer = { ...receipt('F'), expiresAt: now + 300 };
  const freshPeer = { ...receipt('G'), expiresAt: now + 300 };
  let release!: () => void, began!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { began = resolve; });
  globalThis.fetch = fetcher(async (_url, init) => {
    if ((init.headers as Record<string, string>).authorization === `PeerSession ${oldPeer.receipt}`) {
      began(); await held; return new Response('', { status: 401 });
    }
    return status(freshPeer);
  });
  try {
    const oldCookie = await sealUntil(webSessionPayload('old-token', oldPeer, now), now + 300);
    const delayed = proxy(new NextRequest('http://localhost:3000/account', { headers: { cookie: `al-session=${oldCookie}` } }));
    await started;
    // The fresh callback is the sole session-cookie writer. Its distinct JWE
    // is installed while the old protected request is still awaiting status.
    const freshCookie = await sealUntil(webSessionPayload('fresh-token', freshPeer, now), now + 300);
    const freshRequest = () => new NextRequest('http://localhost:3000/account', { headers: { cookie: `al-session=${freshCookie}` } });
    assert.equal((await proxy(freshRequest())).headers.get('x-middleware-next'), '1');
    release();
    const oldResponse = await delayed;
    assert.equal(oldResponse.status, 303); assert.equal(oldResponse.headers.get('set-cookie'), null);
    assert.equal((await proxy(freshRequest())).headers.get('x-middleware-next'), '1');
    assert.equal((await protectedWebSession(freshCookie)).state, 'active');
    assert.equal((await protectedWebSession(oldCookie)).state, 'signed-out');
  } finally {
    release?.(); globalThis.fetch = oldFetch;
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  }
});
