import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { EmailInvitationStore, emailInvitationLimits } from '../src/email-invitations.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { InvitationLinksStore } from '../src/invitation-links.js';
import { mailTick } from '../src/mail-worker.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { OrganizationWorkspaceStore } from '../src/organization-workspace.js';
import { OrganizationError, OrganizationStore } from '../src/organizations.js';
import { DEFAULT_REQUEST_BUDGET_CONFIG, RequestBudgets } from '../src/request-budget.js';
import { AdminStaffImportStore, StaffImportStore, parseStaffDomains, removeOldStaffRecords, staffImportLimits, staffImportSettings } from '../src/staff-import.js';
import { ScimError, StaffDirectory, parseScimFilter, parseScimPatch, parseScimUser, staffImportHandler } from '../src/staff-import-scim.js';

const settings = { address: 'https://api.example.test/scim/v2' };
const issuer = 'https://iam.staff-import.example.test/realms/private';
const code = (status: number, value: string) => (error: unknown) =>
  (error instanceof OrganizationError || error instanceof OperatorError) && error.status === status && error.code === value;

async function fixture() {
  const db = await openIsolatedDatabase();
  const identities = new PostgresIdentityStore(db.pool), organizations = new OrganizationStore(db.pool), operators = new OperatorStore(db.pool);
  const signIn = async (email: string) => {
    const auth: AuthenticatedSubject = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(),
      issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 300, verifiedEmail: email };
    return { id: (await identities.resolve(auth)).id, auth };
  };
  const operator = await signIn('operator@accesslobby.example.test'), owner = await signIn('owner@company.test');
  await db.pool.query(`INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES($1,'identity_operator','TEST-1')`, [operator.id]);
  const org = await organizations.create(owner.id, 'Company', owner.auth);
  const admin = new AdminStaffImportStore(db.pool, operators, settings), imports = new StaffImportStore(organizations, settings), links = new InvitationLinksStore(db.pool);
  const directory = new StaffDirectory(db.pool, organizations, settings);
  const budgets = new RequestBudgets(DEFAULT_REQUEST_BUDGET_CONFIG);
  const handler = staffImportHandler(directory, settings, budgets);
  /** The HTTP entry point, as a directory would see it. */
  const call = async (key: string | null, method: string, path: string, body?: unknown, using = handler) => {
    const headers: Record<string, string> = {}; let status = 0, payload: any = null;
    const url = new URL(`http://x/scim/v2${path}`);
    const res = { setHeader: (name: string, value: string) => { headers[name] = value; }, status: (value: number) => { status = value; return res; },
      send: (value: string) => { payload = JSON.parse(value); }, end: () => {} };
    await using({ method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, headers: key ? { authorization: `Bearer ${key}` } : {}, socket: { remoteAddress: '192.0.2.9' } }, res);
    return { status, body: payload, headers };
  };
  const turnOn = (domains = ['company.test'], expectedVersion = '0') => admin.change(operator.id, org.id, { status: 'on', domains, expectedVersion, reference: 'TEST-2' }, operator.auth);
  const start = async () => { await turnOn(); return (await imports.createKey(owner.id, org.id, {}, owner.auth)).key; };
  const invitationOf = async (staffId: string) => (await db.pool.query('SELECT invitation_id FROM staff_import_people WHERE id=$1', [staffId])).rows[0].invitation_id as string;
  const accept = async (who: { id: string; auth: AuthenticatedSubject }, staffId: string) => links.respond(who.id, who.auth, await invitationOf(staffId), { decision: 'accept' });
  const role = async (person: string) => (await organizations.activeMemberships(person))[0]?.role ?? null;
  const states = async () => Object.fromEntries((await imports.overview(owner.id, org.id, {}, owner.auth)).people.map(row => [row.email, row.state]));
  return { ...db, signIn, organizations, operator, owner, org, admin, imports, links, directory, call, turnOn, start, accept, invitationOf, role, states,
    invitations: new EmailInvitationStore(organizations) };
}
const user = (name: string, extra: object = {}) => ({ schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: `${name}@company.test`, active: true, ...extra });
const op = (...Operations: object[]) => ({ schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations });

test('the deployment switch needs both values and is off otherwise', () => {
  assert.equal(staffImportSettings({}), null);
  assert.equal(staffImportSettings({ STAFF_IMPORT_ENABLED: 'true' }), null);
  assert.equal(staffImportSettings({ STAFF_IMPORT_ENABLED: 'TRUE', API_PUBLIC_ORIGIN: 'https://api.example.test' }), null);
  for (const origin of ['http://api.example.test', 'https://api.example.test/', 'nonsense']) assert.equal(staffImportSettings({ STAFF_IMPORT_ENABLED: 'true', API_PUBLIC_ORIGIN: origin }), null);
  assert.deepEqual(staffImportSettings({ STAFF_IMPORT_ENABLED: 'true', API_PUBLIC_ORIGIN: 'https://api.example.test' }), settings);
  assert.deepEqual(parseStaffDomains([' Company.TEST ', 'b.test']), ['b.test', 'company.test']);
  for (const bad of [null, [], ['localhost'], ['a@b.test'], ['a.test', 'A.test'], ['*.a.test'], [1]]) assert.equal(parseStaffDomains(bad), null);
});

test('requests from the common directories are understood', () => {
  assert.deepEqual(parseScimUser({ userName: 'Ada', externalId: 'x1', name: { givenName: 'Ada' }, emails: [{ value: 'home@h.test', type: 'home' }, { value: 'Ada@Company.test', type: 'work' }] }),
    { userName: 'Ada', externalId: 'x1', email: 'ada@company.test', active: true });
  assert.equal(parseScimUser({ userName: 'ada@company.test', active: 'False' }).active, false);
  for (const bad of [null, {}, { userName: '' }, { userName: 'ada' }, { userName: 'a@b.test', active: 'maybe' }]) assert.throws(() => parseScimUser(bad), ScimError);
  assert.deepEqual(parseScimPatch(op({ op: 'Replace', path: 'active', value: 'False' })), { active: false });
  assert.deepEqual(parseScimPatch(op({ op: 'replace', value: { active: false, displayName: 'Ada' } })), { active: false });
  assert.deepEqual(parseScimPatch(op({ op: 'Add', path: 'emails[type eq "work"].value', value: 'new@company.test' }, { op: 'replace', path: 'name.familyName', value: 'X' })), { email: 'new@company.test' });
  assert.deepEqual(parseScimPatch(op({ op: 'replace', value: { 'emails[type eq "work"].value': 'n@company.test' } })), { email: 'n@company.test' });
  assert.deepEqual(parseScimPatch(op({ op: 'remove', path: 'externalId' })), { externalId: null });
  for (const bad of [{}, op(), op({ op: 'move' }), op({ op: 'remove' }), op({ op: 'remove', path: 'active' }), op({ op: 'replace', value: 'x' })]) assert.throws(() => parseScimPatch(bad), ScimError);
  assert.deepEqual(parseScimFilter('userName eq "a\\"b"'), { column: 'userName', value: 'a"b' });
  assert.deepEqual(parseScimFilter('emails[type eq "work"].value eq "a@b.test"'), { column: 'email', value: 'a@b.test' });
  for (const bad of ['userName sw "a"', 'userName eq "a" or id eq "b"', 'userName eq a', 'x eq "a"']) assert.throws(() => parseScimFilter(bad), ScimError);
});

test('it is off until an operator turns it on for that organization, and off again ends every key', async () => {
  const f = await fixture(); try {
    await assert.rejects(f.imports.overview(f.owner.id, f.org.id, {}, f.owner.auth), code(404, 'staff_import_unavailable'));
    await assert.rejects(f.imports.createKey(f.owner.id, f.org.id, {}, f.owner.auth), code(404, 'staff_import_unavailable'));
    await assert.rejects(f.admin.change(f.owner.id, f.org.id, { status: 'on', domains: ['company.test'], expectedVersion: '0', reference: 'TEST-2' }, f.owner.auth), code(403, 'operator_access_denied'));
    await assert.rejects(f.turnOn(['not a domain']), code(400, 'invalid_staff_domains'));
    const on = await f.turnOn(); assert.equal(on.status, 'on'); assert.equal(on.version, '1');
    await assert.rejects(f.turnOn(['other.test']), code(409, 'stale_staff_import_change'));
    // Only owners; an outsider learns nothing.
    const outsider = await f.signIn('outsider@example.test'), admin = await f.signIn('admin@company.test');
    const invite = await f.organizations.invite(f.owner.id, f.org.id, admin.id, 'administrator', f.owner.auth);
    await f.links.respond(admin.id, admin.auth, invite.id, { decision: 'accept' });
    const flag = async (who: { id: string; auth: AuthenticatedSubject }, on = true) =>
      (await new OrganizationWorkspaceStore(f.organizations, on).overview(who.id, f.org.id, who.auth) as { staffImport?: true }).staffImport;
    assert.equal(await flag(f.owner), true); assert.equal(await flag(f.owner, false), undefined); assert.equal(await flag(admin), undefined);
    await assert.rejects(f.imports.createKey(outsider.id, f.org.id, {}, outsider.auth), code(404, 'organization_not_found'));
    await assert.rejects(f.imports.createKey(admin.id, f.org.id, {}, admin.auth), code(403, 'membership_permission_denied'));
    await assert.rejects(f.imports.overview(admin.id, f.org.id, {}, admin.auth), code(403, 'membership_permission_denied'));

    const first = await f.imports.createKey(f.owner.id, f.org.id, {}, f.owner.auth), second = await f.imports.createKey(f.owner.id, f.org.id, {}, f.owner.auth);
    await assert.rejects(f.imports.createKey(f.owner.id, f.org.id, {}, f.owner.auth), code(409, 'staff_key_limit'));
    assert(!JSON.stringify((await f.pool.query('SELECT * FROM staff_import_keys')).rows).includes(first.key), 'the key itself is not stored');
    assert(!JSON.stringify(await f.imports.overview(f.owner.id, f.org.id, {}, f.owner.auth)).includes(first.key));
    assert.equal((await f.call(first.key, 'GET', '/Users')).status, 200);
    await f.imports.endKey(f.owner.id, f.org.id, first.id, f.owner.auth);
    const ended = await f.call(first.key, 'GET', '/Users');
    assert.equal(ended.status, 401); assert.equal(ended.headers['www-authenticate'], 'Bearer');
    for (const key of [null, 'x', `alsi_${'a'.repeat(43)}`]) assert.deepEqual((await f.call(key, 'GET', '/Users')).body, ended.body, 'every bad key gets the same answer');
    assert.equal((await f.call(second.key, 'GET', '/Users', undefined, staffImportHandler(null, null, new RequestBudgets(DEFAULT_REQUEST_BUDGET_CONFIG)))).status, 404);

    await f.pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [f.org.id]);
    assert.equal((await f.call(second.key, 'GET', '/Users')).status, 401);
    await f.pool.query("UPDATE organizations SET status='active' WHERE id=$1", [f.org.id]);
    assert.equal((await f.call(second.key, 'GET', '/Users')).status, 200);
    const off = await f.admin.change(f.operator.id, f.org.id, { status: 'off', expectedVersion: '1', reference: 'TEST-3' }, f.operator.auth);
    assert.equal(off.liveKeys, 0); assert.equal((await f.call(second.key, 'GET', '/Users')).status, 401);
    await f.turnOn(['company.test'], '2');
    assert.equal((await f.call(second.key, 'GET', '/Users')).status, 401, 'an ended key stays ended');
    const audit = (await f.pool.query('SELECT action FROM operator_audit_events ORDER BY id')).rows.map(row => row.action);
    assert.deepEqual(audit, ['operator.staff_import.enabled', 'operator.staff_import.disabled', 'operator.staff_import.enabled']);
  } finally { await f.close(); }
});

test('a person is invited, joins with their own account, and loses membership the moment the company stops them', async () => {
  const f = await fixture(); try {
    const key = await f.start();
    const found = await f.call(key, 'GET', `/Users?filter=${encodeURIComponent('userName eq "ada@company.test"')}`);
    assert.equal(found.status, 200); assert.equal(found.body.totalResults, 0); assert.deepEqual(found.body.Resources, []);
    const created = await f.call(key, 'POST', '/Users', user('ada', { externalId: 'hr-1', name: { givenName: 'Ada', familyName: 'Lovelace' }, phoneNumbers: [{ value: '+233' }] }));
    assert.equal(created.status, 201); assert.equal(created.headers['content-type'], 'application/scim+json; charset=utf-8');
    assert.equal(created.headers.location, `${settings.address}/Users/${created.body.id}`);
    assert(!JSON.stringify((await f.pool.query('SELECT * FROM staff_import_people')).rows).includes('Lovelace'), 'names are not stored');
    assert.equal((await f.call(key, 'POST', '/Users', user('ADA'))).body.scimType, 'uniqueness');
    const ada = await f.signIn('ada@company.test');
    assert.equal(await f.role(ada.id), null, 'nobody is a member before accepting');
    const page = await f.links.get(ada.id, ada.auth, await f.invitationOf(created.body.id));
    assert.equal(page.invitation.staffImport, true); assert.equal(page.canRespond, true);
    const before = (await f.call(key, 'GET', `/Users/${created.body.id}`)).body;
    await f.accept(ada, created.body.id);
    assert.equal(await f.role(ada.id), 'member'); assert.deepEqual(await f.states(), { 'ada@company.test': 'member' });
    assert.deepEqual((await f.call(key, 'GET', `/Users/${created.body.id}`)).body, before, 'the directory is not told who joined');

    // An invitation this person sent must not outlive their membership.
    await f.organizations.changeRole(f.owner.id, f.org.id, ada.id, 'administrator', f.owner.auth);
    const sent = await f.invitations.create(ada.id, f.org.id, { email: 'friend@example.test', role: 'member' }, ada.auth);
    const stopped = await f.call(key, 'PATCH', `/Users/${created.body.id}`, op({ op: 'Replace', path: 'active', value: 'False' }));
    assert.equal(stopped.status, 200); assert.equal(stopped.body.active, false);
    assert.equal(await f.role(ada.id), null); assert.deepEqual(await f.states(), { 'ada@company.test': 'stopped' });
    assert.equal((await f.pool.query('SELECT status FROM organization_email_invitations WHERE id=$1', [sent.id])).rows[0].status, 'revoked');
    const events = (await f.pool.query("SELECT action FROM organization_events WHERE target_person_id=$1 ORDER BY id", [ada.id])).rows.map(row => row.action);
    assert.deepEqual(events.slice(-2), ['membership.removed', 'staff_import.removed']);
    assert.equal((await f.call(key, 'PATCH', `/Users/${created.body.id}`, op({ op: 'replace', value: { active: false } }))).status, 200, 'repeating it changes nothing');

    // Coming back needs a new yes from the person.
    assert.equal((await f.call(key, 'PATCH', `/Users/${created.body.id}`, op({ op: 'replace', value: { active: true } }))).status, 200);
    assert.equal(await f.role(ada.id), null); assert.deepEqual(await f.states(), { 'ada@company.test': 'waiting' });
    await f.accept(ada, created.body.id); assert.equal(await f.role(ada.id), 'member');
    assert.equal((await f.call(key, 'DELETE', `/Users/${created.body.id}`)).status, 204);
    assert.equal(await f.role(ada.id), null); assert.equal((await f.call(key, 'GET', `/Users/${created.body.id}`)).status, 404);
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM staff_import_people')).rows[0].n, 0);
  } finally { await f.close(); }
});

test('waiting invitations follow the directory, and only the company’s own addresses are invited', async () => {
  const f = await fixture(); try {
    const key = await f.start();
    const outside = await f.call(key, 'POST', '/Users', { userName: 'eve', emails: [{ value: 'eve@elsewhere.test' }] });
    assert.equal(outside.status, 400); assert(!(await f.states())['eve@elsewhere.test']);
    assert.equal((await f.call(key, 'POST', '/Users', { userName: 'sub', emails: [{ value: 'a@sub.company.test' }] })).status, 400, 'a subdomain is another domain');
    const bo = (await f.call(key, 'POST', '/Users', user('bo'))).body, first = await f.invitationOf(bo.id);
    // A corrected address: the old one can no longer join.
    assert.equal((await f.call(key, 'PUT', `/Users/${bo.id}`, user('bo', { emails: [{ value: 'bob@company.test' }] }))).status, 200);
    const second = await f.invitationOf(bo.id); assert.notEqual(second, first);
    const old = await f.signIn('bo@company.test'), right = await f.signIn('bob@company.test');
    await assert.rejects(f.links.respond(old.id, old.auth, first, { decision: 'accept' }), code(404, 'invitation_not_found'));
    assert.equal((await f.call(key, 'PATCH', `/Users/${bo.id}`, op({ op: 'replace', path: 'emails[type eq "work"].value', value: 'bob@elsewhere.test' }))).status, 400);
    await f.links.respond(right.id, right.auth, second, { decision: 'decline' });
    assert.deepEqual(await f.states(), { 'bob@company.test': 'declined' });
    const listed = (await f.imports.overview(f.owner.id, f.org.id, {}, f.owner.auth)).people[0]!;
    assert.equal(listed.memberPersonId, null, 'a refusal names nobody');
    await f.imports.inviteAgain(f.owner.id, f.org.id, bo.id, f.owner.auth);
    await assert.rejects(f.imports.inviteAgain(f.owner.id, f.org.id, bo.id, f.owner.auth), code(409, 'staff_person_changed'));
    const third = await f.invitationOf(bo.id);
    await f.call(key, 'PATCH', `/Users/${bo.id}`, op({ op: 'replace', path: 'active', value: false }));
    await assert.rejects(f.links.respond(right.id, right.auth, third, { decision: 'accept' }), code(404, 'invitation_not_found'));
    // Stopped in the directory from the start: recorded, not invited.
    const idle = (await f.call(key, 'POST', '/Users', user('idle', { active: false }))).body;
    assert.equal(await f.invitationOf(idle.id), null);
  } finally { await f.close(); }
});

test('someone already a member links by accepting; an owner is never removed by a key; two companies never meet', async () => {
  const f = await fixture(); try {
    const key = await f.start();
    const cy = await f.signIn('cy@company.test');
    const byHand = await f.organizations.invite(f.owner.id, f.org.id, cy.id, 'administrator', f.owner.auth);
    await f.links.respond(cy.id, cy.auth, byHand.id, { decision: 'accept' });
    const row = (await f.call(key, 'POST', '/Users', user('cy'))).body;
    assert.equal((await f.links.get(cy.id, cy.auth, await f.invitationOf(row.id))).canRespond, true);
    await f.accept(cy, row.id); assert.equal(await f.role(cy.id), 'administrator', 'accepting does not change the role');
    // The key's creator loses the right to invite: adding stops, stopping people still works.
    await f.organizations.changeRole(f.owner.id, f.org.id, cy.id, 'owner', f.owner.auth);
    const refused = await f.call(key, 'DELETE', `/Users/${row.id}`);
    assert.equal(refused.status, 409); assert.match(refused.body.detail, /owner/); assert.equal(await f.role(cy.id), 'owner');
    assert.equal((await f.call(key, 'GET', `/Users/${row.id}`)).body.active, true, 'a refused stop is not recorded as done');
    await f.organizations.changeRole(cy.id, f.org.id, f.owner.id, 'member', cy.auth);
    assert.equal((await f.call(key, 'POST', '/Users', user('dee'))).status, 403);
    assert.equal((await f.imports.overview(cy.id, f.org.id, {}, cy.auth)).keys[0]!.canInvite, false);
    await f.organizations.changeRole(cy.id, f.org.id, f.owner.id, 'owner', cy.auth);
    await f.organizations.changeRole(f.owner.id, f.org.id, cy.id, 'member', f.owner.auth);
    // Suspended by AccessLobby: the company can still end the membership.
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [cy.id]);
    assert.equal((await f.call(key, 'DELETE', `/Users/${row.id}`)).status, 204);
    assert.equal((await f.pool.query("SELECT status FROM organization_memberships WHERE person_id=$1", [cy.id])).rows[0].status, 'removed');

    const other = await f.signIn('boss@other.test'), second = await f.organizations.create(other.id, 'Other', other.auth);
    await f.admin.change(f.operator.id, second.id, { status: 'on', domains: ['other.test'], expectedVersion: '0', reference: 'TEST-9' }, f.operator.auth);
    const otherKey = (await f.imports.createKey(other.id, second.id, {}, other.auth)).key;
    const mine = (await f.call(key, 'POST', '/Users', user('eli'))).body;
    for (const [method, body] of [['GET'], ['DELETE'], ['PATCH', op({ op: 'replace', path: 'active', value: false })], ['PUT', { userName: 'eli@other.test' }]] as const) {
      assert.equal((await f.call(otherKey, method, `/Users/${mine.id}`, body)).status, 404);
    }
    assert.equal((await f.call(otherKey, 'GET', '/Users')).body.totalResults, 0);
    await assert.rejects(f.imports.inviteAgain(other.id, second.id, mine.id, other.auth), code(404, 'staff_person_not_found'));
  } finally { await f.close(); }
});

test('limits, paging, email order and clean-up', async () => {
  const f = await fixture(); try {
    const key = await f.start();
    const sent: string[] = [];
    const tick = () => mailTick({ pool: f.pool, webOrigin: 'https://web.example.test', hourlyLimit: 60, send: async message => { sent.push(message.to); return 'sent'; } });
    await tick();
    for (const name of ['p1', 'p2', 'p3']) assert.equal((await f.call(key, 'POST', '/Users', user(name))).status, 201);
    await f.invitations.create(f.owner.id, f.org.id, { email: 'byhand@example.test', role: 'member' }, f.owner.auth);
    await tick(); await tick();
    assert.deepEqual(sent, ['byhand@example.test', 'p1@company.test'], 'an import waits behind invitations sent by hand');
    const page = await f.call(key, 'GET', '/Users?startIndex=2&count=1');
    assert.equal(page.body.totalResults, 3); assert.equal(page.body.itemsPerPage, 1); assert.equal(page.body.Resources[0].userName, 'p2@company.test');
    assert.equal((await f.call(key, 'GET', '/Users?count=0')).body.Resources.length, 0);
    assert.equal((await f.call(key, 'GET', '/Users?count=x')).status, 400);
    assert.equal((await f.call(key, 'GET', '/Users?filter=title%20eq%20%22x%22')).body.scimType, 'invalidFilter');
    for (const path of ['/ServiceProviderConfig', '/ResourceTypes', '/Schemas']) assert.equal((await f.call(key, 'GET', path)).status, 200);
    for (const path of ['/Groups', '/Users/x/y', '/']) assert.equal((await f.call(key, 'GET', path)).status, 404);
    assert.equal((await f.call(key, 'GET', '/Users/%E0%A4%A')).status, 404);
    assert.equal((await f.call(key, 'DELETE', '/Users')).status, 405);

    await f.pool.query(`INSERT INTO organization_events(organization_id,actor_person_id,action) SELECT $1,$2,'staff_import.invited' FROM generate_series(1,$3)`,
      [f.org.id, f.owner.id, staffImportLimits.invitationsPerDay - 3]);
    const limited = await f.call(key, 'POST', '/Users', user('late'));
    assert.equal(limited.status, 429); assert.equal(limited.headers['retry-after'], '3600');
    assert.equal((await f.call(key, 'GET', '/Users')).body.totalResults, 3, 'a refused person is not half recorded');
    // The import does not use up the invitations people send by hand.
    for (let i = 1; i < emailInvitationLimits.createdPerOrganizationPerDay; i++) await f.invitations.create(f.owner.id, f.org.id, { email: `h${i}@example.test`, role: 'member' }, f.owner.auth);
    await assert.rejects(f.invitations.create(f.owner.id, f.org.id, { email: 'over@example.test', role: 'member' }, f.owner.auth), code(429, 'daily_invitation_limit'));

    const id = (await f.call(key, 'GET', '/Users?count=1')).body.Resources[0].id;
    await f.call(key, 'PATCH', `/Users/${id}`, op({ op: 'replace', path: 'active', value: false }));
    assert.equal(await removeOldStaffRecords(f.pool), 0);
    await f.pool.query("UPDATE staff_import_people SET stopped_at=clock_timestamp()-interval '31 days' WHERE id=$1", [id]);
    assert.equal(await removeOldStaffRecords(f.pool), 1);
    await f.admin.change(f.operator.id, f.org.id, { status: 'off', expectedVersion: '1', reference: 'TEST-3' }, f.operator.auth);
    assert.equal(await removeOldStaffRecords(f.pool), 0);
    await f.pool.query("UPDATE staff_import_settings SET changed_at=clock_timestamp()-interval '31 days'");
    assert.equal(await removeOldStaffRecords(f.pool), 2);
  } finally { await f.close(); }
});

test('ending a key at the same moment as a request leaves one clear order', async () => {
  const f = await fixture(); try {
    const key = await f.start(), id = (await f.imports.overview(f.owner.id, f.org.id, {}, f.owner.auth)).keys[0]!.id;
    const [added] = await Promise.all([f.call(key, 'POST', '/Users', user('race')), f.imports.endKey(f.owner.id, f.org.id, id, f.owner.auth)]);
    assert([201, 401].includes(added.status));
    assert.equal((await f.call(key, 'POST', '/Users', user('after'))).status, 401);
    // Two requests for the same person: one record.
    const again = (await f.imports.createKey(f.owner.id, f.org.id, {}, f.owner.auth)).key;
    const both = await Promise.all([f.call(again, 'POST', '/Users', user('twin')), f.call(again, 'POST', '/Users', user('twin'))]);
    assert.deepEqual(both.map(result => result.status).sort(), [201, 409]);
  } finally { await f.close(); }
});
