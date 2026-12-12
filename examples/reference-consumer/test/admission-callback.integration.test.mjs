import assert from 'node:assert/strict';
import test from 'node:test';
import { notesFixture } from './notes-fixture.mjs';

const get = (f, path, cookie) => fetch(`${f.origin}${path}`, {
  redirect: 'manual', headers: cookie ? { cookie } : {},
});
const noAccountChoiceOrSession = async (f, response) => {
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(response.headers.get('location'), null);
  assert.equal((await get(f, '/account-choice')).status, 401);
  assert.equal((await get(f, '/private')).status, 401);
};

test('signed-in people without current app entry get access-needed refusal before receipt or account setup', async t => {
  for (const state of ['ungranted', 'revoked', 'expired']) {
    await t.test(state, async () => {
      const f = await notesFixture({ notesEnabled: false, receiptVariant: 'valid', enforceReceiptAdmission: true });
      try {
        f.setEntry(state);
        const denied = await f.callback('alice');
        assert.equal(denied.status, 403);
        const body = await denied.text();
        assert.match(body, /You don&#39;t have access to this app yet/);
        assert.match(body, /Your access to this app has not been granted or has ended/);
        assert.match(body, /Ask the app owner/);
        assert.doesNotMatch(body, /sign-in service is temporarily unavailable/);
        await noAccountChoiceOrSession(f, denied);
        assert.equal(f.entryChecks, 1);
        assert.equal(f.identityRequests, 0);
        assert.equal(f.negotiations, 0);
        f.setEntry('allowed');
        const fresh = await f.callback('alice');
        assert.equal(fresh.status, 303);
        assert.equal(fresh.headers.get('location'), '/account-choice', 'Denied entry must not create a local account');
        assert.equal(f.negotiations, 1);
        assert.equal(f.receiptlessRequests, 0);
        f.assertPrivate(body, await fresh.text());
      } finally { await f.close(); }
    });
  }
});

test('admitted receipt-backed login creates/reuses its local account while local resource permission stays independent', async () => {
  const f = await notesFixture({ notesEnabled: false, receiptVariant: 'valid', enforceReceiptAdmission: true });
  try {
    const first = await f.login('alice');
    const denied = await get(f, '/private', first);
    assert.equal(denied.status, 403);
    const body = await denied.text();
    assert.match(body, /This app has not given you access/);
    const repeated = await f.callback('alice');
    assert.equal(repeated.status, 303);
    assert.equal(repeated.headers.get('location'), '/', 'Repeat login must reuse the existing local account');
    assert.ok(repeated.headers.getSetCookie().some(value => value.startsWith('ref-session=')));
    assert.equal(f.negotiations, 2);
    assert.equal(f.receiptlessRequests, 0);
    f.assertPrivate(body, first, await repeated.text());
  } finally { await f.close(); }
});

test('unavailable admission does not become permission denial or fall through to receipt/account creation', async () => {
  const f = await notesFixture({ notesEnabled: false, receiptVariant: 'valid', enforceReceiptAdmission: true });
  try {
    f.setEntry('unavailable');
    const response = await f.callback('alice');
    assert.equal(response.status, 503);
    const body = await response.text();
    assert.match(body, /App entry check unavailable/);
    assert.doesNotMatch(body, /has not been granted/);
    await noAccountChoiceOrSession(f, response);
    assert.equal(f.identityRequests, 0);
    f.assertPrivate(body);
  } finally { await f.close(); }
});

test('receipt refusal after an allowed entry check never retries identity without its receipt or creates local auth', async t => {
  for (const race of [false, true]) {
    await t.test(race ? 'entry revoked before receipt issuance' : 'receipt refused for another unconfirmed reason', async () => {
      const f = await notesFixture({ notesEnabled: false, receiptVariant: race ? 'valid' : 'refused', enforceReceiptAdmission: true });
      try {
        if (race) f.setEntryAfterCheck('revoked');
        const response = await f.callback('alice');
        assert.equal(response.status, 403, 'A refused receipt is an access refusal, not an outage');
        const body = await response.text();
        assert.match(body, /You don&#39;t have access to this app yet/);
        assert.doesNotMatch(body, /temporarily unavailable/);
        const [record] = await f.waitForFailureRecords(1);
        assert.equal(record.outcome, 'access_denied');
        // The diagnostic entry read names a revoked grant; an allowed entry keeps the receipt reason.
        assert.equal(record.reason, race ? 'application_entry_denied' : 'receipt_refused');
        await noAccountChoiceOrSession(f, response);
        assert.equal(f.identityRequests, 1);
        assert.equal(f.negotiations, 1);
        assert.equal(f.receiptlessRequests, 0);
        f.setEntry('allowed'); f.setReceiptVariant('valid');
        const fresh = await f.callback('alice');
        assert.equal(fresh.status, 303);
        assert.equal(fresh.headers.get('location'), '/account-choice');
        f.assertPrivate(body, await fresh.text());
      } finally { await f.close(); }
    });
  }
});

test('entry revoked during receipt negotiation is checked again before account choice', async () => {
  const f = await notesFixture({ notesEnabled: false, receiptVariant: 'valid', enforceReceiptAdmission: true });
  try {
    f.setEntryAfterReceipt('revoked');
    const response = await f.callback('alice');
    assert.equal(response.status, 403);
    const body = await response.text();
    assert.match(body, /Your access to this app has not been granted or has ended/);
    await noAccountChoiceOrSession(f, response);
    assert.equal(f.entryChecks, 2);
    assert.equal(f.identityRequests, 1);
    assert.equal(f.negotiations, 1);
    assert.equal(f.receiptlessRequests, 0);
    f.setEntry('allowed');
    const fresh = await f.callback('alice');
    assert.equal(fresh.headers.get('location'), '/account-choice');
    f.assertPrivate(body, await fresh.text());
  } finally { await f.close(); }
});

test('access-token binding rejection reaches neither admission nor identity', async () => {
  const f = await notesFixture({ notesEnabled: false, receiptVariant: 'valid', accessSid: 'different', enforceReceiptAdmission: true });
  try {
    const response = await f.callback('alice');
    assert.equal(response.status, 400, 'A locally rejected token is not an outage');
    assert.match(await response.clone().text(), /We could not complete sign-in/);
    await noAccountChoiceOrSession(f, response);
    assert.equal(f.entryChecks, 0);
    assert.equal(f.identityRequests, 0);
    f.assertPrivate(await response.text());
  } finally { await f.close(); }
});
