import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Pool } from 'pg';
import { ApplicationDirectoryStore, listingBlock, parseDirectoryQuery } from '../src/application-directory.js';
import { ApplicationError, ApplicationStore, applicationDescription } from '../src/applications.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { OrganizationStore } from '../src/organizations.js';
import { PlatformDirectoryStore } from '../src/platform-directory.js';
import { openIsolatedDatabase } from './isolated-database.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;
const description = 'Order lunch from places near you.';

async function person(pool: Pool): Promise<{ id: string; actor: AuthenticatedSubject }> {
  const id = randomUUID(), subject = `directory-${id}`, now = Math.floor(Date.now() / 1000);
  await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
  await pool.query("INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES('https://directory.invalid',$2,$1)", [id, subject]);
  return { id, actor: { issuer: 'https://directory.invalid', subject, client: 'accesslobby-web', sid: `sid-${id}`, issuedAt: now - 1, expiresAt: now + 600 } };
}
async function app(pool: Pool, owner: string, name: string, change: Partial<{ visibility: string; admission: string; status: string; organization: string }> = {}) {
  const id = randomUUID(), clientId = `dir-${id.slice(0, 8)}`, status = change.status ?? 'active';
  await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,owner_organization_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status,trust_class,
      activated_at,origin_verified_at,origin_verified_host)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'private-challenge',$10,CASE WHEN $10 IN ('active','suspended') THEN 'first_party' ELSE 'unreviewed' END,now(),now(),'_accesslobby-verify.x')`,
  [id, clientId, name, owner, change.organization ?? null, `https://${clientId}.example.org/callback`, `https://${clientId}.example.org/`,
    change.visibility ?? 'discoverable', change.admission ?? 'authenticated_open', status]);
  return { id, clientId };
}

test('directory input: descriptions, queries and cursors are bounded plain text', () => {
  assert.equal(applicationDescription('  Order  lunch\nnear you.  '), 'Order lunch near you.');
  assert.equal(applicationDescription(''), null);
  assert.equal(applicationDescription('   '), null);
  assert.equal([...applicationDescription('🍲'.repeat(280))!].length, 280);
  for (const bad of ['too short', 'x'.repeat(281), 'Reversed \u202etext here', 'Null \0 character here', 'Broken \ud800 surrogate', 12, {}]) {
    assert.throws(() => applicationDescription(bad), refused(400, 'invalid_application_description'), String(bad));
  }
  assert.deepEqual(parseDirectoryQuery({ q: ' lunch ' }), { q: 'lunch', after: null });
  const cursor = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  assert.deepEqual(parseDirectoryQuery({ after: cursor(['a', '11111111-1111-4111-8111-111111111111']) }).after, { key: 'a', id: '11111111-1111-4111-8111-111111111111' });
  for (const bad of [null, [], { q: ['a'] }, { q: 'x'.repeat(81) }, { q: 'a\nb' }, { q: '\ud800' }, { after: 'bad' }, { after: cursor(['a']) }, { after: cursor(['a\0', randomUUID()]) },
    { after: cursor(['a', 'b']) }, { after: cursor({}) }, { status: 'hidden' }]) assert.throws(() => parseDirectoryQuery(bad), refused(400, 'invalid_directory_query'));
  const open = { client_id: 'x', status: 'active', trust_class: 'first_party', visibility: 'discoverable', admission: 'authenticated_open' } as const;
  assert.equal(listingBlock(open), null);
  assert.equal(listingBlock({ ...open, visibility: 'hidden' }), 'hidden');
  assert.equal(listingBlock({ ...open, admission: 'grant_required' }), 'restricted');
  assert.equal(listingBlock({ ...open, status: 'suspended' }), 'inactive');
  assert.equal(listingBlock({ ...open, trust_class: 'unreviewed' }), 'inactive');
  assert.equal(listingBlock({ ...open, client_id: 'accesslobby-web' }), 'protected');
});

test('an app is public only while its owner chooses it and it is open to everyone', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), directory = new ApplicationDirectoryStore(pool);
  const names = async (query = {}) => (await directory.published(query)).applications.map(row => row.name);
  try {
    const owner = await person(pool), stranger = await person(pool);
    const lunch = await app(pool, owner.id, 'Lunch 100%');
    const change = (id: string, body: object, who = owner) => directory.change(who.id, id, body, who.actor);

    // Discoverable to signed-in people is not a choice to be public.
    assert.deepEqual(await names(), []);
    const before = await directory.detail(owner.id, lunch.id, owner.actor);
    assert.deepEqual([before.listing.listed, before.listing.shown, before.listing.block, before.listing.version], [false, false, null, '0']);

    // Only the owner, from the AccessLobby website, with a description.
    await assert.rejects(change(lunch.id, { description, listed: true, expectedVersion: '0' }, stranger), refused(404, 'application_not_found'));
    await assert.rejects(directory.detail(stranger.id, lunch.id, stranger.actor), refused(404, 'application_not_found'));
    await assert.rejects(directory.change(owner.id, lunch.id, { description, listed: true, expectedVersion: '0' }, { ...owner.actor, client: 'other-app' }), refused(403, 'first_party_only'));
    await assert.rejects(change(lunch.id, { description: '', listed: true, expectedVersion: '0' }), refused(400, 'application_description_required'));
    for (const body of [{ description, listed: true }, { description, listed: 'true', expectedVersion: '0' }, { description, listed: true, expectedVersion: '0', extra: 1 }]) {
      await assert.rejects(change(lunch.id, body), refused(400, 'invalid_application_listing'));
    }

    // A description alone stays inside AccessLobby.
    assert.equal((await change(lunch.id, { description, listed: false, expectedVersion: '0' })).changed, true);
    assert.deepEqual(await names(), []);
    const signedIn = (await new ApplicationStore(pool, []).visible(stranger.id)).find(row => row.id === lunch.id);
    assert.equal(signedIn && 'description' in signedIn && signedIn.description, description);

    const listed = await change(lunch.id, { description, listed: true, expectedVersion: '1' });
    assert.deepEqual([listed.changed, listed.listing.shown, listed.listing.version], [true, true, '2']);
    assert.equal((await change(lunch.id, { description, listed: true, expectedVersion: '1' })).changed, false, 'same request sent twice');
    await assert.rejects(change(lunch.id, { description, listed: false, expectedVersion: '1' }), refused(409, 'stale_application_listing'));
    assert.deepEqual((await pool.query('SELECT action FROM application_events WHERE application_id=$1 ORDER BY id', [lunch.id])).rows.map(row => row.action),
      ['application.description_changed', 'application.listed_publicly']);

    // Exactly these fields are public: no IDs of people, callbacks or challenges.
    await pool.query(`INSERT INTO application_launches(application_id,launch_url,revision,updated_by,reference) VALUES($1,$2,1,$3,'launch-ref')`,
      [lunch.id, `https://${lunch.clientId}.example.org/start`, owner.id]);
    const page = await directory.published({});
    assert.deepEqual(page.applications, [{ clientId: lunch.clientId, name: 'Lunch 100%', description, category: null, signupOpen: true, logo: false,
      launchUrl: `https://${lunch.clientId}.example.org/start` }]);

    // Search is by name and literal.
    assert.deepEqual(await names({ q: 'LUNCH' }), ['Lunch 100%']);
    assert.deepEqual(await names({ q: '0%' }), ['Lunch 100%']);
    assert.deepEqual(await names({ q: '_' }), []);
    assert.deepEqual(await names({ q: 'near you' }), []);
    assert.deepEqual(await names({ q: lunch.clientId }), []);

    // Suspension, a suspended owner or the app owner's own change takes it down.
    await pool.query("UPDATE applications SET status='suspended' WHERE id=$1", [lunch.id]);
    assert.deepEqual(await names(), []);
    await pool.query("UPDATE applications SET status='active' WHERE id=$1", [lunch.id]);
    assert.deepEqual(await names(), ['Lunch 100%'], 'the choice survives a suspension that is lifted');
    await pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [owner.id]);
    assert.deepEqual(await names(), []);
    await pool.query("UPDATE persons SET status='active' WHERE id=$1", [owner.id]);
    await change(lunch.id, { description, listed: false, expectedVersion: '2' });
    assert.deepEqual(await names(), []);
  } finally { await close(); }
});

test('hidden, restricted and inactive apps cannot be listed, shown or guessed', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), directory = new ApplicationDirectoryStore(pool);
  try {
    const owner = await person(pool);
    const cases = [
      ['hidden', { visibility: 'hidden' }], ['restricted', { admission: 'grant_required' }],
      ['hidden', { visibility: 'hidden', admission: 'grant_required' }], ['inactive', { status: 'requested' }], ['inactive', { status: 'suspended' }],
    ] as const;
    const missing = await directory.published({ q: 'Secret pilot' });
    assert.deepEqual(missing.applications, []);
    for (const [block, change] of cases) {
      const secret = await app(pool, owner.id, 'Secret pilot', change);
      await assert.rejects(directory.change(owner.id, secret.id, { description, listed: true, expectedVersion: '0' }, owner.actor),
        refused(409, `application_listing_${block}`));
      // Even a stored choice, however it got there, publishes nothing.
      await pool.query('INSERT INTO application_directory_entries(application_id,description,listed,changed_by) VALUES($1,$2,true,$3)', [secret.id, description, owner.id]);
      const detail = await directory.detail(owner.id, secret.id, owner.actor);
      assert.deepEqual([detail.listing.listed, detail.listing.shown, detail.listing.block], [true, false, block]);
      // The answer to a search for its exact name, client ID or position equals the answer for an app that never existed.
      assert.deepEqual(await directory.published({ q: 'Secret pilot' }), missing);
      assert.deepEqual((await directory.published({ q: secret.clientId })).applications, []);
      const cursor = (id: string) => Buffer.from(JSON.stringify(['secret pilot', id])).toString('base64url');
      assert.deepEqual(await directory.published({ after: cursor(secret.id) }), await directory.published({ after: cursor(randomUUID()) }));
      // The owner can still turn it off.
      assert.equal((await directory.change(owner.id, secret.id, { description, listed: false, expectedVersion: '1' }, owner.actor)).listing.listed, false);
    }
    const cancelled = await app(pool, owner.id, 'Cancelled pilot', { status: 'cancelled' });
    await assert.rejects(directory.change(owner.id, cancelled.id, { description, listed: false, expectedVersion: '0' }, owner.actor), refused(409, 'application_listing_unavailable'));
  } finally { await close(); }
});

test('a new owner or a stricter policy turns the listing off until it is chosen again', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), directory = new ApplicationDirectoryStore(pool);
  const names = async () => (await directory.published({})).applications.map(row => row.name);
  try {
    const founder = await person(pool), admin = await person(pool), member = await person(pool);
    const org = await new OrganizationStore(pool).create(founder.id, 'Directory company');
    await pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status)
      VALUES($1,$2,'administrator','active'),($1,$3,'member','active')`, [org.id, admin.id, member.id]);
    const moved = await app(pool, founder.id, 'Moved app');
    await directory.change(founder.id, moved.id, { description, listed: true, expectedVersion: '0' }, founder.actor);
    assert.deepEqual(await names(), ['Moved app']);

    await pool.query('UPDATE applications SET owner_organization_id=$2 WHERE id=$1', [moved.id, org.id]);
    assert.deepEqual(await names(), []);
    const after = (await directory.detail(admin.id, moved.id, admin.actor)).listing;
    assert.deepEqual([after.listed, after.description, after.changedAutomatically, after.version], [false, description, true, '2']);
    await assert.rejects(directory.change(member.id, moved.id, { description, listed: true, expectedVersion: '2' }, member.actor), refused(404, 'application_not_found'));
    await directory.change(admin.id, moved.id, { description, listed: true, expectedVersion: '2' }, admin.actor);
    assert.deepEqual(await names(), ['Moved app']);

    // Unrelated updates leave the choice alone; an organization that is not active cannot keep a listing up.
    await pool.query('UPDATE applications SET signup_open=false WHERE id=$1', [moved.id]);
    assert.equal((await directory.published({})).applications[0]!.signupOpen, false);
    await pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [org.id]);
    assert.deepEqual(await names(), []);
    await pool.query("UPDATE organizations SET status='active' WHERE id=$1", [org.id]);

    // Restricted and then opened again: still off.
    await pool.query("UPDATE applications SET admission='grant_required' WHERE id=$1", [moved.id]);
    await pool.query("UPDATE applications SET admission='authenticated_open' WHERE id=$1", [moved.id]);
    assert.deepEqual(await names(), []);
  } finally { await close(); }
});

test('the directory pages by name without repeating or skipping an app', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), directory = new ApplicationDirectoryStore(pool);
  try {
    const owner = await person(pool);
    for (let i = 0; i < 30; i++) {
      const { id } = await app(pool, owner.id, i % 3 ? `app ${i % 7}` : `App ${i % 7}`);
      await pool.query('INSERT INTO application_directory_entries(application_id,description,listed,changed_by) VALUES($1,$2,true,$3)', [id, description, owner.id]);
    }
    const first = await directory.published({}), second = await directory.published({ after: first.nextCursor! });
    assert.deepEqual([first.applications.length, second.applications.length, second.nextCursor], [25, 5, null]);
    const all = [...first.applications, ...second.applications];
    assert.equal(new Set(all.map(row => row.clientId)).size, 30);
    const keys = all.map(row => row.name.toLowerCase());
    assert.deepEqual(keys, [...keys].sort());
  } finally { await close(); }
});

test('an owner describes an app when adding it, and that alone never lists it', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), directory = new ApplicationDirectoryStore(pool), store = new ApplicationStore(pool, []);
  try {
    const owner = await person(pool);
    const input = (clientId: string) => ({ clientId, name: 'New app', redirectUri: `https://${clientId}.example.org/callback`,
      logoutUri: `https://${clientId}.example.org/`, visibility: 'discoverable', admission: 'authenticated_open' });
    const saved = await store.request(owner.id, { ...input('described-app'), description: '  Order lunch\r\nfrom places near you. ' }, owner.actor);
    assert.equal(saved.description, description);
    const { listing } = await directory.detail(owner.id, saved.id, owner.actor);
    assert.deepEqual([listing.description, listing.listed, listing.shown, listing.version, listing.changedAutomatically], [description, false, false, '1', false]);
    assert.deepEqual((await directory.published({})).applications, []);

    // A refused description saves nothing, so the client ID stays free.
    for (const bad of ['', '   ', null, 'too short', 'x'.repeat(281), 12]) {
      await assert.rejects(store.request(owner.id, { ...input('refused-app'), description: bad }, owner.actor), refused(400, 'invalid_application_description'));
    }
    assert.equal((await pool.query("SELECT 1 FROM applications WHERE client_id='refused-app'")).rowCount, 0);

    // A caller from before descriptions existed still works.
    const older = await store.request(owner.id, input('older-caller'), owner.actor);
    assert.equal('description' in older, false);
    assert.equal((await directory.detail(owner.id, older.id, owner.actor)).listing.version, '0');
  } finally { await close(); }
});

test('operators close the directory to visitors and open it again, without listing anything', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), directory = new ApplicationDirectoryStore(pool);
  const setting = new PlatformDirectoryStore(pool, new OperatorStore(pool));
  const denied = (status: number, code: string) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;
  try {
    const owner = await person(pool), lunch = await app(pool, owner.id, 'Lunch'), hidden = await app(pool, owner.id, 'Secret', { visibility: 'hidden' });
    await directory.change(owner.id, lunch.id, { description, listed: true, expectedVersion: '0' }, owner.actor);
    const roles = ['platform_owner', 'platform_admin', 'application_operator', 'support_reader', 'identity_operator', 'application_reviewer'] as const;
    const staff = new Map<string, string>();
    for (const role of roles) {
      const { id } = await person(pool); staff.set(role, id);
      await manageOperatorRole(pool, id, 'grant', role, 'directory-fixture');
    }
    const closing = { openToEveryone: false, reference: 'close-001', expectedVersion: '0' };

    // The default is open; reading the setting needs an operator role.
    assert.deepEqual((await setting.detail(staff.get('support_reader')!)).directory, { openToEveryone: true, version: '0', reference: null, changedAt: null });
    await assert.rejects(setting.detail(owner.id), denied(403, 'operator_access_denied'));
    for (const id of [owner.id, staff.get('support_reader')!, staff.get('identity_operator')!, staff.get('application_reviewer')!]) {
      await assert.rejects(setting.change(id, closing), denied(403, 'operator_access_denied'));
    }
    await assert.rejects(setting.change(staff.get('platform_owner')!, closing, { client: 'accesslobby-web', acr: '1' } as unknown as AuthenticatedSubject), denied(403, 'operator_step_up_required'));
    for (const body of [null, {}, { ...closing, openToEveryone: 'no' }, { ...closing, reference: 'a b' }, { ...closing, extra: 1 }]) {
      await assert.rejects(setting.change(staff.get('platform_owner')!, body), denied(400, 'invalid_directory_change'));
    }
    assert.equal((await directory.published({})).applications.length, 1, 'a refused change changes nothing');

    // Closed: visitors get one answer whatever they ask, signed-in people see the listed app only.
    const closed = await setting.change(staff.get('application_operator')!, closing);
    assert.deepEqual([closed.changed, closed.directory.openToEveryone, closed.directory.version], [true, false, '1']);
    assert.equal((await setting.change(staff.get('application_operator')!, closing)).changed, false, 'the same change sent twice is confirmed');
    for (const query of [{}, { q: 'Lunch' }, { q: 'Secret' }, { q: 'nothing' }]) {
      await assert.rejects(directory.published(query), refused(403, 'directory_sign_in_required'));
    }
    for (const id of [lunch.clientId, hidden.clientId, 'no-such-app', '../x']) {
      await assert.rejects(directory.publishedApplication(id), refused(403, 'directory_sign_in_required'));
    }
    assert.equal((await directory.publishedApplication(lunch.clientId, true)).application.name, 'Lunch');
    await assert.rejects(directory.publishedApplication(hidden.clientId, true), refused(404, 'application_not_found'));
    assert.deepEqual((await directory.published({}, true)).applications.map(row => row.name), ['Lunch']);
    assert.deepEqual((await directory.published({ q: 'Secret' }, true)).applications, []);
    const seen = (await directory.detail(owner.id, lunch.id, owner.actor)).listing;
    assert.deepEqual([seen.listed, seen.shown, seen.openToEveryone], [true, true, false]);

    // A stale page cannot undo it; another allowed role opens it, and no owner's choice moved.
    await assert.rejects(setting.change(staff.get('platform_admin')!, { openToEveryone: true, reference: 'open-001', expectedVersion: '0' }), denied(409, 'stale_directory_change'));
    assert.equal((await setting.change(staff.get('platform_owner')!, { openToEveryone: true, reference: 'open-001', expectedVersion: '1' })).directory.version, '2');
    assert.deepEqual((await directory.published({})).applications.map(row => row.name), ['Lunch']);
    assert.equal((await directory.detail(owner.id, hidden.id, owner.actor)).listing.listed, false);
    const audit = await pool.query("SELECT actor_person_id,action,target_type,reference FROM operator_audit_events WHERE target_id='app_directory' ORDER BY id");
    assert.deepEqual(audit.rows, [
      { actor_person_id: staff.get('application_operator'), action: 'operator.directory.closed', target_type: 'platform_setting', reference: 'close-001' },
      { actor_person_id: staff.get('platform_owner'), action: 'operator.directory.opened', target_type: 'platform_setting', reference: 'open-001' }]);
  } finally { await close(); }
});
