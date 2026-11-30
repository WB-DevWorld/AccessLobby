import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeClaims, imageIdentity, recoveryEngines, ownedIdentity, finalOutcome, commandFailure } from './iam-database-recovery.mjs';
import { qualifyNativeLoginCounter, verifyNativeEventPolicy, nativeMonitorStep, nativeMonitorDiagnostic } from './monitor-native-login.mjs';

const issuer = 'http://127.0.0.1:18081/realms/al-recovery-owned';
const expected = { issuer, client: 'accesslobby-recovery-fixture', nonce: 'owned-nonce', now: 1000 };
const id = { iss: issuer, aud: expected.client, sub: 'owned-native-subject', nonce: expected.nonce, iat: 900, exp: 1200 };
const access = { iss: issuer, aud: 'accesslobby-api', azp: expected.client, sub: id.sub, iat: 900, exp: 1200 };

test('restored login still requires current signed issuer, subject, single-client audience and flow nonce', () => {
  assert.equal(nativeClaims(id, access, expected), id.sub);
  assert.equal(nativeClaims({ ...id, aud: [expected.client] }, access, expected), id.sub);
  for (const changed of [{ iss: issuer + '-foreign' }, { sub: '' }, { nonce: 'different-flow' }, { aud: [expected.client, 'foreign'] },
    { azp: 'different-client' }, { exp: 1000 }, { exp: '1200' }, { iat: 1001 }, { iat: undefined }]) {
    assert.throws(() => nativeClaims({ ...id, ...changed }, access, expected));
  }
  for (const changed of [{ iss: issuer + '-foreign' }, { sub: 'different-person' }, { azp: 'different-client' }, { exp: 999 }, { iat: undefined }]) {
    assert.throws(() => nativeClaims(id, { ...access, ...changed }, expected));
  }
});

test('cleanup accepts only exact immutable image/container identities and this unique fixture label', () => {
  const container = 'a'.repeat(64), tag = 'c0804873-93ce-4642-96bb-8855a31c01a8';
  assert.equal(imageIdentity('sha256:' + container), 'sha256:' + container);
  assert.equal(ownedIdentity(container, tag, tag), container);
  for (const value of ['postgres:17.11', 'sha256:short', 'sha256:' + 'g'.repeat(64)]) assert.throws(() => imageIdentity(value));
  assert.throws(() => ownedIdentity('short', tag, tag));
  assert.throws(() => ownedIdentity(container, tag, 'another-owner'));
  assert.throws(() => ownedIdentity(container, 'a'.repeat(36), 'a'.repeat(36)));
});

test('upgrade takes two immutable image identities and fixed old/new versions without a mutable tag or same-image pass', () => {
  const candidate = 'sha256:' + 'a'.repeat(64), baseline = 'sha256:' + 'b'.repeat(64);
  assert.deepEqual(recoveryEngines(candidate), { before: { image: candidate, version: '26.8.2' },
    after: { image: candidate, version: '26.8.2' }, upgrade: false });
  assert.deepEqual(recoveryEngines(candidate, baseline), { before: { image: baseline, version: '26.7.4' },
    after: { image: candidate, version: '26.8.2' }, upgrade: true });
  for (const bad of ['', candidate, 'accesslobby-iam:previous', 'quay.io/keycloak/keycloak:26.7.4', 'sha256:short']) {
    assert.throws(() => recoveryEngines(candidate, bad));
  }
});

test('failed cleanup cannot overwrite the original failed stage or create a passing report', () => {
  const failed = { phase: 'restored_fresh_authentication', category: 'AssertionError' };
  const result = finalOutcome({ checks: { dumpCompleted: true } }, failed, ['owned_container']);
  assert.equal(result.passed, false); assert.deepEqual(result.failure, failed);
  assert.deepEqual(result.cleanup, { passed: false, failedSteps: ['owned_container'] });
  assert.equal(finalOutcome({}, undefined, ['private_inputs']).passed, false);
  assert.equal(finalOutcome({}, failed, []).passed, false);
  assert.equal(finalOutcome({}, undefined, []).passed, true);
  assert.throws(() => finalOutcome({}, undefined, ['raw private response!']));
});

test('native command diagnostics retain fixed SQLSTATE/status only and never private process details', () => {
  const privateValue = 'PRIVATE_FIXTURE_PASSWORD_AND_DATABASE';
  const error = { code: 2, signal: 'SIGTERM', message: privateValue, stdout: privateValue,
    stderr: 'FATAL:  57P01\n' + privateValue, command: privateValue, args: [privateValue] };
  assert.deepEqual(commandFailure(error, 'postgres'), { kind: 'postgres', exitCode: 2, signal: 'SIGTERM', sqlState: '57P01' });
  assert(!JSON.stringify(commandFailure(error, 'postgres')).includes(privateValue));
  assert.deepEqual(commandFailure({ code: 'ENOENT', stderr: 'ERROR:  42P01\n' + privateValue }, 'postgres'),
    { kind: 'postgres', code: 'ENOENT', sqlState: '42P01' });
  assert.deepEqual(commandFailure({ ...error, stderr: 'FATAL: password authentication failed for ' + privateValue }, 'postgres'),
    { kind: 'postgres', exitCode: 2, signal: 'SIGTERM' });
  assert.deepEqual(commandFailure(error, 'docker'), { kind: 'docker', exitCode: 2, signal: 'SIGTERM' });
  assert.deepEqual(commandFailure({ code: privateValue, signal: privateValue, stderr: privateValue }, 'storage'), { kind: 'storage' });
});

function monitorFixture({ failMetrics = false, wrongPrivileges = false, ignoreExclusion = false, extraError = false, failCleanup = false } = {}) {
  const calls = [], fixedSql = 'SELECT json_build_object()', database = 'al_recovery_iam_before';
  let enabled = [], count = 0, transaction = false, credentials;
  const owner = { query: async sql => {
    if (sql.startsWith('CREATE ROLE')) calls.push('create-role');
    if (sql.startsWith('DROP OWNED')) calls.push('drop-owned');
    if (sql.startsWith('DROP ROLE')) { calls.push('drop-role'); if (failCleanup) throw Error('PRIVATE-SENTINEL-cleanup'); }
    return { rows: [{ count: 0 }] };
  }, end: async () => calls.push('owner-end') };
  const reader = { query: async (sql, args) => {
    if (sql === 'BEGIN READ ONLY') { assert.equal(transaction, false); transaction = true; }
    if (sql === 'COMMIT' || sql === 'ROLLBACK') { transaction = false; calls.push(sql.toLowerCase()); }
    if (sql.startsWith('SELECT current_user=')) {
      assert.equal(transaction, true); assert.deepEqual(args, [credentials.user]);
      return { rows: [{ exact_login: true, read_only: !wrongPrivileges, read_only_default: true, unprivileged_role: true,
        no_role_membership: true, sensitive_tables_denied: true, column_grants_only: true, writes_denied: true }] };
    }
    if (sql === fixedSql) {
      assert.equal(transaction, true); if (failMetrics) throw Error('PRIVATE-SENTINEL-metrics');
      return { rows: [{ json_build_object: { eventsEnabled: true,
        loginErrorsRecorded: ignoreExclusion || !enabled.length || enabled.includes('LOGIN_ERROR'), loginErrors: count } }] };
    }
    if (sql.startsWith('SELECT t.value FROM public.realm_enabled_event_types')) return { rows: enabled.map(value => ({ value })) };
    return { rows: [] };
  }, end: async () => calls.push('reader-end') };
  return { calls, options: { fixedSql, database, environment: { CI: 'true', GITHUB_ACTIONS: 'true' },
    openOwner: async () => owner,
    openMonitor: async value => { credentials = value; assert.match(value.user, /^al_monitor_[a-f0-9]{24}$/);
      assert.match(value.password, /^[a-f0-9]{64}$/); calls.push('monitor-login'); return reader; },
    setEventTypes: async types => { enabled = types; calls.push('event-policy'); return {
      eventsEnabled: true, eventsExpiration: 600, enabledEventTypes: types.length ? types : ['LOGIN', 'LOGIN_ERROR', 'LOGOUT'],
      eventsListeners: [], adminEventsEnabled: false, adminEventsDetailsEnabled: false }; },
    failLogin: async () => { calls.push('browser-refusal'); count += extraError ? 2 : 1; return true; } } };
}

test('monitor native probe refuses outside owned CI before connection and accepts only the fixed IAM databases', async () => {
  for (const delta of [{ environment: {} }, { database: 'existing-iam' }]) {
    const f = monitorFixture(); await assert.rejects(qualifyNativeLoginCounter({ ...f.options, ...delta }));
    assert.deepEqual(f.calls, []);
  }
});

test('monitor probe requires policy controls, one browser refusal and separate restricted read-only login, then removes its exact role', async () => {
  const f = monitorFixture(); const result = await qualifyNativeLoginCounter(f.options);
  assert.equal(result.loginErrorsBefore, 0); assert.equal(result.loginErrorsAfter, 1);
  assert.equal(result.cleanupPassed, true); assert.equal(result.explicitExclusionRefused, true);
  assert.equal(f.calls.filter(value => value === 'browser-refusal').length, 1);
  assert.deepEqual(f.calls.slice(-4), ['reader-end', 'drop-owned', 'drop-role', 'owner-end']);
  assert(!JSON.stringify(result).includes('al_monitor_')); assert(!JSON.stringify(result).includes('PRIVATE-SENTINEL'));
});

test('monitor probe rolls back denied reads and cannot pass with unsafe privilege, ignored policy, extra event or failed role cleanup', async () => {
  for (const mode of ['failMetrics', 'wrongPrivileges', 'ignoreExclusion', 'extraError', 'failCleanup']) {
    const f = monitorFixture({ [mode]: true }); await assert.rejects(qualifyNativeLoginCounter(f.options));
    assert.deepEqual(f.calls.slice(-4), ['reader-end', 'drop-owned', 'drop-role', 'owner-end']);
    if (['failMetrics', 'wrongPrivileges'].includes(mode)) assert(f.calls.includes('rollback'));
  }
});

test('native default event-type projection accepts exactly empty stored policy and keeps explicit policy checks exact', async () => {
  const defaults = { eventsEnabled: true, eventsExpiration: 600, enabledEventTypes: ['LOGIN', 'LOGIN_ERROR', 'LOGOUT'],
    eventsListeners: [], adminEventsEnabled: false, adminEventsDetailsEnabled: false };
  // The old API deep-equality rejected this source-confirmed native projection.
  assert.throws(() => assert.deepEqual(defaults.enabledEventTypes, []));
  await verifyNativeEventPolicy(defaults, [], []);
  for (const [actual, expected, stored, stage] of [
    [defaults, [], ['LOGOUT'], 'stored_policy_match'],
    [{ ...defaults, enabledEventTypes: ['LOGOUT'] }, [], [], 'policy_enabledEventTypes'],
    [{ ...defaults, enabledEventTypes: [] }, [], [], 'policy_enabledEventTypes'],
    [{ ...defaults, enabledEventTypes: ['LOGIN_ERROR', 'LOGIN_ERROR'] }, [], [], 'policy_enabledEventTypes'],
    [defaults, ['LOGIN_ERROR'], ['LOGIN_ERROR'], 'policy_enabledEventTypes'],
    [{ ...defaults, eventsListeners: ['unexpected'] }, [], [], 'policy_eventsListeners']
  ]) {
    await assert.rejects(verifyNativeEventPolicy(actual, expected, stored), error => {
      assert.deepEqual(nativeMonitorDiagnostic(error), { stage, category: 'AssertionError' }); return true;
    });
  }
  await verifyNativeEventPolicy({ ...defaults, enabledEventTypes: ['LOGOUT'] }, ['LOGOUT'], ['LOGOUT']);
  await verifyNativeEventPolicy({ ...defaults, enabledEventTypes: ['LOGIN_ERROR'] }, ['LOGIN_ERROR'], ['LOGIN_ERROR']);
});

test('native monitor failure diagnostics retain only fixed stages/categories and preserve the original read failure through failed cleanup', async () => {
  const f = monitorFixture({ failMetrics: true, failCleanup: true });
  await assert.rejects(qualifyNativeLoginCounter(f.options), error => {
    assert.deepEqual(nativeMonitorDiagnostic(error), { stage: 'fixed_metrics_read', category: 'native_operation_failed' });
    assert(!JSON.stringify(nativeMonitorDiagnostic(error)).includes('PRIVATE-SENTINEL')); return true;
  });
  const raw = Object.assign(new Error('PRIVATE-SENTINEL-token-subject-url'), { stage: 'PRIVATE-SENTINEL-stage', code: '42501' });
  assert.equal(nativeMonitorDiagnostic(raw), null);
  await assert.rejects(nativeMonitorStep('policy_write_readback', () => nativeMonitorStep('stored_policy_read', async () => { throw raw; })), error => {
    assert.deepEqual(nativeMonitorDiagnostic(error), { stage: 'stored_policy_read', category: 'native_privilege_refused' });
    return true;
  });
  let called = false;
  await assert.rejects(nativeMonitorStep('PRIVATE-SENTINEL-stage', async () => { called = true; })); assert.equal(called, false);
});
