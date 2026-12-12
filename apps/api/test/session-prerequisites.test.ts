import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isCurrentPersonAuthentication } from '../src/identity.js';
import { logoutEventRetentionSeconds, maximumSessionLifetimeSeconds, revocationCleanupBatchSize,
  revocationMarkerLifetimeSeconds } from '../src/logout.js';

// ADR 022 prerequisites: nothing may outlive a revocation marker, and a person
// cutoff fences the sign-in itself, not only the token issue time.

test('the person cutoff fences auth_time as well as iat and keeps the legacy iat-only rule when auth_time is absent', () => {
  const cutoff = 1_800_000_000, person = { sessionNotBefore: cutoff };
  // No cutoff: unchanged.
  assert.equal(isCurrentPersonAuthentication({}, {}), true);
  assert.equal(isCurrentPersonAuthentication({}, { issuedAt: 1, authTime: 1 }), true);
  // Legacy tokens without auth_time: iat alone decides, exactly as before.
  assert.equal(isCurrentPersonAuthentication(person, { issuedAt: cutoff }), true);
  assert.equal(isCurrentPersonAuthentication(person, { issuedAt: cutoff - 1 }), false);
  assert.equal(isCurrentPersonAuthentication(person, {}), false, 'absent iat never passes a cutoff');
  // A token refreshed or reissued from an older sign-in after the cutoff.
  assert.equal(isCurrentPersonAuthentication(person, { issuedAt: cutoff + 600, authTime: cutoff - 1 }), false);
  assert.equal(isCurrentPersonAuthentication(person, { issuedAt: cutoff + 600, authTime: cutoff - 7200 }), false);
  // A genuine new sign-in at or after the cutoff.
  assert.equal(isCurrentPersonAuthentication(person, { issuedAt: cutoff, authTime: cutoff }), true);
  assert.equal(isCurrentPersonAuthentication(person, { issuedAt: cutoff + 600, authTime: cutoff + 1 }), true);
  // auth_time never substitutes for an old or absent iat.
  assert.equal(isCurrentPersonAuthentication(person, { issuedAt: cutoff - 1, authTime: cutoff }), false);
  assert.equal(isCurrentPersonAuthentication(person, { authTime: cutoff + 1 }), false);
  // Hand-built malformed values cannot skip the fence.
  for (const authTime of [Number.NaN, 0.5, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '1800000001' as unknown as number, null as unknown as number]) {
    assert.equal(isCurrentPersonAuthentication(person, { issuedAt: cutoff + 1, authTime }), false, `authTime ${String(authTime)}`);
  }
  for (const sessionNotBefore of [-1, 0.5, Number.NaN]) {
    assert.equal(isCurrentPersonAuthentication({ sessionNotBefore }, { issuedAt: cutoff, authTime: cutoff }), false);
  }
});

test('revocation markers and replay detection outlive the approved 12-hour maximum session', () => {
  assert.equal(maximumSessionLifetimeSeconds, 12 * 3600, 'owner-approved standard maximum, ADR 022 decision 2');
  assert.ok(revocationMarkerLifetimeSeconds > maximumSessionLifetimeSeconds);
  assert.equal(revocationMarkerLifetimeSeconds, 13 * 3600);
  assert.ok(logoutEventRetentionSeconds >= revocationMarkerLifetimeSeconds);
  assert.ok(Number.isSafeInteger(revocationCleanupBatchSize) && revocationCleanupBatchSize > 0 && revocationCleanupBatchSize <= 5000);
});

test('only the logout module writes or cleans revocation markers, and it uses the named lifetime', () => {
  const source = new URL('../src/', import.meta.url);
  const writers: string[] = [];
  for (const name of readdirSync(source).filter(file => file.endsWith('.ts'))) {
    const text = readFileSync(new URL(name, source), 'utf8');
    if (/(INSERT\s+INTO|DELETE\s+FROM|UPDATE)\s+(revoked_oidc_sessions|oidc_logout_events)\b/i.test(text)) writers.push(name);
  }
  assert.deepEqual(writers, ['logout.ts'], 'route every marker write through recordSessionRevocation');
  const logout = readFileSync(new URL('logout.ts', source), 'utf8');
  assert.doesNotMatch(logout, /interval\s+'\d+\s*(hour|hours|minute|minutes|second|seconds)'/i,
    'no hard-coded marker or event interval may bypass the named lifetime');
  assert.match(logout, /revocationMarkerLifetimeSeconds\]/);
  assert.match(logout, /logoutEventRetentionSeconds, revocationCleanupBatchSize\]/);
});
