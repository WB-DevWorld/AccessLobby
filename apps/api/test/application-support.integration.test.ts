import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationSupportStore, applicationSupportUrl } from '../src/application-support.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { openIsolatedDatabase } from './isolated-database.js';

const fails = (status: number, code: string) => (error: unknown) => error instanceof ApplicationError && error.status === status && error.code === code;

test('a support contact is an email address or a page on the app\'s own site', () => {
  const callback = 'https://app.shop.com/callback';
  for (const good of ['mailto:help@anywhere.com', 'https://app.shop.com/help', 'https://shop.com/help']) assert.equal(applicationSupportUrl(good, callback), good);
  for (const bad of [null, '', 'help@shop.com', 'https://other.com/', 'https://notshop.com/', 'https://help.app.shop.com/', 'http://shop.com/', 'https://com/',
    'mailto:help@shop.com?subject=x', 'javascript:alert(1)']) assert.equal(applicationSupportUrl(bad, callback), null, String(bad));
});

test('managers set the contact, and only an active app shows it to the public', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const now = Math.floor(Date.now() / 1000);
    const signIn = async () => {
      const actor = { issuer: 'https://support.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now, expiresAt: now + 300 };
      return { actor, id: (await new PostgresIdentityStore(pool).resolve(actor)).id };
    };
    const [owner, stranger] = [await signIn(), await signIn()];
    const { id } = await new ApplicationStore(pool, ['accesslobby-web']).request(owner.id, { clientId: 'support-app', name: 'Support app',
      redirectUri: 'https://app.shop.com/callback', logoutUri: 'https://app.shop.com/', visibility: 'hidden', admission: 'authenticated_open' });
    const store = new ApplicationSupportStore(pool);
    const set = (contact: string | null, expectedVersion: number, by = owner) => store.set(by.id, id, by.actor, { contact, expectedVersion });
    let view = await store.detail(owner.id, id, owner.actor);
    assert.deepEqual([view.contact, view.version, view.siteHost], [null, 0, 'app.shop.com']);
    view = await set('mailto:help@shop.com', 0);
    assert.equal(await store.published('support-app'), null, 'a requested app is not public');
    await pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now(),origin_verified_host='_accesslobby-verify.app.shop.com',review_reference='test:support' WHERE id=$1", [id]);
    assert.deepEqual(await store.published('support-app'), { contract: 'accesslobby.public-application-support.v0.1', clientId: 'support-app', name: 'Support app', contact: 'mailto:help@shop.com' });
    await assert.rejects(set('https://other.com/', view.version), fails(400, 'invalid_application_support'));
    await assert.rejects(set(null, 0), fails(409, 'application_support_changed'));
    await assert.rejects(set(null, view.version, stranger), fails(404, 'application_not_found'));
    assert.equal((await set('mailto:help@shop.com', view.version)).version, view.version);
    view = await set('https://shop.com/help', view.version);
    await pool.query("UPDATE applications SET redirect_uri='https://moved.org/callback' WHERE id=$1", [id]);
    assert.equal((await store.published('support-app'))?.contact, null, 'a page on a former site is not shown');
    assert.equal((await store.detail(owner.id, id, owner.actor)).hidden, true);
    view = await set(null, view.version);
    assert.deepEqual([view.contact, view.hidden], [null, false]);
    for (const client of ['accesslobby-web', 'nobody', '../x']) assert.equal(await store.published(client), null);
  } finally { await close(); }
});
