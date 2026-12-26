import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_REQUEST_BUDGET_CONFIG, REQUEST_BUDGET_CLASSES, RequestBudgets,
  RequestBudgetConfigurationError, RequestBudgetInputError, loadRequestBudgetConfig, shareRequestBudget,
  type RequestBudgetClass, type RequestBudgetConfig, type RequestBudgetDecision,
} from '../src/request-budget.js';

const PERSON = 'a0000000-0000-4000-8000-000000000001';
const OTHER_PERSON = 'a0000000-0000-4000-8000-000000000002';
const subject = { personId: PERSON, clientId: 'accesslobby-web' };

function fixture(overrides: Partial<RequestBudgetConfig> = {}, limits: Partial<Record<RequestBudgetClass,
  { capacity: number; refillPerMinute: number }>> = {}) {
  let now = 0;
  const config = { ...DEFAULT_REQUEST_BUDGET_CONFIG, maxBucketsPerClass: 16,
    ...overrides, limits: { ...DEFAULT_REQUEST_BUDGET_CONFIG.limits, ...limits } };
  const budgets = new RequestBudgets(config, { now: () => now });
  return { budgets, config, at: (value: number) => { now = value; } };
}

function denied(value: RequestBudgetDecision, seconds: number) {
  assert.deepEqual(value, { allowed: false, status: 429, error: 'request_budget_exceeded', retryAfterSeconds: seconds });
  assert.equal(Object.isFrozen(value), true);
}

test('generous defaults retain a complete burst and deny categorically at the next request', () => {
  const f = fixture();
  for (let index = 0; index < 12; index++) {
    assert.equal(f.budgets.decidePrivate('expensive-export', subject).allowed, true);
  }
  denied(f.budgets.decidePrivate('expensive-export', subject), 10);
  f.at(9_999);
  denied(f.budgets.decidePrivate('expensive-export', subject), 1);
  f.at(10_000);
  assert.equal(f.budgets.decidePrivate('expensive-export', subject).allowed, true);
});

test('millisecond integer credits refill exactly despite repeated denied requests', () => {
  const f = fixture({}, { 'private-read': { capacity: 1, refillPerMinute: 1 } });
  assert.equal(f.budgets.decidePrivate('private-read', subject).allowed, true);
  for (const time of [1, 17, 1234, 12_345, 30_001, 59_999]) {
    f.at(time);
    assert.equal(f.budgets.decidePrivate('private-read', subject).allowed, false);
  }
  f.at(60_000);
  assert.equal(f.budgets.decidePrivate('private-read', subject).allowed, true);
  denied(f.budgets.decidePrivate('private-read', subject), 60);
});

test('backwards clock never grants refill and catches up without resetting observation', () => {
  const f = fixture({}, { 'private-read': { capacity: 1, refillPerMinute: 60 } });
  f.at(10_000);
  assert.equal(f.budgets.decidePrivate('private-read', subject).allowed, true);
  f.at(9_000);
  denied(f.budgets.decidePrivate('private-read', subject), 1);
  f.at(10_999);
  denied(f.budgets.decidePrivate('private-read', subject), 1);
  f.at(11_000);
  assert.equal(f.budgets.decidePrivate('private-read', subject).allowed, true);
});

test('refill caps at capacity after long idle without unsafe multiplication', () => {
  const f = fixture({}, { 'private-read': { capacity: 2, refillPerMinute: 1 } });
  assert.equal(f.budgets.decidePrivate('private-read', subject).allowed, true);
  f.at(Number.MAX_SAFE_INTEGER - 1);
  assert.equal(f.budgets.decidePrivate('private-read', subject).allowed, true);
  assert.equal(f.budgets.decidePrivate('private-read', subject).allowed, true);
  denied(f.budgets.decidePrivate('private-read', subject), 60);
});

test('verified person, case-sensitive client and operation class have independent budgets', () => {
  const f = fixture({}, { 'private-read': { capacity: 1, refillPerMinute: 1 },
    'expensive-export': { capacity: 1, refillPerMinute: 1 } });
  assert.equal(f.budgets.decidePrivate('private-read', subject).allowed, true);
  denied(f.budgets.decidePrivate('private-read', { ...subject, personId: PERSON.toUpperCase() }), 60);
  assert.equal(f.budgets.decidePrivate('private-read', { ...subject, personId: OTHER_PERSON }).allowed, true);
  assert.equal(f.budgets.decidePrivate('private-read', { ...subject, clientId: 'AccessLobby-Web' }).allowed, true);
  assert.equal(f.budgets.decidePrivate('expensive-export', subject).allowed, true);
});

test('server IPv4 and equivalent mapped IPv6 addresses share one anonymous allowance', () => {
  const f = fixture({}, { 'auth-resolution': { capacity: 1, refillPerMinute: 1 } });
  assert.equal(f.budgets.decideAnonymous('auth-resolution', '192.0.2.7').allowed, true);
  denied(f.budgets.decideAnonymous('auth-resolution', '::ffff:192.0.2.7'), 60);
  denied(f.budgets.decideAnonymous('auth-resolution', '0:0:0:0:0:ffff:c000:207'), 60);
  assert.equal(f.budgets.decideAnonymous('auth-resolution', '192.0.2.8').allowed, true);
});

test('IPv6 compression and case aliases share one allowance', () => {
  const f = fixture({}, { capability: { capacity: 1, refillPerMinute: 1 } });
  assert.equal(f.budgets.decideAnonymous('capability', '2001:DB8:0:0:0:0:0:1').allowed, true);
  denied(f.budgets.decideAnonymous('capability', '2001:db8::1'), 60);
});

test('missing, malformed and forwarding-list identities share a bounded unknown bucket', () => {
  const f = fixture({}, { 'auth-resolution': { capacity: 1, refillPerMinute: 1 } });
  assert.equal(f.budgets.decideAnonymous('auth-resolution', undefined).allowed, true);
  for (const value of ['', '192.0.2.1, 192.0.2.2', 'for=192.0.2.1', 'not-an-address', 'x'.repeat(129)]) {
    denied(f.budgets.decideAnonymous('auth-resolution', value), 60);
  }
  // Class separation: a malformed caller cannot consume capability's table via auth resolution.
  assert.equal(f.budgets.decideAnonymous('capability', undefined).allowed, true);
});

test('bounded tables refuse new identities without evicting depleted existing buckets', () => {
  const f = fixture({}, { capability: { capacity: 1, refillPerMinute: 1 } });
  for (let index = 1; index <= 16; index++) {
    assert.equal(f.budgets.decideAnonymous('capability', `192.0.2.${index}`).allowed, true);
  }
  denied(f.budgets.decideAnonymous('capability', '198.51.100.1'), 60);
  denied(f.budgets.decideAnonymous('capability', '198.51.100.2'), 60);
  denied(f.budgets.decideAnonymous('capability', '192.0.2.1'), 60);
  assert.equal(f.budgets.decidePrivate('private-read', subject).allowed, true);
  f.at(60_000);
  assert.equal(f.budgets.decideAnonymous('capability', '198.51.100.1').allowed, true);
});

test('idle expiry cannot reset a partially refilled depleted bucket', () => {
  const f = fixture({ idleTtlSeconds: 60 }, { 'expensive-export': { capacity: 2, refillPerMinute: 1 } });
  for (let index = 1; index <= 16; index++) {
    const value = { personId: `a0000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`, clientId: 'web' };
    assert.equal(f.budgets.decidePrivate('expensive-export', value).allowed, true);
    assert.equal(f.budgets.decidePrivate('expensive-export', value).allowed, true);
  }
  f.at(60_000);
  denied(f.budgets.decidePrivate('expensive-export', { personId: PERSON, clientId: 'new-client' }), 60);
  const old = { personId: PERSON, clientId: 'web' };
  assert.equal(f.budgets.decidePrivate('expensive-export', old).allowed, true);
  denied(f.budgets.decidePrivate('expensive-export', old), 60);
  f.at(120_000);
  assert.equal(f.budgets.decidePrivate('expensive-export', { personId: PERSON, clientId: 'new-client' }).allowed, true);
});

test('idle fully replenished entries are reclaimable and budgets remain independent per instance', () => {
  const f = fixture({ idleTtlSeconds: 60 }, { capability: { capacity: 1, refillPerMinute: 1 } });
  assert.equal(f.budgets.decideAnonymous('capability', '192.0.2.1').allowed, true);
  f.at(60_000);
  assert.equal(f.budgets.decideAnonymous('capability', '192.0.2.1').allowed, true);
  const second = fixture({}, { capability: { capacity: 1, refillPerMinute: 1 } });
  assert.equal(second.budgets.decideAnonymous('capability', '192.0.2.1').allowed, true);
});

test('validated environment overrides preserve all classes and immutable policy', () => {
  const config = loadRequestBudgetConfig({ REQUEST_BUDGET_MAX_BUCKETS_PER_CLASS: '32',
    REQUEST_BUDGET_IDLE_TTL_SECONDS: '60', REQUEST_BUDGET_EXPENSIVE_EXPORT_CAPACITY: '2',
    REQUEST_BUDGET_EXPENSIVE_EXPORT_REFILL_PER_MINUTE: '3' });
  assert.equal(config.maxBucketsPerClass, 32);
  assert.equal(config.idleTtlSeconds, 60);
  assert.deepEqual(config.limits['expensive-export'], { capacity: 2, refillPerMinute: 3 });
  assert.deepEqual(Object.keys(config.limits), [...REQUEST_BUDGET_CLASSES]);
  assert.equal(Object.isFrozen(config), true);
  assert.equal(Object.isFrozen(config.limits), true);
  assert.equal(Object.isFrozen(config.limits['expensive-export']), true);
});

test('malformed, unsafe, out-of-range, disabling and misspelled config refuses without echoing values', () => {
  for (const value of ['', '0', '-1', '1.5', '1e3', '01', 'Infinity', '9007199254740992', 'SECRET=do-not-log']) {
    assert.throws(() => loadRequestBudgetConfig({ REQUEST_BUDGET_PRIVATE_READ_CAPACITY: value }),
      (error: unknown) => error instanceof RequestBudgetConfigurationError && !error.message.includes(value || 'SECRET'));
  }
  for (const env of [
    { REQUEST_BUDGET_MAX_BUCKETS_PER_CLASS: '20001' }, { REQUEST_BUDGET_IDLE_TTL_SECONDS: '59' },
    { REQUEST_BUDGET_PRIVATE_READ_CAPACITY: '10001' }, { REQUEST_BUDGET_PRIVATE_READ_REFILL_PER_MINUTE: '60001' },
    { REQUEST_BUDGET_DISABLED: 'true' }, { REQUEST_BUDGET_PRIVATE_READ_CAPCITY: '10' },
  ]) assert.throws(() => loadRequestBudgetConfig(env), RequestBudgetConfigurationError);
});

test('constructor validates and copies policy instead of keeping caller-mutable references', () => {
  const source = { ...DEFAULT_REQUEST_BUDGET_CONFIG, limits: { ...DEFAULT_REQUEST_BUDGET_CONFIG.limits,
    'private-read': { capacity: 1, refillPerMinute: 1 } } };
  const budgets = new RequestBudgets(source, { now: () => 0 });
  source.limits['private-read'].capacity = 100;
  assert.equal(budgets.decidePrivate('private-read', subject).allowed, true);
  denied(budgets.decidePrivate('private-read', subject), 60);
  assert.throws(() => new RequestBudgets({ ...source, maxBucketsPerClass: 0 }), RequestBudgetConfigurationError);
  assert.throws(() => new RequestBudgets({ ...source, limits: {} } as RequestBudgetConfig), RequestBudgetConfigurationError);
});

test('invalid private inputs, class crossovers and broken clocks fail categorically', () => {
  const f = fixture();
  for (const value of [{ personId: 'provider-sub', clientId: 'web' }, { personId: PERSON, clientId: '' },
    { personId: PERSON, clientId: 'SECRET=\nprivate' }, { personId: PERSON, clientId: 'x'.repeat(513) }]) {
    assert.throws(() => f.budgets.decidePrivate('private-read', value), RequestBudgetInputError);
  }
  assert.throws(() => f.budgets.decidePrivate('capability' as never, subject), RequestBudgetInputError);
  assert.throws(() => f.budgets.decideAnonymous('private-read' as never, '192.0.2.1'), RequestBudgetInputError);
  for (const value of [NaN, Infinity, -1, Number.MAX_SAFE_INTEGER + 1]) {
    f.at(value);
    assert.throws(() => f.budgets.decidePrivate('private-read', subject), RequestBudgetInputError);
  }
});

test('decision and limiter serialization expose no raw subjects, client, address or secret state', () => {
  const f = fixture({}, { 'private-read': { capacity: 1, refillPerMinute: 1 } });
  f.budgets.decidePrivate('private-read', { personId: PERSON, clientId: 'private-client-id' });
  f.budgets.decideAnonymous('auth-resolution', '192.0.2.44');
  const output = JSON.stringify([f.budgets, f.budgets.decidePrivate('private-read',
    { personId: PERSON, clientId: 'private-client-id' })]);
  for (const value of [PERSON, 'private-client-id', '192.0.2.44', 'credits', 'buckets']) {
    assert.equal(output.includes(value), false);
  }
});

test('verified anonymous-class buckets are per person and client and independent of the socket failure bucket', () => {
  const f = fixture({}, { capability: { capacity: 2, refillPerMinute: 1 }, 'auth-resolution': { capacity: 1, refillPerMinute: 1 } });
  // A drained socket failure bucket never blocks a verified person on the same class.
  assert.equal(f.budgets.decideAnonymous('capability', '192.0.2.9').allowed, true);
  assert.equal(f.budgets.decideAnonymous('capability', '192.0.2.9').allowed, true);
  denied(f.budgets.decideAnonymous('capability', '192.0.2.9'), 60);
  assert.equal(f.budgets.decideVerified('capability', subject).allowed, true);
  assert.equal(f.budgets.decideVerified('capability', subject).allowed, true);
  denied(f.budgets.decideVerified('capability', subject), 60);
  // Case-insensitive person, exact client: another person or client is unaffected.
  denied(f.budgets.decideVerified('capability', { ...subject, personId: PERSON.toUpperCase() }), 60);
  assert.equal(f.budgets.decideVerified('capability', { ...subject, personId: OTHER_PERSON }).allowed, true);
  assert.equal(f.budgets.decideVerified('capability', { ...subject, clientId: 'peer-two' }).allowed, true);
  // Verified buckets of one anonymous class do not spend another class or the private classes.
  assert.equal(f.budgets.decideVerified('auth-resolution', subject).allowed, true);
  denied(f.budgets.decideVerified('auth-resolution', subject), 60);
  assert.equal(f.budgets.decideAnonymous('auth-resolution', '192.0.2.9').allowed, true);
  assert.equal(f.budgets.decidePrivate('private-read', subject).allowed, true);
  f.at(60_000);
  assert.equal(f.budgets.decideVerified('capability', subject).allowed, true);
});

test('hostile socket churn filling the failure table cannot refuse new verified subjects', () => {
  const f = fixture({}, { capability: { capacity: 1, refillPerMinute: 1 } });
  for (let index = 1; index <= 16; index++) {
    assert.equal(f.budgets.decideAnonymous('capability', `192.0.2.${index}`).allowed, true);
  }
  denied(f.budgets.decideAnonymous('capability', '198.51.100.1'), 60);
  for (let index = 1; index <= 16; index++) {
    const value = { personId: `a0000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`, clientId: 'peer' };
    assert.equal(f.budgets.decideVerified('capability', value).allowed, true);
  }
  // The verified table has its own bound and conservatively refuses a seventeenth depleted identity.
  denied(f.budgets.decideVerified('capability', { personId: PERSON, clientId: 'peer-new' }), 60);
});

test('verified decisions reject unverified-looking inputs and private classes', () => {
  const f = fixture();
  for (const value of [{ personId: 'provider-sub', clientId: 'web' }, { personId: PERSON, clientId: '' },
    { personId: PERSON, clientId: 'bad client' }, { personId: PERSON, clientId: 'x'.repeat(513) }, null as never]) {
    assert.throws(() => f.budgets.decideVerified('capability', value), RequestBudgetInputError);
  }
  assert.throws(() => f.budgets.decideVerified('private-read' as never, subject), RequestBudgetInputError);
});

test('several API copies together never allow more than the one limit', () => {
  const copies = 2, shared = shareRequestBudget(DEFAULT_REQUEST_BUDGET_CONFIG, String(copies));
  let allowed = 0;
  // Two copies, one clock that stands still, one person who asks each copy far more often than allowed.
  for (let copy = 0; copy < copies; copy++) {
    const budgets = new RequestBudgets(shared, { now: () => 0 });
    for (let asked = 0; asked < 1000; asked++) if (budgets.decidePrivate('private-read', subject).allowed) allowed++;
  }
  assert.equal(allowed, DEFAULT_REQUEST_BUDGET_CONFIG.limits['private-read'].capacity);
  assert.equal(shareRequestBudget(DEFAULT_REQUEST_BUDGET_CONFIG, undefined), DEFAULT_REQUEST_BUDGET_CONFIG);
  assert.equal(shareRequestBudget({ ...DEFAULT_REQUEST_BUDGET_CONFIG, limits: { ...DEFAULT_REQUEST_BUDGET_CONFIG.limits,
    'expensive-export': { capacity: 1, refillPerMinute: 1 } } }, '3').limits['expensive-export'].capacity, 1);
  for (const value of ['0', '10', '2.5', 'two', '-1']) assert.throws(() => shareRequestBudget(DEFAULT_REQUEST_BUDGET_CONFIG, value), RequestBudgetConfigurationError);
});
