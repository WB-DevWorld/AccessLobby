import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AccountConnectionsStore } from '../src/account-connections.js';
import { ApplicationStore } from '../src/applications.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { MemberChangesStore } from '../src/member-changes.js';
import { OperatorStore } from '../src/operators.js';
import { OperatorWaitingStore } from '../src/operator-waiting.js';
import { OrganizationContactsStore } from '../src/organization-contacts.js';
import { OrganizationStore } from '../src/organizations.js';
import { AdminOwnerRequestsStore, OwnerRequestStore, ownerProofHost, ownerRequestPolicy } from '../src/owner-requests.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const refusal = (status: number, code: string) => (error: any) => { assert.deepEqual([error.status, error.code], [status, code]); return true; };

async function fixture() {
  const f = await openIsolatedDatabase(), pool = f.pool;
  const identities = new PostgresIdentityStore(pool), organizations = new OrganizationStore(pool), operators = new OperatorStore(pool);
  const issuer = 'https://owner.fixture.invalid/realms/owned';
  const sign = async (acr = '2') => {
    const auth = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), authTime: now(), expiresAt: now() + 900, acr };
    return { id: (await identities.resolve(auth)).id, auth };
  };
  const [owner, admin, second, member] = [await sign(), await sign(), await sign(), await sign()];
  const company = (await organizations.create(owner.id, 'Kofi Trading', owner.auth)).id;
  await pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status,joined_at) VALUES($1,$2,'administrator','active',now()-interval '60 days'),
    ($1,$3,'administrator','active',now()-interval '60 days'),($1,$4,'member','active',now()-interval '60 days')`, [company, admin.id, second.id, member.id]);
  const contactStore = new OrganizationContactsStore(organizations);
  await contactStore.set(owner.id, company, 'billing', { contact: { name: null, email: 'accounts@kofi.example' }, expected: null }, owner.auth);
  await pool.query("UPDATE organization_contacts SET updated_at=now()-interval '40 days'");
  const records = new Map<string, string>();
  const requests = new OwnerRequestStore(pool, organizations, async host => records.has(host) ? [[records.get(host)!]] : []);
  const admins = new AdminOwnerRequestsStore(pool, operators);
  const [first, other, reader] = [randomUUID(), randomUUID(), randomUUID()];
  await pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[first, other, reader]]);
  for (const id of [first, other]) await manageOperatorRole(pool, id, 'grant', 'identity_operator', 'owner-request-fixture');
  await manageOperatorRole(pool, reader, 'grant', 'support_reader', 'owner-reader-fixture');
  /** Move the company's request into the past, as if the days had gone by. */
  const age = (days: number) => pool.query(`UPDATE organization_owner_requests SET requested_at=requested_at-d,expires_at=expires_at-d,code_sent_at=code_sent_at-d,proven_at=proven_at-d,
    notified_at=notified_at-d,wait_ends_at=wait_ends_at-d,completed_at=completed_at-d,undo_until=undo_until-d,closed_at=closed_at-d FROM (SELECT make_interval(days=>$1) AS d) t`, [days]);
  const step = (by: string, id: string, action: string) => admins.decide(by, id, { action, reference: 'ticket:42' });
  const code = async () => (await admins.list(first, {})).requests[0]!.contact!.code;
  const act = (who: typeof admin, action: string, requestId: string, more = {}) => requests.act(who.id, company, { action, requestId, ...more }, who.auth);
  const ask = async () => (await requests.ask(admin.id, company, { contact: 'billing' }, admin.auth)).request!.id;
  /** Asked, proven, and the message to the owner recorded. */
  const waiting = async () => { const id = await ask(); await act(admin, 'enter_code', id, { code: await code() }); await step(first, id, 'notice_sent'); return id; };
  const roleOf = async (id: string) => (await pool.query('SELECT role FROM organization_memberships WHERE organization_id=$1 AND person_id=$2', [company, id])).rows[0].role;
  return { ...f, organizations, operators, contactStore, owner, admin, second, member, company, records, requests, admins, first, other, reader, age, step, code, act, ask, waiting, roleOf, sign };
}

test('OWN-003: contact code, message, 30 days, two operators; the earlier owner stays an owner and can undo it', async () => {
  const f = await fixture(); try {
    const { owner, admin, second, company, requests, admins, first, other } = f;
    const before = await requests.status(admin.id, company, admin.auth);
    assert.deepEqual(before.proofs, { websites: [], contacts: ['billing'] });
    assert.equal(before.request, null);
    // A sign-in without the second step can look, not ask.
    await assert.rejects(requests.ask(admin.id, company, { contact: 'billing' }, { ...admin.auth, acr: '1' }), refusal(403, 'second_step_required'));
    await assert.rejects(requests.ask(f.member.id, company, { contact: 'billing' }, f.member.auth), refusal(403, 'membership_permission_denied'));
    await assert.rejects(requests.ask(owner.id, company, { contact: 'billing' }, owner.auth), refusal(409, 'already_an_owner'));
    await assert.rejects(requests.ask(admin.id, company, { contact: 'technical' }, admin.auth), refusal(409, 'proof_not_available'));
    const id = await f.ask();
    await assert.rejects(f.ask(), refusal(409, 'owner_request_open'));
    // The company never gets the code from AccessLobby's pages, and only an identity operator reads it.
    const code = await f.code();
    assert.match(code, /^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
    for (const who of [admin, second]) assert(!JSON.stringify(await requests.status(who.id, company, who.auth)).includes(code.replace('-', '')));
    assert.equal((await admins.list(f.reader, {})).requests[0]!.contact, null);
    assert.deepEqual((await admins.list(f.reader, {})).requests[0]!.owners[0]!.signInIds, []);
    assert.deepEqual((await admins.list(first, {})).requests[0]!.owners, [{ personId: owner.id, status: 'active', signInIds: [owner.auth.subject] }]);
    const queue = async () => (await new OperatorWaitingStore(f.operators).summary(first)).queues.find(item => item.queue === 'owners')!.count;
    assert.equal(await queue(), 1);
    assert.equal((await f.step(first, id, 'code_sent')).changed, true);
    assert.equal((await f.step(first, id, 'code_sent')).changed, false);
    assert.equal(await queue(), 0);
    await assert.rejects(f.step(first, id, 'notice_sent'), refusal(409, 'owner_proof_required'));
    assert.equal((await f.act(admin, 'enter_code', id, { code: 'WRONG-WRONG' })).accepted, false);
    await assert.rejects(f.act(second, 'enter_code', id, { code }), refusal(409, 'owner_request_changed'));
    const proven = await f.act(admin, 'enter_code', id, { code: ` ${code.toLowerCase()} ` });
    assert.deepEqual([proven.accepted, proven.request!.status], [true, 'proven']);
    assert.equal((await f.pool.query('SELECT code FROM organization_owner_requests')).rows[0].code, null);
    assert.equal(await queue(), 1);
    await assert.rejects(f.step(first, id, 'approve'), refusal(409, 'owner_notice_required'));
    await f.step(first, id, 'notice_sent');
    await f.age(29);
    await assert.rejects(f.step(first, id, 'approve'), refusal(409, 'owner_wait_not_over'));
    await f.age(1);
    assert.equal(await queue(), 1);
    await f.step(first, id, 'approve');
    await assert.rejects(f.step(first, id, 'approve'), refusal(409, 'owner_second_operator_required'));
    assert.equal(await f.roleOf(admin.id), 'administrator');
    assert.equal((await f.step(other, id, 'approve')).request.status, 'completed');
    assert.deepEqual([await f.roleOf(admin.id), await f.roleOf(owner.id)], ['owner', 'owner']);

    // For 30 days nobody can take the earlier owner's part away, in any of the three ways.
    await assert.rejects(f.organizations.changeRole(admin.id, company, owner.id, 'member', admin.auth), refusal(409, 'earlier_owner_protected'));
    await assert.rejects(f.organizations.leaveOrRemove(admin.id, company, owner.id, admin.auth), refusal(409, 'earlier_owner_protected'));
    const changes = new MemberChangesStore(f.organizations);
    assert.equal((await changes.preview(admin.id, company, 'remove', [owner.id], admin.auth)).people[0]!.blocked, 'earlier_owner');
    assert.deepEqual(await requests.signedIn(owner.id), { organizationId: company, organizationName: 'Kofi Trading', state: 'new_owner' });
    assert.equal(await requests.signedIn(second.id), null);
    await assert.rejects(f.act(admin, 'undo', id), refusal(409, 'owner_request_changed'));
    assert.deepEqual((await requests.status(owner.id, company, owner.auth)).request!.actions, ['undo']);
    const invited = await f.organizations.invite(admin.id, company, f.first, 'administrator', admin.auth);
    assert.equal((await f.act(owner, 'undo', id)).request!.status, 'undone');
    assert.equal(await f.roleOf(admin.id), 'administrator');
    assert.equal((await f.pool.query('SELECT status FROM organization_invitations WHERE id=$1', [invited.id])).rows[0].status, 'revoked');
    assert.equal(await requests.signedIn(owner.id), null);
    // Back to administrator today, so the 30 days start again.
    await assert.rejects(f.ask(), refusal(409, 'administrator_too_new'));
    const audit = (await f.pool.query("SELECT action FROM operator_audit_events WHERE target_type='owner_request' ORDER BY id")).rows.map(row => row.action);
    assert.deepEqual(audit, ['code_sent', 'notice_sent', 'approved', 'approved', 'completed'].map(name => `organization.owner_request_${name}`));
  } finally { await f.close(); }
});

test('OWN-003: after 30 days the change stands', async () => {
  const f = await fixture(); try {
    const id = await f.waiting();
    await f.age(30);
    await f.step(f.first, id, 'approve'); await f.step(f.other, id, 'approve');
    await f.age(31);
    assert.equal(await f.requests.signedIn(f.owner.id), null);
    await assert.rejects(f.act(f.owner, 'undo', id), refusal(409, 'owner_request_changed'));
    await f.organizations.changeRole(f.admin.id, f.company, f.owner.id, 'administrator', f.admin.auth);
    assert.equal(await f.roleOf(f.owner.id), 'administrator');
  } finally { await f.close(); }
});

test('OWN-003: an owner who signs in anywhere, or another administrator who objects, ends it', async () => {
  const f = await fixture(); try {
    let id = await f.waiting();
    // The other administrator is told on every page; the one who asked, and a member, are not.
    assert.equal((await f.requests.signedIn(f.second.id))?.state, 'asked');
    for (const who of [f.admin, f.member]) assert.equal(await f.requests.signedIn(who.id), null);
    assert.deepEqual(await f.requests.signedIn(f.owner.id), { organizationId: f.company, organizationName: 'Kofi Trading', state: 'ended' });
    assert.equal((await f.requests.status(f.admin.id, f.company, f.admin.auth)).request!.status, 'owner_active');
    await f.age(30);
    await assert.rejects(f.step(f.first, id, 'approve'), refusal(409, 'owner_request_closed'));

    // Seen only by a connected app: the approval looks there too.
    id = await f.waiting(); await f.age(30);
    await new AccountConnectionsStore(f.pool).record(f.owner.id, { ...f.owner.auth, client: 'some-shop' });
    await assert.rejects(f.step(f.first, id, 'approve'), refusal(409, 'owner_request_closed'));
    assert.equal((await f.admins.list(f.first, { status: 'closed' })).requests.find(item => item.id === id)!.status, 'owner_active');
    await f.pool.query("UPDATE person_application_connections SET last_signed_in_at=now()-interval '80 days',first_connected_at=now()-interval '80 days'");

    id = await f.waiting();
    await assert.rejects(f.act(f.admin, 'object', id), refusal(409, 'owner_request_changed'));
    assert.deepEqual((await f.requests.status(f.second.id, f.company, f.second.auth)).request!.actions, ['object']);
    assert.equal((await f.act(f.second, 'object', id)).request!.status, 'objected');
    await assert.rejects(f.act(f.second, 'object', id), refusal(409, 'owner_request_changed'));
    // Three in 90 days is the limit.
    await assert.rejects(f.ask(), refusal(409, 'owner_request_limit'));
    assert.equal(await f.roleOf(f.admin.id), 'administrator');
  } finally { await f.close(); }
});

test('OWN-003: the website proof counts only for an address the company proved and owned long before', async () => {
  const f = await fixture(); try {
    const { admin, company, requests, records } = f, apps = new ApplicationStore(f.pool, ['accesslobby-web']);
    const app = await apps.request(admin.id, { clientId: 'kofi-web', name: 'Kofi web', redirectUri: 'https://www.kofi.example/callback', logoutUri: 'https://www.kofi.example/',
      visibility: 'hidden', admission: 'grant_required', organizationId: company }, admin.auth);
    const proven = (days: number) => f.pool.query(`UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_host='www.kofi.example',
      origin_verified_at=now()-make_interval(days=>$2) WHERE id=$1`, [app.id, days]);
    await proven(29);
    await assert.rejects(requests.ask(admin.id, company, { website: app.id }, admin.auth), refusal(409, 'proof_not_available'));
    await proven(31);
    const asked = (await requests.ask(admin.id, company, { website: app.id }, admin.auth)).request!;
    assert.equal(asked.dns!.host, '_accesslobby-owner.www.kofi.example');
    assert.equal((await requests.status(f.second.id, company, f.second.auth)).request!.dns, null);
    // The record that once proved the app itself is not an answer.
    records.set('_accesslobby-verify.www.kofi.example', asked.dns!.value);
    assert.equal((await f.act(admin, 'check_website', asked.id)).accepted, false);
    assert.equal(ownerProofHost('www.kofi.example'), asked.dns!.host);
    records.set(asked.dns!.host, asked.dns!.value);
    // Operators are told that the asker added this address, so that they look twice.
    assert.deepEqual((await f.admins.list(f.first, {})).requests[0]!.website, { applicationId: app.id, name: 'Kofi web', addedByAsker: true });
    assert.equal((await f.act(admin, 'check_website', asked.id)).request!.status, 'proven');
  } finally { await f.close(); }
});

test('OWN-003: what does not count, and who may not decide', async () => {
  const f = await fixture(); try {
    const { admin, company, requests } = f;
    // The asker's own entry is no proof, even an old one.
    await f.pool.query("UPDATE organization_contacts SET updated_by=$1", [admin.id]);
    assert.deepEqual((await requests.status(admin.id, company, admin.auth)).proofs!.contacts, []);
    await f.pool.query("UPDATE organization_contacts SET updated_by=$1", [f.owner.id]);
    let id = await f.ask(); const code = await f.code();
    // A contact changed after the request ends the usefulness of its code.
    await f.contactStore.set(f.second.id, company, 'billing', { contact: { name: null, email: 'new@kofi.example' }, expected: { name: null, email: 'accounts@kofi.example' } }, f.second.auth);
    await assert.rejects(f.act(admin, 'enter_code', id, { code }), refusal(409, 'proof_not_available'));
    assert.equal((await f.admins.list(f.first, {})).requests[0]!.contact, null);
    await assert.rejects(f.step(f.first, id, 'code_sent'), refusal(409, 'owner_contact_changed'));
    await f.act(admin, 'withdraw', id);

    await f.pool.query("UPDATE organization_contacts SET updated_at=now()-interval '40 days'");
    id = await f.ask();
    for (let left = ownerRequestPolicy.wrongCodes; left > 0; left--) assert.equal((await f.act(admin, 'enter_code', id, { code: 'AAAAA-AAAAA' })).accepted, false);
    assert.equal((await requests.status(admin.id, company, admin.auth)).request!.status, 'code_refused');

    id = await f.waiting(); await f.age(30);
    // An operator who belongs to the company cannot decide, a suspended company waits, and a former administrator gets nothing.
    await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')", [company, f.other]);
    await assert.rejects(f.step(f.other, id, 'approve'), refusal(403, 'own_company_forbidden'));
    await f.pool.query("UPDATE organizations SET status='suspended'");
    await assert.rejects(f.step(f.first, id, 'approve'), refusal(409, 'organization_suspended'));
    await f.pool.query("UPDATE organizations SET status='active'");
    await f.pool.query("UPDATE organization_memberships SET role='member' WHERE person_id=$1", [admin.id]);
    await assert.rejects(f.step(f.first, id, 'approve'), refusal(409, 'asker_not_administrator'));
    await assert.rejects(f.admins.decide(f.first, id, { action: 'approve', reference: 'ticket:42' }, { ...admin.auth, acr: '1' }), refusal(403, 'operator_step_up_required'));
    await assert.rejects(f.step(f.reader, id, 'decline'), refusal(403, 'operator_access_denied'));
    assert.equal((await f.step(f.first, id, 'decline')).request.status, 'declined');
  } finally { await f.close(); }
});
