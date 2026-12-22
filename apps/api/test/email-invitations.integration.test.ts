import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { AccountExportStore } from '../src/account-export.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { EmailInvitationStore, emailInvitationLimits, invitationEmail } from '../src/email-invitations.js';
import { InvitationLinksStore } from '../src/invitation-links.js';
import { mailTick, perAddressPerDay } from '../src/mail-worker.js';
import type { MailMessage, MailOutcome } from '../src/mail-sender.js';
import { OrganizationError, OrganizationStore } from '../src/organizations.js';
import { PostgresIdentityStore } from '../src/identity.js';

const code = (status: number, value: string) => (error: unknown) =>
  error instanceof OrganizationError && error.status === status && error.code === value;
const issuer = 'https://iam.email-invitation.example.test/realms/private';

async function fixture() {
  const db = await openIsolatedDatabase();
  const identities = new PostgresIdentityStore(db.pool), organizations = new OrganizationStore(db.pool);
  /** A real first sign-in: the person row is created from the subject, as for a new account. */
  const signIn = async (email?: string) => {
    const auth: AuthenticatedSubject = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(),
      issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 300, ...(email ? { verifiedEmail: email } : {}) };
    return { id: (await identities.resolve(auth)).id, auth };
  };
  const owner = await signIn('owner@example.test');
  const org = await organizations.create(owner.id, 'Example cooperative', owner.auth);
  const outbox: MailMessage[] = [];
  const tick = (outcome: MailOutcome = 'sent', hourlyLimit = 60) => mailTick({ pool: db.pool, webOrigin: 'https://web.example.test', hourlyLimit,
    send: async message => { outbox.push(message); return outcome; } });
  const due = () => db.pool.query("UPDATE organization_email_invitations SET delivery_after=clock_timestamp()-interval '1 second'");
  return { ...db, signIn, owner, org, organizations, outbox, tick, due, invitations: new EmailInvitationStore(organizations),
    links: new InvitationLinksStore(db.pool) };
}

test('an address is one plain lower-case recipient', () => {
  assert.equal(invitationEmail('  Ada.Lovelace+x@Example.TEST '), 'ada.lovelace+x@example.test');
  for (const value of [undefined, 1, '', 'ada', 'ada@localhost', 'a@b.test,c@d.test', 'a@b.test\r\nBcc: c@d.test', 'A <a@b.test>', '"a b"@c.test',
    'a..b@c.test', '.a@c.test', 'a@-c.test', 'a@c.test.', 'ä@c.test', `${'a'.repeat(65)}@c.test`, `a@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.${'e'.repeat(63)}.test`]) {
    assert.equal(invitationEmail(value), null, String(value));
  }
});

test('someone without an account signs up, proves the address and accepts; nobody else can', async () => {
  const f = await fixture(); try {
    await f.tick();
    const invite = await f.invitations.create(f.owner.id, f.org.id, { email: 'New.Person@example.test', role: 'member' }, f.owner.auth);
    assert.equal(invite.delivery, 'queued');
    assert(Math.abs(Date.parse(invite.expiresAt) - Date.now() - 7 * 86400000) < 5000);
    assert.deepEqual(await f.tick(), { state: 'ready', invitationId: invite.id, outcome: 'sent' });
    assert.equal(f.outbox.length, 1); assert.equal(f.outbox[0]!.to, 'new.person@example.test');
    assert(f.outbox[0]!.text.includes(`https://web.example.test/invitations/${invite.id}`));
    assert.deepEqual(await f.tick(), { state: 'ready' }, 'sent once');

    // Another account, and the right account before its address is verified, learn nothing.
    for (const email of ['other@example.test', undefined]) {
      const stranger = await f.signIn(email);
      await assert.rejects(f.links.get(stranger.id, stranger.auth, invite.id), code(404, 'invitation_not_found'));
      await assert.rejects(f.links.respond(stranger.id, stranger.auth, invite.id, { decision: 'accept' }), code(404, 'invitation_not_found'));
      assert.deepEqual((await f.organizations.list(stranger.id, stranger.auth)).invitations, []);
    }
    const person = await f.signIn('new.person@example.test');
    assert.deepEqual((await f.organizations.list(person.id, person.auth)).invitations.map(row => row.id), [invite.id]);
    const page = await f.links.get(person.id, person.auth, invite.id);
    assert.equal(page.canRespond, true); assert.equal(page.invitation.organizationName, 'Example cooperative');
    assert.deepEqual(await f.links.respond(person.id, person.auth, invite.id, { decision: 'accept' }), { organizationId: f.org.id, accepted: true });
    assert.deepEqual((await f.organizations.activeMemberships(person.id)).map(row => [row.id, row.role]), [[f.org.id, 'member']]);
    await assert.rejects(f.links.respond(person.id, person.auth, invite.id, { decision: 'accept' }), code(404, 'invitation_not_found'));
    // The person who answered keeps it after changing address; a later holder of the address does not get it.
    const moved = { ...person.auth, verifiedEmail: 'moved@example.test' };
    assert.equal((await f.links.get(person.id, moved, invite.id)).invitation.status, 'accepted');
    const later = await f.signIn('new.person@example.test');
    await assert.rejects(f.links.get(later.id, later.auth, invite.id), code(404, 'invitation_not_found'));

    const listed = (await f.invitations.list(f.owner.id, f.org.id, {}, f.owner.auth)).invitations[0]!;
    assert.equal(listed.status, 'accepted'); assert.equal(listed.memberPersonId, person.id); assert.equal(listed.canRevoke, false);
    const received = (await new AccountExportStore(f.pool).export(person.id, person.auth)).invitationsReceived;
    assert.equal(received[0]!.invitationId, invite.id); assert.equal(received[0]!.sentToEmail, 'new.person@example.test');
    const events = await f.pool.query('SELECT action,target_person_id FROM organization_events ORDER BY id');
    assert.deepEqual(events.rows.slice(-2), [{ action: 'invitation.created', target_person_id: null }, { action: 'invitation.accepted', target_person_id: person.id }]);
  } finally { await f.close(); }
});

test('the inviter gets the same answer whether or not the address has an account or a membership', async () => {
  const f = await fixture(); try {
    const existing = await f.signIn('existing@example.test');
    const byId = await f.organizations.invite(f.owner.id, f.org.id, existing.id, 'member', f.owner.auth);
    await f.links.respond(existing.id, existing.auth, byId.id, { decision: 'accept' });
    // Everything except what differs between any two invitations.
    const own = { id: null, email: null, createdAt: null, expiresAt: null };
    const shape = async (email: string) =>
      ({ ...await f.invitations.create(f.owner.id, f.org.id, { email, role: 'member' }, f.owner.auth), ...own });
    assert.deepEqual(await shape('existing@example.test'), await shape('nobody@example.test'));
    const rows = (await f.invitations.list(f.owner.id, f.org.id, {}, f.owner.auth)).invitations.map(row => ({ ...row, ...own }));
    assert.deepEqual(rows[0], rows[1]);
    // The member is not asked again, and opening the link says so.
    assert.deepEqual((await f.organizations.list(existing.id, existing.auth)).invitations, []);
    const id = (await f.invitations.list(f.owner.id, f.org.id, {}, f.owner.auth)).invitations.find(row => row.email === 'existing@example.test')!.id;
    assert.equal((await f.links.get(existing.id, existing.auth, id)).canRespond, false);
    await assert.rejects(f.links.respond(existing.id, existing.auth, id, { decision: 'accept' }), code(409, 'already_a_member'));
    // A refusal never names the account behind the address.
    const refuser = await f.signIn('nobody@example.test');
    const other = (await f.invitations.list(f.owner.id, f.org.id, { status: 'pending' }, f.owner.auth)).invitations.find(row => row.email === 'nobody@example.test')!;
    await f.links.respond(refuser.id, refuser.auth, other.id, { decision: 'decline' });
    const declined = (await f.invitations.list(f.owner.id, f.org.id, { status: 'declined' }, f.owner.auth)).invitations;
    assert.equal(declined.length, 1); assert(!JSON.stringify(declined).includes(refuser.id));
  } finally { await f.close(); }
});

test('only current managers invite, within their role; withdrawal, expiry and lost authority end an invitation', async () => {
  const f = await fixture(); try {
    await f.tick();
    const admin = await f.signIn('admin@example.test'), member = await f.signIn('member@example.test'), outsider = await f.signIn('outsider@example.test');
    for (const [who, role] of [[admin, 'administrator'], [member, 'member']] as const) {
      const invite = await f.organizations.invite(f.owner.id, f.org.id, who.id, role, f.owner.auth);
      await f.links.respond(who.id, who.auth, invite.id, { decision: 'accept' });
    }
    const create = (who: typeof admin, email: string, role = 'member') => f.invitations.create(who.id, f.org.id, { email, role }, who.auth);
    await assert.rejects(create(member, 'x@example.test'), code(403, 'membership_permission_denied'));
    await assert.rejects(f.invitations.list(member.id, f.org.id, {}, member.auth), code(403, 'membership_permission_denied'));
    await assert.rejects(create(outsider, 'x@example.test'), code(404, 'organization_not_found'));
    await assert.rejects(create(admin, 'x@example.test', 'administrator'), code(403, 'membership_permission_denied'));
    await assert.rejects(create(f.owner, 'x@example.test', 'owner'), code(400, 'invalid_email_invitation'));
    await assert.rejects(create(f.owner, 'Owner@example.test'), code(400, 'cannot_invite_self'));
    await assert.rejects(f.invitations.create(f.owner.id, f.org.id, { email: 'x@example.test', role: 'member' }), code(401, 'session_ended'));

    const guest = await f.signIn('guest@example.test');
    const first = await create(f.owner, 'guest@example.test', 'administrator');
    await assert.rejects(create(admin, 'guest@example.test'), code(409, 'email_invitation_pending'));
    await assert.rejects(f.invitations.revoke(admin.id, f.org.id, first.id, admin.auth), code(403, 'membership_permission_denied'));
    assert.deepEqual(await f.invitations.revoke(f.owner.id, f.org.id, first.id, f.owner.auth), { revoked: true });
    assert.equal((await f.links.get(guest.id, guest.auth, first.id)).invitation.status, 'revoked');
    await assert.rejects(f.links.respond(guest.id, guest.auth, first.id, { decision: 'accept' }), code(404, 'invitation_not_found'));
    assert.deepEqual(await f.tick(), { state: 'ready' }, 'a withdrawn invitation is not emailed'); assert.equal(f.outbox.length, 0);

    const second = await create(admin, 'guest@example.test');
    await f.pool.query("UPDATE organization_email_invitations SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [second.id]);
    assert.equal((await f.links.get(guest.id, guest.auth, second.id)).invitation.status, 'expired');
    await assert.rejects(f.links.respond(guest.id, guest.auth, second.id, { decision: 'accept' }), code(404, 'invitation_not_found'));
    assert.equal((await f.invitations.list(f.owner.id, f.org.id, { status: 'expired' }, f.owner.auth)).invitations[0]!.id, second.id);

    const third = await create(admin, 'guest@example.test');
    await f.organizations.changeRole(f.owner.id, f.org.id, admin.id, 'member', f.owner.auth);
    assert.equal((await f.links.get(guest.id, guest.auth, third.id)).invitation.status, 'revoked');
    assert.deepEqual((await f.organizations.list(guest.id, guest.auth)).invitations, []);

    const fourth = await create(f.owner, 'guest@example.test');
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.owner.id]);
    assert.equal((await f.links.get(guest.id, guest.auth, fourth.id)).invitation.status, 'unavailable');
    assert.deepEqual(await f.tick(), { state: 'ready' }, 'a suspended inviter sends no email');
  } finally { await f.close(); }
});

test('limits hold for the organization and the inviter, also when requests arrive together', async () => {
  const f = await fixture(); try {
    const fill = (count: number, age: string, status: string, org = f.org.id) => f.pool.query(`INSERT INTO organization_email_invitations
      (id,organization_id,email,role,invited_by,status,created_at,expires_at,decided_at,delivery)
      SELECT gen_random_uuid(),$1,'p'||gen_random_uuid()||'@example.test','member',$2,$3,clock_timestamp()-$4::interval,
        clock_timestamp()+interval '3 days',CASE WHEN $3='pending' THEN NULL ELSE clock_timestamp() END,'not_sent' FROM generate_series(1,$5)`,
    [org, f.owner.id, status, age, count]);
    const create = (email: string, org = f.org.id) => f.invitations.create(f.owner.id, org, { email, role: 'member' }, f.owner.auth);
    await fill(emailInvitationLimits.createdPerOrganizationPerDay - 2, '1 hour', 'revoked');
    const together = await Promise.allSettled(['a', 'b', 'c', 'd'].map(name => create(`${name}@example.test`)));
    assert.equal(together.filter(result => result.status === 'fulfilled').length, 2);
    for (const result of together) if (result.status === 'rejected') assert(code(429, 'daily_invitation_limit')(result.reason));
    const second = await f.organizations.create(f.owner.id, 'Second organization', f.owner.auth);
    await assert.rejects(create('e@example.test', second.id), code(429, 'daily_invitation_limit'), 'a new organization is not a way round it');
    await f.pool.query("UPDATE organization_email_invitations SET created_at=created_at-interval '2 days'");
    await fill(emailInvitationLimits.pendingPerOrganization - 2, '2 days', 'pending');
    await assert.rejects(create('f@example.test'), code(429, 'pending_invitation_limit'));
    const page = await f.invitations.list(f.owner.id, f.org.id, { status: 'pending' }, f.owner.auth);
    assert.equal(page.invitations.length, 25);
    const next = await f.invitations.list(f.owner.id, f.org.id, { status: 'pending', after: page.nextCursor }, f.owner.auth);
    assert.equal(new Set([...page.invitations, ...next.invitations].map(row => row.id)).size, 50);
  } finally { await f.close(); }
});

test('the mail worker sends once, retries passing problems, stops at refusals and holds back floods', async () => {
  const f = await fixture(); try {
    const create = (email: string) => f.invitations.create(f.owner.id, f.org.id, { email, role: 'member' }, f.owner.auth);
    const delivery = async (id: string) => (await f.pool.query('SELECT delivery,delivery_attempts FROM organization_email_invitations WHERE id=$1', [id])).rows[0];
    // No mail account: the page says so, and turning email on later does not send old invitations.
    assert.equal((await mailTick({ pool: f.pool, webOrigin: 'https://web.example.test', send: null, hourlyLimit: 60 })).state, 'not_set_up');
    const before = await create('before@example.test');
    assert.equal(before.delivery, 'not_sent');
    assert.equal((await f.invitations.list(f.owner.id, f.org.id, {}, f.owner.auth)).emailDelivery, 'off');
    assert.deepEqual(await f.tick(), { state: 'ready' });
    assert.equal((await f.invitations.list(f.owner.id, f.org.id, {}, f.owner.auth)).emailDelivery, 'on');

    const retried = await create('retry@example.test');
    for (let attempt = 1; attempt <= 5; attempt++) {
      assert.equal((await f.tick('retry')).outcome, attempt < 5 ? 'retry' : 'failed');
      assert.deepEqual(await f.tick(), { state: 'ready' }, 'waits before trying again'); await f.due();
    }
    assert.deepEqual(await delivery(retried.id), { delivery: 'failed', delivery_attempts: 5 });

    const refused = await create('refused@example.test');
    assert.equal((await f.tick('refused')).outcome, 'failed'); assert.equal((await delivery(refused.id)).delivery, 'failed');

    const waiting = await create('waiting@example.test');
    for (let i = 0; i < 7; i++) { assert.deepEqual(await f.tick('unavailable'), { state: 'mail_unavailable' }); await f.due(); }
    assert.deepEqual(await delivery(waiting.id), { delivery: 'queued', delivery_attempts: 0 }, 'an outage costs no attempt');
    assert.deepEqual(await f.tick('sent', 1), { state: 'ready', invitationId: waiting.id, outcome: 'sent' });
    await create('next@example.test');
    assert.deepEqual(await f.tick('sent', 1), { state: 'limited' });

    // Many organizations cannot flood one address.
    f.outbox.length = 0;
    for (let i = 0; i < perAddressPerDay + 2; i++) {
      const org = await f.organizations.create(f.owner.id, `Organization ${i}`, f.owner.auth);
      await f.invitations.create(f.owner.id, org.id, { email: 'target@example.test', role: 'member' }, f.owner.auth);
    }
    for (let i = 0; i < 12; i++) await f.tick();
    assert.equal(f.outbox.filter(message => message.to === 'target@example.test').length, perAddressPerDay);
    // Two workers during a deploy never send the same invitation twice.
    f.outbox.length = 0;
    const pair = await create('pair@example.test');
    await Promise.all([f.tick(), f.tick(), f.tick()]);
    assert.equal(f.outbox.filter(message => message.messageId.includes(pair.id)).length, 1);
  } finally { await f.close(); }
});

test('an address is removed 30 days after the invitation ends, and the record stays', async () => {
  const f = await fixture(); try {
    const create = (email: string) => f.invitations.create(f.owner.id, f.org.id, { email, role: 'member' }, f.owner.auth);
    const [old, recent, expired] = [await create('old@example.test'), await create('recent@example.test'), await create('expired@example.test')];
    for (const row of [old, recent]) await f.invitations.revoke(f.owner.id, f.org.id, row.id, f.owner.auth);
    await f.pool.query("UPDATE organization_email_invitations SET decided_at=clock_timestamp()-interval '31 days' WHERE id=$1", [old.id]);
    await f.pool.query("UPDATE organization_email_invitations SET expires_at=clock_timestamp()-interval '31 days' WHERE id=$1", [expired.id]);
    await f.tick();
    const rows = new Map((await f.invitations.list(f.owner.id, f.org.id, {}, f.owner.auth)).invitations.map(row => [row.id, row]));
    assert.equal(rows.get(old.id)!.email, null); assert.equal(rows.get(expired.id)!.email, null);
    assert.equal(rows.get(recent.id)!.email, 'recent@example.test'); assert.equal(rows.size, 3);
  } finally { await f.close(); }
});
