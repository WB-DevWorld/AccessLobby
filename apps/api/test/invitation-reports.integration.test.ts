import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { AccountExportStore } from '../src/account-export.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { EmailInvitationStore } from '../src/email-invitations.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { InvitationLinksStore } from '../src/invitation-links.js';
import { InvitationReportsStore } from '../src/invitation-reports.js';
import { parseInviterName } from '../src/inviter-name.js';
import { removeOldAddresses } from '../src/mail-worker.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OperatorStore } from '../src/operators.js';
import { OrganizationStore } from '../src/organizations.js';

const code = (status: number, value: string) => (error: any) => error?.status === status && error?.code === value;

async function fixture() {
  const db = await openIsolatedDatabase();
  const identities = new PostgresIdentityStore(db.pool), organizations = new OrganizationStore(db.pool);
  const signIn = async (email?: string) => {
    const auth: AuthenticatedSubject = { issuer: 'https://iam.reports.example.test/realms/private', subject: randomUUID(), client: 'accesslobby-web',
      sid: randomUUID(), issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 300, ...(email ? { verifiedEmail: email } : {}) };
    return { id: (await identities.resolve(auth)).id, auth };
  };
  const owner = await signIn('owner@example.test'), person = await signIn('person@example.test');
  const org = await organizations.create(owner.id, 'Example  Cooperative', owner.auth, { organizationType: 'cooperative', businessCategory: null });
  const operator = randomUUID(), reader = randomUUID();
  await db.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[operator, reader]]);
  await manageOperatorRole(db.pool, operator, 'grant', 'identity_operator', 'report-operator-fixture');
  await manageOperatorRole(db.pool, reader, 'grant', 'support_reader', 'report-reader-fixture');
  return { ...db, signIn, owner, person, org, organizations, operator, reader, email: new EmailInvitationStore(organizations),
    links: new InvitationLinksStore(db.pool), reports: new InvitationReportsStore(db.pool, new OperatorStore(db.pool)) };
}

test('an inviter name is short plain text without a link, an address or a phone number', () => {
  assert.equal(parseInviterName('  Ama Mensah '), 'Ama Mensah');
  for (const value of [undefined, null, '']) assert.equal(parseInviterName(value), null);
  for (const value of ['A', ' ', 1, 'a'.repeat(81), 'Ama\u202eMensah', 'Ama\nMensah', 'see shop.example', 'ama@example.test', 'Call 024 123 4567', 'https://x']) {
    assert.throws(() => parseInviterName(value), code(400, 'invalid_inviter_name'), String(value));
  }
});

test('the invited person sees who invited them and what tells the organization apart', async () => {
  const f = await fixture(); try {
    const named = await f.organizations.invite(f.owner.id, f.org.id, f.person.id, 'member', f.owner.auth, 'Ama Mensah');
    const page = await f.links.get(f.person.id, f.person.auth, named.id);
    assert.deepEqual(page.invitation.inviter, { name: 'Ama Mensah', role: 'owner' });
    assert.equal(page.invitation.organization.organizationType, 'cooperative'); assert.equal(page.invitation.organization.typeStatus, 'self_described');
    assert(Math.abs(Date.parse(page.invitation.organization.createdAt) - Date.now()) < 60_000);
    assert.equal(page.invitation.sameNameAsYours, false); assert.equal(page.invitation.reported, false);
    // Case and spacing do not hide a second organization with the same name.
    const own = await f.organizations.create(f.person.id, 'EXAMPLE cooperative', f.person.auth);
    assert.equal((await f.links.get(f.person.id, f.person.auth, named.id)).invitation.sameNameAsYours, true);
    const listed = await f.organizations.list(f.person.id, f.person.auth);
    assert.equal(listed.invitations[0]!.inviterName, 'Ama Mensah'); assert.equal(listed.invitations[0]!.organization.organizationType, 'cooperative');
    const context = listed.contexts[1] as { id: string; createdAt: string; organizationType: string | null };
    assert.equal(context.id, own.id); assert.equal(context.organizationType, null); assert(Date.parse(context.createdAt) > 0);
    const byEmail = await f.email.create(f.owner.id, f.org.id, { email: 'second@example.test', role: 'member', inviterName: 'Ama' }, f.owner.auth);
    const second = await f.signIn('second@example.test');
    assert.equal((await f.links.get(second.id, second.auth, byEmail.id)).invitation.inviter.name, 'Ama');
    await assert.rejects(f.email.create(f.owner.id, f.org.id, { email: 'third@example.test', role: 'member', inviterName: 'a@b.test' }, f.owner.auth), code(400, 'invalid_inviter_name'));
    // The names go with the addresses, 30 days after the invitation ends.
    await f.pool.query("UPDATE organization_invitations SET created_at=now()-interval '40 days',expires_at=now()-interval '31 days'");
    await removeOldAddresses(f.pool);
    assert.equal((await f.links.get(f.person.id, f.person.auth, named.id)).invitation.inviter.name, null);
    assert.equal((await f.links.get(second.id, second.auth, byEmail.id)).invitation.inviter.name, 'Ama');
  } finally { await f.close(); }
});

test('only the invited person reports; it declines the invitation and the organization is not told', async () => {
  const f = await fixture(); try {
    const invite = await f.email.create(f.owner.id, f.org.id, { email: 'person@example.test', role: 'member', inviterName: 'Your bank' }, f.owner.auth);
    const stranger = await f.signIn('stranger@example.test');
    for (const who of [stranger, f.owner]) await assert.rejects(f.links.report(who.id, who.auth, invite.id, { reason: 'unwanted' }), code(404, 'invitation_not_found'));
    for (const body of [null, {}, { reason: 'other' }, { reason: 'unwanted', note: 'x' }]) {
      await assert.rejects(f.links.report(f.person.id, f.person.auth, invite.id, body), code(400, 'invalid_invitation_report'));
    }
    const first = await f.links.report(f.person.id, f.person.auth, invite.id, { reason: 'impersonation' });
    assert.deepEqual([first.declined, first.changed], [true, true]);
    const again = await f.links.report(f.person.id, f.person.auth, invite.id, { reason: 'harmful' });
    assert.deepEqual([again.declined, again.changed], [false, false]);
    const page = await f.links.get(f.person.id, f.person.auth, invite.id);
    assert.equal(page.invitation.status, 'declined'); assert.equal(page.invitation.reported, true); assert.equal(page.canRespond, false);
    // Nothing the organization can read mentions the report or who declined.
    const seen = JSON.stringify([await f.email.list(f.owner.id, f.org.id, {}, f.owner.auth),
      (await f.pool.query('SELECT action FROM organization_events')).rows]);
    assert(!/report/i.test(seen)); assert(seen.includes('"declined"'));
    // An accepted invitation can still be reported, and the membership stays.
    const member = await f.organizations.invite(f.owner.id, f.org.id, stranger.id, 'member', f.owner.auth);
    await f.links.respond(stranger.id, stranger.auth, member.id, { decision: 'accept' });
    assert.equal((await f.links.report(stranger.id, stranger.auth, member.id, { reason: 'unwanted' })).declined, false);
    assert.equal((await f.organizations.activeMemberships(stranger.id)).length, 1);
    const data = await new AccountExportStore(f.pool).export(f.person.id, f.person.auth);
    assert.deepEqual(data.invitationsReported.map(item => [item.invitationId, item.reason]), [[invite.id, 'impersonation']]);
    assert.deepEqual((await new AccountExportStore(f.pool).export(f.owner.id, f.owner.auth)).namesGivenOnInvitations, ['Your bank']);
  } finally { await f.close(); }
});

test('operators read the queue; an identity operator closes a report once, with a reference', async () => {
  const f = await fixture(); try {
    const invite = await f.organizations.invite(f.owner.id, f.org.id, f.person.id, 'member', f.owner.auth, 'Ama Mensah');
    await f.links.report(f.person.id, f.person.auth, invite.id, { reason: 'unknown_sender' });
    await assert.rejects(f.reports.list(f.person.id, {}), code(403, 'operator_access_denied'));
    await assert.rejects(f.reports.list(f.reader, { status: 'all' }), code(400, 'invalid_report_query'));
    const queue = await f.reports.list(f.reader, {});
    assert.equal(queue.canManage, false); assert.equal(queue.reports.length, 1);
    const report = queue.reports[0]!;
    assert.deepEqual(report.inviter, { personId: f.owner.id, name: 'Ama Mensah', status: 'active', reports: 1 });
    assert.equal(report.organization.name, 'Example  Cooperative'); assert.equal(report.reporterPersonId, f.person.id);
    const decision = { outcome: 'action_taken', reference: 'ticket:rep-1' };
    await assert.rejects(f.reports.close(f.reader, report.id, decision), code(403, 'operator_access_denied'));
    await assert.rejects(f.reports.close(f.operator, report.id, { ...decision, outcome: 'open' }), code(400, 'invalid_report_decision'));
    await assert.rejects(f.reports.close(f.operator, randomUUID(), decision), code(404, 'invitation_report_not_found'));
    await manageOperatorRole(f.pool, f.owner.id, 'grant', 'identity_operator', 'report-inviter-fixture');
    await assert.rejects(f.reports.close(f.owner.id, report.id, decision), code(403, 'own_report_decision_forbidden'));
    assert.equal((await f.reports.close(f.operator, report.id, decision)).changed, true);
    assert.equal((await f.reports.close(f.operator, report.id, decision)).changed, false);
    await assert.rejects(f.reports.close(f.operator, report.id, { ...decision, outcome: 'no_action' }), code(409, 'invitation_report_closed'));
    assert.equal((await f.reports.list(f.operator, {})).reports.length, 0);
    assert.equal((await f.reports.list(f.operator, { status: 'closed' })).reports[0]!.status, 'action_taken');
    const audit = await f.pool.query("SELECT action,target_type,target_id FROM operator_audit_events WHERE reference='ticket:rep-1'");
    assert.deepEqual(audit.rows, [{ action: 'invitation_report.action_taken', target_type: 'invitation_report', target_id: report.id }]);
    // Closing changes no person: suspending the inviter is a separate, deliberate action.
    assert.equal((await f.pool.query('SELECT status FROM persons WHERE id=$1', [f.owner.id])).rows[0].status, 'active');
  } finally { await f.close(); }
});
