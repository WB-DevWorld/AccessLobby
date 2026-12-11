import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, symlinkSync, linkSync, existsSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { main, parsePrivateJson, readProtectedJson, requestFixtureRecoveryEmail, DEFAULT_ACCESS_TOKEN_LIFESPAN,
  expectedAccessTokenLifespan } from './request-fixture-recovery-email.mjs';

const apiRoot = process.env.AL_RECOVERY_API_PACKAGE_ROOT ?? resolve(new URL('../../apps/api', import.meta.url).pathname);
const require = createRequire(join(apiRoot, 'package.json'));
const { generateKeyPair, exportJWK, SignJWT } = await import(pathToFileURL(require.resolve('jose')).href);
const keys = await generateKeyPair('RS256'); const publicKey = { ...await exportJWK(keys.publicKey), kid: 'owned-unit', alg: 'RS256', use: 'sig' };
const base = 'http://127.0.0.1:18881', issuer = base + '/realms/accesslobby-first-party';
const beforeCi = process.env.CI; process.env.CI = 'true';
const beforeLifespan = process.env.IAM_ACCESS_TOKEN_LIFESPAN; delete process.env.IAM_ACCESS_TOKEN_LIFESPAN;
test.after(() => { if (beforeCi === undefined) delete process.env.CI; else process.env.CI = beforeCi;
  if (beforeLifespan === undefined) delete process.env.IAM_ACCESS_TOKEN_LIFESPAN; else process.env.IAM_ACCESS_TOKEN_LIFESPAN = beforeLifespan; });
async function withLifespan(value, run) {
  process.env.IAM_ACCESS_TOKEN_LIFESPAN = value;
  try { await run(); } finally { delete process.env.IAM_ACCESS_TOKEN_LIFESPAN; }
}

async function fixture({ tokenClaims, tokenIssuer, tokenKey = keys.privateKey, realmChanges, actionChanges, userChanges,
  clientChanges, serverVersion = '26.7.4', sendBehavior, preRequestRead, postRead, configChanges, sessionChanges,
  expiresAfterSeconds = 60, issuedAtOffset = 0, omitSubject = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'al-recovery-test-')); chmodSync(root, 0o700);
  const state = join(root, 'state'); mkdirSync(state, { mode: 0o700 });
  const id = randomUUID(), operationId = randomUUID();
  const signer = new SignJWT({ sid: randomUUID(), azp: 'admin-cli', typ: 'Bearer', ...tokenClaims });
  if (!omitSubject) signer.setSubject(id);
  const token = await signer
    .setProtectedHeader({ alg: 'RS256', kid: 'owned-unit' }).setIssuer(tokenIssuer ?? base + '/realms/master')
    .setIssuedAt(Math.floor(Date.now() / 1000) + issuedAtOffset)
    .setExpirationTime(Math.floor(Date.now() / 1000) + expiresAfterSeconds).sign(tokenKey);
  const sessionFile = join(root, 'session.json'), configFile = join(root, 'request.json');
  const config = { contract: 'accesslobby.fixture-recovery-email-config.v1', profile: 'owned-native-fixture', base, issuer,
    engineVersion: '26.7.4', target: { id, username: 'al-qual-jane', email: 'private-fixture@example.invalid' },
    approval: { reference: 'RECOVERY-UNIT-ONLY', quiescentFixture: true }, sessionFile, stateDirectory: state, operationId, ...configChanges };
  writeFileSync(sessionFile, JSON.stringify({ contract: 'accesslobby.private-iam-admin-session.v1', access_token: token, ...sessionChanges }), { mode: 0o600 });
  writeFileSync(configFile, JSON.stringify(config), { mode: 0o600 });
  const realm = { realm: 'accesslobby-first-party', enabled: true, verifyEmail: false, resetPasswordAllowed: false,
    duplicateEmailsAllowed: false, accessTokenLifespan: DEFAULT_ACCESS_TOKEN_LIFESPAN, smtpServer: { host: '127.0.0.1', from: 'fixture@example.invalid' }, ...realmChanges };
  const action = { alias: 'UPDATE_PASSWORD', enabled: true, defaultAction: false, ...actionChanges };
  const user = { id, username: 'al-qual-jane', email: 'private-fixture@example.invalid', emailVerified: true, enabled: true,
    firstName: 'Private', lastName: 'Fixture', requiredActions: [], ...userChanges };
  const calls = []; let puts = 0, userReads = 0;
  const fetcher = async (url, options) => {
    const u = new URL(url); calls.push({ method: options.method, path: u.pathname, body: options.body, redirect: options.redirect });
    let value;
    if (u.pathname === '/realms/master/protocol/openid-connect/certs') value = { keys: [publicKey] };
    else if (u.pathname === '/admin/serverinfo') value = { systemInfo: { version: serverVersion } };
    else if (u.pathname === '/admin/realms/master/clients') value = [{ clientId: 'admin-cli', enabled: true, serviceAccountsEnabled: false, protocol: 'openid-connect', ...clientChanges }];
    else if (u.pathname === '/admin/realms/accesslobby-first-party') value = realm;
    else if (u.pathname.endsWith('/authentication/required-actions/UPDATE_PASSWORD')) value = action;
    else if (u.pathname === '/admin/realms/accesslobby-first-party/users/' + id) {
      userReads++;
      if (userReads === 2 && preRequestRead) await preRequestRead({ root, state, user, realm, action });
      value = userReads >= 3 && postRead ? await postRead({ root, state, user, realm, action }) : user;
    } else if (u.pathname.endsWith('/execute-actions-email') && options.method === 'PUT') {
      puts++; if (sendBehavior) return sendBehavior({ root, state, options });
      return new Response(null, { status: 204 });
    } else throw new Error('Unit stub refused unowned path');
    return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const invoke = send => requestFixtureRecoveryEmail({ configFile, send, apiPackageRoot: apiRoot }, { fetcher });
  return { root, state, config, configFile, sessionFile, token, user, realm, calls, invoke, putCount: () => puts,
    close: () => rmSync(root, { recursive: true, force: true }) };
}
async function using(options, run) { const f = await fixture(options); try { await run(f); } finally { f.close(); } }

test('strict private JSON rejects duplicate keys, nonfinite numbers and trailing data', () => {
  for (const raw of ['{"a":1,"a":2}', '{"a":{"z":1,"z":2}}', '{"a":1e999}', '{"a":true}{}', '[1,]', '{"a":"bad\n"}']) {
    assert.throws(() => parsePrivateJson(raw));
  }
  assert.equal(parsePrivateJson('{"a":[1,true,null,"x"]}').a.length, 4);
});
test('default preflight is GET-only, does not create a journal or end a borrowed session', async () => {
  await using({}, async f => {
    const r = await f.invoke(false); assert.equal(r.preflightPassed, true); assert.equal(r.humanAdminSessionVerified, true);
    assert.equal(f.putCount(), 0); assert(f.calls.every(c => c.method === 'GET' && c.redirect === 'manual'));
    assert.equal(existsSync(join(f.state, 'fixture-recovery-email.lock')), false);
    assert.equal(r.borrowedAdminSessionEnded, false); assert.equal(r.deliveryObserved, false); assert.equal(r.passwordRecoveryComplete, false);
    assert.equal(JSON.stringify(r).includes(f.token), false); assert.equal(JSON.stringify(r).includes(f.user.email), false);
  });
});
test('signed lightweight tokens without subject or session never authorize privileged reads or mail', async () => {
  for (const options of [{ omitSubject: true }, { tokenClaims: { sid: undefined } }]) {
    await using(options, async f => {
      const r = await f.invoke(true);
      assert.equal(r.error, 'private_human_session_required'); assert.equal(r.preflightPassed, false);
      assert.equal(f.putCount(), 0); assert.equal(f.calls.length, 1);
      assert.equal(f.calls[0].path, '/realms/master/protocol/openid-connect/certs');
    });
  }
});
test('explicit send makes exactly one native UPDATE_PASSWORD PUT and preserves policy observations', async () => {
  await using({}, async f => {
    const r = await f.invoke(true); assert.equal(r.requestAccepted, true); assert.equal(r.observedPolicyFieldsUnchanged, true);
    assert.equal(f.putCount(), 1); const puts = f.calls.filter(c => c.method === 'PUT');
    assert.equal(puts[0].path.endsWith('/users/' + f.user.id + '/execute-actions-email'), true); assert.equal(puts[0].body, '["UPDATE_PASSWORD"]');
    assert(f.calls.every(c => ['GET', 'PUT'].includes(c.method)));
    assert.equal(r.deliveryObserved, false); assert.equal(r.smtpConnectionTested, false); assert.equal(r.passwordRecoveryComplete, false);
    assert.equal(r.contactBindingAtomic, false); assert.equal(r.borrowedAdminSessionEnded, false);
    assert.equal(existsSync(join(f.state, 'fixture-recovery-email.lock')), false);
    assert.equal(readProtectedJson(join(f.state, 'recovery-' + f.config.operationId + '.json')).status, 'native_request_accepted_metadata_rechecked');
    const again = await f.invoke(true); assert.equal(again.error, 'recovery_operation_already_recorded'); assert.equal(f.putCount(), 1);
  });
});
test('ambiguous native request is journalled and cannot be blindly resent', async () => {
  await using({ sendBehavior() { throw new Error('private body must never escape'); } }, async f => {
    const r = await f.invoke(true); assert.equal(r.requestAttempted, true); assert.equal(r.requestMayHaveCommitted, true); assert.equal(r.requestAccepted, false);
    assert.equal(r.error, 'iam_request_unavailable'); assert.equal(f.putCount(), 1);
    assert.equal(readProtectedJson(join(f.state, 'recovery-' + f.config.operationId + '.json')).status, 'request_outcome_unknown');
    const again = await f.invoke(true); assert.equal(again.error, 'recovery_operation_already_recorded'); assert.equal(f.putCount(), 1);
    assert.equal(JSON.stringify(r).includes('private body'), false);
  });
});
test('metadata read failure after204 remains accepted-but-unconfirmed, not recovery or safe retry', async () => {
  await using({ postRead() { throw new Error('private post-read body'); } }, async f => {
    const r = await f.invoke(true); assert.equal(r.requestAccepted, true); assert.equal(r.error, 'iam_request_unavailable');
    assert.equal(r.observedPolicyFieldsUnchanged, false); assert.equal(r.passwordRecoveryComplete, false);
    assert.equal(readProtectedJson(join(f.state, 'recovery-' + f.config.operationId + '.json')).status, 'accepted_metadata_uncertain');
    await f.invoke(true); assert.equal(f.putCount(), 1);
  });
});
test('post-request contact drift is reported without rollback, contact writes or retry', async () => {
  await using({ postRead({ user }) { return { ...user, email: 'different@example.invalid' }; } }, async f => {
    const r = await f.invoke(true); assert.equal(r.requestAccepted, true); assert.equal(r.error, 'fixture_contact_mismatch');
    assert.equal(f.putCount(), 1); assert.equal(r.observedPolicyFieldsUnchanged, false); assert.equal(r.policyOrCredentialWritesPerformed, false);
  });
});
for (const [name, changes] of [['disabled', { enabled: false }], ['globally default', { defaultAction: true }]]) {
  test('password action becoming ' + name + ' after preflight refuses before mail', async () => using({
    preRequestRead({ action }) { Object.assign(action, changes); },
  }, async f => {
    const r = await f.invoke(true);
    assert.equal(r.preflightPassed, true); assert.equal(f.putCount(), 0);
    assert.equal(r.error, 'password_action_mismatch'); assert.equal(r.requestAttempted, false);
    assert.equal(existsSync(join(f.state, 'recovery-' + f.config.operationId + '.json')), false);
    assert.equal(existsSync(join(f.state, 'fixture-recovery-email.lock')), false);
    assert.equal(r.borrowedAdminSessionEnded, false);
  }));
  test('password action becoming ' + name + ' after accepted mail remains unconfirmed', async () => {
    let changedAction;
    await using({ postRead({ user, action }) {
      if (!changedAction) { Object.assign(action, changes); changedAction = action; }
      return user;
    } }, async f => {
      const r = await f.invoke(true);
      assert.equal(r.requestAccepted, true); assert.equal(r.observedPolicyFieldsUnchanged, false);
      assert.equal(r.error, 'password_action_mismatch'); assert.equal(r.passwordRecoveryComplete, false);
      assert.equal(f.putCount(), 1); assert.equal(r.policyOrCredentialWritesPerformed, false);
      assert.equal(readProtectedJson(join(f.state, 'recovery-' + f.config.operationId + '.json')).status, 'accepted_metadata_uncertain');
      Object.assign(changedAction, { enabled: true, defaultAction: false });
      const again = await f.invoke(true);
      assert.equal(again.error, 'recovery_operation_already_recorded'); assert.equal(f.putCount(), 1);
    });
  });
}

for (const [name, options, error] of [
  ['wrong user', { userChanges: { username: 'different-fixture' } }, 'fixture_identity_mismatch'],
  ['wrong subject', { userChanges: { id: '00000000-0000-0000-0000-000000000001' } }, 'fixture_identity_mismatch'],
  ['wrong contact', { userChanges: { email: 'unapproved@example.invalid' } }, 'fixture_contact_mismatch'],
  ['unverified target', { userChanges: { emailVerified: false } }, 'fixture_not_enabled_and_verified'],
  ['disabled target', { userChanges: { enabled: false } }, 'fixture_not_enabled_and_verified'],
  ['incomplete profile', { userChanges: { firstName: '' } }, 'fixture_profile_incomplete'],
  ['pending required action', { userChanges: { requiredActions: ['VERIFY_EMAIL'] } }, 'fixture_required_actions_present'],
  ['wrong engine', { serverVersion: '26.9.0' }, 'native_engine_mismatch'],
  ['global reset drift', { realmChanges: { resetPasswordAllowed: true } }, 'realm_policy_mismatch'],
  ['global verification drift', { realmChanges: { verifyEmail: true } }, 'realm_policy_mismatch'],
  ['token lifetime drift', { realmChanges: { accessTokenLifespan: 600 } }, 'realm_policy_mismatch'],
  ['unreconciled 300-second realm', { realmChanges: { accessTokenLifespan: 300 } }, 'realm_policy_mismatch'],
  ['one-hour token lifetime', { realmChanges: { accessTokenLifespan: 3600 } }, 'realm_policy_mismatch'],
  ['string token lifetime', { realmChanges: { accessTokenLifespan: '900' } }, 'realm_policy_mismatch'],
  ['absent token lifetime', { realmChanges: { accessTokenLifespan: undefined } }, 'realm_policy_mismatch'],
  ['disabled password action', { actionChanges: { enabled: false } }, 'password_action_mismatch'],
  ['global default password action', { actionChanges: { defaultAction: true } }, 'password_action_mismatch'],
  ['service-capable admin client', { clientChanges: { serviceAccountsEnabled: true } }, 'private_human_client_required'],
]) test(name + ' refuses before mail', async () => using(options, async f => {
  const r = await f.invoke(true); assert.equal(r.error, error); assert.equal(f.putCount(), 0); assert.equal(r.requestAttempted, false);
}));

test('the reconciled 15-minute realm is the default expectation and is reported', async () => {
  assert.equal(DEFAULT_ACCESS_TOKEN_LIFESPAN, 900); assert.equal(expectedAccessTokenLifespan({}), 900);
  assert.equal(expectedAccessTokenLifespan({ IAM_ACCESS_TOKEN_LIFESPAN: '' }), 900);
  await using({}, async f => {
    const r = await f.invoke(false); assert.equal(r.preflightPassed, true);
    assert.equal(r.metadataFacts.expectedTokenLifetimeSeconds, 900); assert.equal(r.metadataFacts.tokenLifetimeMatchesExpected, true);
  });
});
test('an operator override of the realm lifespan is matched exactly and still refuses drift', async () => {
  await withLifespan('300', async () => {
    await using({ realmChanges: { accessTokenLifespan: 300 } }, async f => {
      const r = await f.invoke(false); assert.equal(r.preflightPassed, true); assert.equal(r.metadataFacts.expectedTokenLifetimeSeconds, 300);
    });
    await using({}, async f => {
      const r = await f.invoke(true); assert.equal(r.error, 'realm_policy_mismatch'); assert.equal(f.putCount(), 0);
      assert.equal(r.metadataFacts.tokenLifetimeMatchesExpected, false);
    });
  });
});
test('an invalid lifespan override refuses before any network request', async () => {
  for (const value of ['59', '3601', '0', '-900', '0900', '900s', '9e2', ' 900', '900 ', '15m', '1.5', 'NaN']) {
    assert.throws(() => expectedAccessTokenLifespan({ IAM_ACCESS_TOKEN_LIFESPAN: value }), /invalid_expected_token_lifespan/);
    await withLifespan(value, () => using({}, async f => {
      const r = await f.invoke(true); assert.equal(r.error, 'invalid_expected_token_lifespan'); assert.equal(f.calls.length, 0);
    }));
  }
  for (const value of ['60', '900', '3600']) assert.equal(expectedAccessTokenLifespan({ IAM_ACCESS_TOKEN_LIFESPAN: value }), Number(value));
});
test('genuine signed peer bearer cannot substitute for the master human session', async () => using({ tokenIssuer: issuer, tokenClaims: { azp: 'ordinary-peer' } }, async f => {
  const r = await f.invoke(true); assert.equal(r.error, 'private_human_session_required'); assert.equal(f.putCount(), 0);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].path, '/realms/master/protocol/openid-connect/certs');
}));
test('signed service token and signature substitution fail native human verification', async () => {
  await using({ tokenClaims: { azp: 'service-client', sid: undefined } }, async f => {
    assert.equal((await f.invoke(true)).error, 'private_human_session_required'); assert.equal(f.putCount(), 0);
  });
  const other = await generateKeyPair('RS256');
  await using({ tokenKey: other.privateKey }, async f => {
    assert.equal((await f.invoke(true)).error, 'private_human_session_required'); assert.equal(f.putCount(), 0);
  });
});
test('expired, future-issued and overlong native session claims refuse before privileged reads', async () => {
  for (const options of [{ expiresAfterSeconds: -1 }, { issuedAtOffset: 30 }, { expiresAfterSeconds: 1200 }]) {
    await using(options, async f => {
      const r = await f.invoke(true); assert.equal(r.error, 'private_human_session_required'); assert.equal(f.putCount(), 0); assert.equal(f.calls.length, 1);
    });
  }
});
test('unsafe target/origin and missing quiescence acknowledgement refuse before network', async () => {
  for (const configChanges of [{ base: 'https://external.example.invalid' }, { base: base + '/admin/' },
    { approval: { reference: 'UNIT', quiescentFixture: false } }, { target: { id: randomUUID(), username: 'owner', email: 'owner@example.invalid' } }]) {
    await using({ configChanges }, async f => { assert((await f.invoke(true)).error); assert.equal(f.calls.length, 0); });
  }
});
test('mode, hardlink, leaf symlink and writable-parent violations refuse before network', async () => {
  await using({}, async f => { chmodSync(f.sessionFile, 0o644); assert.equal((await f.invoke(true)).error, 'private_regular_file_required'); assert.equal(f.calls.length, 0); });
  await using({}, async f => { linkSync(f.sessionFile, join(f.root, 'hardlink')); assert.equal((await f.invoke(true)).error, 'private_regular_file_required'); assert.equal(f.calls.length, 0); });
  await using({}, async f => { const original = readFileSync(f.sessionFile); unlinkSync(f.sessionFile); writeFileSync(join(f.root, 'real'), original, { mode: 0o600 }); symlinkSync(join(f.root, 'real'), f.sessionFile); assert.equal((await f.invoke(true)).error, 'private_regular_file_required'); assert.equal(f.calls.length, 0); });
  await using({}, async f => { chmodSync(f.root, 0o777); assert.equal((await f.invoke(true)).error, 'unsafe_private_parent'); assert.equal(f.calls.length, 0); });
});
test('duplicate config key and unsafe private session shape do not leak or send', async () => {
  await using({}, async f => { writeFileSync(f.configFile, '{"contract":"one","contract":"two"}', { mode: 0o600 }); assert.equal((await f.invoke(true)).error, 'duplicate_private_json_key'); assert.equal(f.calls.length, 0); });
  await using({ sessionChanges: { contract: 'unsupported-private-format' } }, async f => { assert.equal((await f.invoke(true)).error, 'private_human_session_required'); assert.equal(f.calls.length, 0); });
});
test('a preexisting local lock is never removed or used to send', async () => using({}, async f => {
  const path = join(f.state, 'fixture-recovery-email.lock'); writeFileSync(path, 'unowned-lock', { mode: 0o600 });
  const r = await f.invoke(true); assert.equal(r.error, 'recovery_request_lock_unavailable'); assert.equal(f.putCount(), 0);
  assert.equal(readFileSync(path, 'utf8'), 'unowned-lock');
}));
test('changed lock after accepted mail remains a cleanup failure and is not removed', async () => using({
  postRead({ state, user }) {
    const path = join(state, 'fixture-recovery-email.lock');
    writeFileSync(path, '{"purpose":"foreign-owner","nonce":"foreign"}');
    return user;
  },
}, async f => {
  const r = await f.invoke(true); assert.equal(r.requestAccepted, true); assert.equal(r.error, 'recovery_lock_cleanup_failed');
  assert.equal(r.lockCleanupFailed, true); assert.equal(existsSync(join(f.state, 'fixture-recovery-email.lock')), true);
  assert.equal(f.putCount(), 1); assert.equal(r.passwordRecoveryComplete, false);
}));
test('cleanup refusal cannot overwrite the original post-send failure', async () => using({
  postRead({ state }) {
    writeFileSync(join(state, 'fixture-recovery-email.lock'), '{"purpose":"foreign-owner","nonce":"foreign"}');
    throw new Error('untrusted post-read details');
  },
}, async f => {
  const r = await f.invoke(true); assert.equal(r.requestAccepted, true); assert.equal(r.error, 'iam_request_unavailable');
  assert.equal(r.cleanupError, 'recovery_lock_cleanup_failed'); assert.equal(r.lockCleanupFailed, true);
  assert.equal(f.putCount(), 1); assert.equal(JSON.stringify(r).includes('untrusted post-read details'), false);
}));
test('native redirects and unexpected errors never export response bodies or private values', async () => using({}, async f => {
  const r = await requestFixtureRecoveryEmail({ configFile: f.configFile, send: true, apiPackageRoot: apiRoot },
    { fetcher: async () => new Response('private rejected body', { status: 302, headers: { location: 'https://unapproved.example.invalid/' } }) });
  assert.equal(r.error, 'iam_redirect_refused'); assert.equal(JSON.stringify(r).includes('private rejected body'), false);
  assert.equal(r.requestAttempted, false);
}));
test('CLI rejects credential arguments and help contains no private data', async () => {
  const output = []; assert.equal(await main(['--token', 'not-accepted'], v => output.push(v)), 2);
  assert.equal(output[0].error, 'invalid_options'); assert.equal(JSON.stringify(output).includes('not-accepted'), false);
  assert.equal(await main(['--help'], () => {}), 0);
});
