import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import test from 'node:test';
import { InvalidSessionReceipt, negotiatePeerSession, PeerSessionReconciler } from '../peer-sessions.mjs';

const epoch = 1700000000000;
const seconds = epoch / 1000;
const contract = 'accesslobby.peer-session.v0.1';
const metadata = (extra = {}) => ({ contract, receipt: randomBytes(32).toString('base64url'),
  expiresAt: seconds + 600, checkAfterSeconds: 30, offlineGraceSeconds: 90, ...extra });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const status = (extra = {}) => ({ contract, active: true, expiresAt: seconds + 600, checkAfterSeconds: 30, ...extra });

function fixture(fetcher, peer = metadata()) {
  let time = epoch;
  const receipt = negotiatePeerSession({ peerSession: peer }, seconds + 600, epoch, epoch);
  const session = { expires: epoch + 600000, peerSession: receipt };
  const store = new Map([['opaque-local-key', session]]);
  const reconciler = new PeerSessionReconciler('https://api.example.test', 'reference-consumer', { fetcher, now: () => time });
  return { receipt, session, store, setTime: value => { time = epoch + value; },
    check: () => reconciler.check(store, 'opaque-local-key', session), reconciler };
}

test('only genuine optional absence selects legacy; malformed advertised metadata fails closed', () => {
  assert.equal(negotiatePeerSession({}, seconds + 600, epoch, epoch), undefined);
  const inherited = Object.create({ peerSession: null });
  assert.equal(negotiatePeerSession(inherited, seconds + 600, epoch, epoch), undefined);
  for (const peerSession of [undefined, null, false, [], {},
    metadata({ contract: 'unknown' }), metadata({ receipt: '' }), metadata({ receipt: 'invalid' }),
    metadata({ expiresAt: seconds }), metadata({ expiresAt: seconds + 601 }), metadata({ expiresAt: '1700000600' }),
    metadata({ checkAfterSeconds: undefined }), metadata({ checkAfterSeconds: 0 }), metadata({ checkAfterSeconds: 31 }),
    metadata({ checkAfterSeconds: 1.5 }), metadata({ offlineGraceSeconds: undefined }), metadata({ offlineGraceSeconds: 91 }),
    metadata({ offlineGraceSeconds: 29 }), metadata({ offlineGraceSeconds: '90' })]) {
    assert.throws(() => negotiatePeerSession({ peerSession }, seconds + 600, epoch, epoch), InvalidSessionReceipt);
  }
  assert.throws(() => negotiatePeerSession({ peerSession: metadata({ expiresAt: seconds + 3601 }) }, seconds + 7200, epoch, epoch), InvalidSessionReceipt);
  assert.throws(() => negotiatePeerSession({ peerSession: metadata() }, undefined, epoch, epoch), InvalidSessionReceipt);
  assert.throws(() => negotiatePeerSession({ peerSession: metadata() }, seconds + 600, epoch, epoch + 600000), InvalidSessionReceipt);
});

test('validated receipts retain capabilities privately, including JSON and inspect serialization', () => {
  const peer = metadata();
  const receipt = negotiatePeerSession({ peerSession: peer }, seconds + 600, epoch, epoch);
  assert.equal(receipt.expiresAt, seconds + 600);
  assert.equal(JSON.stringify(receipt), '{}');
  assert.ok(!inspect(receipt).includes(peer.receipt), 'Capability must not appear in diagnostic object output');
  const shorter = negotiatePeerSession({ peerSession: metadata({ checkAfterSeconds: 1, offlineGraceSeconds: 2 }) }, seconds + 600, epoch, epoch);
  assert.ok(shorter);
});

test('legacy entries remain bounded locally; malformed local advertised state cannot fall back', async () => {
  let calls = 0;
  const guard = new PeerSessionReconciler('https://api.example.test', 'reference-consumer', {
    now: () => epoch, fetcher: () => { calls++; throw new Error('Unexpected status call'); },
  });
  const store = new Map([['legacy', { expires: epoch + 1000 }], ['malformed', { expires: epoch + 1000, peerSession: null }], ['expired', { expires: epoch }]]);
  assert.equal(await guard.check(store, 'legacy'), 'active');
  assert.equal(await guard.check(store, 'malformed'), 'ended');
  assert.equal(await guard.check(store, 'expired'), 'ended');
  assert.equal(calls, 0);
  assert.deepEqual([...store.keys()], ['legacy']);
});

test('due status checks use only the registered client and capability headers with no body', async () => {
  let calls = 0;
  const peer = metadata();
  const f = fixture(async (url, options) => {
    calls++;
    assert.equal(url, 'https://api.example.test/v1/peer-sessions/status');
    assert.equal(options.method, 'POST'); assert.equal(options.redirect, 'error');
    assert.equal(options.body, undefined); assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.headers['x-accesslobby-client-id'], 'reference-consumer');
    assert.ok(options.headers.authorization === `PeerSession ${peer.receipt}`, 'Use the negotiated capability only in its Authorization header');
    return json(status());
  }, peer);
  f.setTime(29999); assert.equal(await f.check(), 'active'); assert.equal(calls, 0);
  f.setTime(30000); assert.equal(await f.check(), 'active'); assert.equal(calls, 1);
  f.setTime(59999); assert.equal(await f.check(), 'active'); assert.equal(calls, 1);
  f.setTime(60000); assert.equal(await f.check(), 'active'); assert.equal(calls, 2);
});

test('outage grace ends at ninety seconds from validation, throttles retries and retains recovery state', async () => {
  let calls = 0, available = false;
  const f = fixture(async () => { calls++; return available ? json(status()) : json({ error: 'session_service_unavailable' }, 503); });
  f.setTime(45000); assert.equal(await f.check(), 'active'); assert.equal(calls, 1);
  f.setTime(59999); assert.equal(await f.check(), 'active'); assert.equal(calls, 1);
  f.setTime(60000); assert.equal(await f.check(), 'active'); assert.equal(calls, 2);
  f.setTime(89999); assert.equal(await f.check(), 'active'); assert.equal(calls, 3);
  f.setTime(90000); assert.equal(await f.check(), 'unavailable'); assert.equal(calls, 3);
  assert.equal(f.store.get('opaque-local-key'), f.session);
  available = true; f.setTime(105000);
  assert.equal(await f.check(), 'active'); assert.equal(calls, 4);
  assert.equal(f.store.get('opaque-local-key'), f.session);
});

test('time spent awaiting an outage consumes grace, and expiry never receives grace', async () => {
  const f = fixture(async () => { f.setTime(91000); throw new Error('Simulated timeout'); });
  f.setTime(88000); assert.equal(await f.check(), 'unavailable');
  f.setTime(600000); assert.equal(await f.check(), 'ended');
  assert.equal(f.store.size, 0);
  f.setTime(0); assert.equal(await f.check(), 'ended');
});

test('malformed, oversized and unrelated denied responses cannot reset last success', async () => {
  const replies = [() => json(status({ contract: 'unknown' })), () => json(status({ active: 'true' })),
    () => json(status({ expiresAt: seconds + 601 })), () => json(status({ checkAfterSeconds: 31 })),
    () => json(status({ expiresAt: 0 })), () => json({ error: 'other_error' }, 401),
    () => new Response('{'), () => new Response(' '.repeat(4097))];
  for (const reply of replies) {
    const f = fixture(async () => reply());
    f.setTime(45000); assert.equal(await f.check(), 'active');
    f.setTime(91000); assert.equal(await f.check(), 'unavailable');
    assert.equal(f.store.size, 1);
  }
});

test('confirmed inactive and invalid capability retire only their captured entry and cannot revive', async () => {
  for (const reply of [() => json(status({ active: false })), () => json({ error: 'invalid_peer_session' }, 401)]) {
    let calls = 0;
    const f = fixture(async () => { calls++; return calls === 1 ? reply() : json(status()); });
    const unaffected = { expires: epoch + 600000 };
    f.store.set('independent-local-key', unaffected);
    f.setTime(30000); assert.equal(await f.check(), 'ended');
    assert.equal(f.store.get('independent-local-key'), unaffected);
    assert.equal(f.store.has('opaque-local-key'), false);
    f.setTime(60000); assert.equal(await f.check(), 'ended'); assert.equal(calls, 1);
    // Even accidentally reattaching the same retired receipt cannot revive it.
    f.store.set('opaque-local-key', f.session);
    assert.equal(await f.check(), 'ended'); assert.equal(calls, 1);
  }
});

test('concurrent due requests share one check and a stale result cannot touch a replacement session', async () => {
  for (const active of [true, false]) {
    let complete, calls = 0;
    const f = fixture(() => { calls++; return new Promise(resolve => { complete = resolve; }); });
    f.setTime(30000);
    const pending = Array.from({ length: 12 }, () => f.check());
    assert.equal(calls, 1);
    const replacement = { expires: epoch + 600000 };
    f.store.set('opaque-local-key', replacement);
    complete(json(status({ active })));
    assert.deepEqual(await Promise.all(pending), Array(12).fill('ended'));
    assert.equal(f.store.get('opaque-local-key'), replacement);
    assert.equal(await f.reconciler.check(f.store, 'opaque-local-key', replacement), 'active');
  }
});

test('a response after logout cannot recreate an absent entry, and independent receipts check separately', async () => {
  let complete;
  const f = fixture(() => new Promise(resolve => { complete = resolve; }));
  f.setTime(30000); const pending = f.check();
  f.store.delete('opaque-local-key'); complete(json(status()));
  assert.equal(await pending, 'ended'); assert.equal(f.store.size, 0);
  let calls = 0;
  const g = fixture(async () => { calls++; return json(status()); });
  const separate = { expires: epoch + 600000, peerSession: negotiatePeerSession({ peerSession: metadata() }, seconds + 600, epoch, epoch) };
  g.store.set('other-key', separate); g.setTime(30000);
  assert.equal(await g.check(), 'active');
  assert.equal(await g.reconciler.check(g.store, 'other-key', separate), 'active'); assert.equal(calls, 2);
});

test('a valid status can shorten expiry and intervals but cannot extend the negotiated authority', async () => {
  let calls = 0;
  const f = fixture(async () => { calls++; return json(status({ expiresAt: seconds + 40, checkAfterSeconds: 1 })); });
  f.setTime(30000); assert.equal(await f.check(), 'active'); assert.equal(calls, 1);
  f.setTime(31000); assert.equal(await f.check(), 'active'); assert.equal(calls, 2);
  f.setTime(40000); assert.equal(await f.check(), 'ended'); assert.equal(calls, 2);
});

test('backwards wall clock denies access until the checked time is reached', async () => {
  let calls = 0;
  const f = fixture(async () => { calls++; return json(status()); });
  f.setTime(-1); assert.equal(await f.check(), 'unavailable'); assert.equal(calls, 0);
  f.setTime(0); assert.equal(await f.check(), 'active');
});

test('a clock rollback inside the cached check window cannot extend receipt grace', async () => {
  let calls = 0;
  const f = fixture(async () => { calls++; return json(status()); });
  f.setTime(20000); assert.equal(await f.check(), 'active');
  f.setTime(10000); assert.equal(await f.check(), 'unavailable'); assert.equal(calls, 0);
  f.setTime(20000); assert.equal(await f.check(), 'active');
});
