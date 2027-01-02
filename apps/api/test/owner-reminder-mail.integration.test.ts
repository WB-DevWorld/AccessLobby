import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AccountExportStore } from '../src/account-export.js';
import { PostgresIdentityStore } from '../src/identity.js';
import type { MailMessage, MailOutcome } from '../src/mail-sender.js';
import { mailTick } from '../src/mail-worker.js';
import { OperatorStore } from '../src/operators.js';
import { OrganizationStore, type OrganizationRole } from '../src/organizations.js';
import { OwnerFreezeScheduler } from '../src/organization-owners.js';
import { recordStanding } from '../src/organization-suspension.js';
import { ownerReminderMail } from '../src/owner-reminder-mail.js';
import { PersonEmailLookupStore } from '../src/person-email-lookup.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000), webOrigin = 'https://web.example.test';

async function fixture() {
  const f = await openIsolatedDatabase(), { pool } = f, identities = new PostgresIdentityStore(pool), organizations = new OrganizationStore(pool);
  const lookup = new PersonEmailLookupStore(pool, new OperatorStore(pool));
  const sign = async () => {
    const auth = { issuer: 'https://owners.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), authTime: now(), expiresAt: now() + 900, verifiedEmail: `${randomUUID()}@people.example.test` };
    return { id: (await identities.resolve(auth)).id, auth };
  };
  const owner = await sign(), company = (await organizations.create(owner.id, 'Ama Foods', owner.auth)).id;
  const join = async (role: OrganizationRole) => { const person = await sign();
    await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,$3,'active')", [company, person.id, role]); return person; };
  const sent: MailMessage[] = [];
  const tick = (outcome: MailOutcome = 'sent') => mailTick({ pool, webOrigin, hourlyLimit: 60, send: async message => { sent.push(message); return outcome; } });
  const due = (column: 'owners_due_at' | 'managers_due_at', days: number) => pool.query(`UPDATE organizations SET ${column}=clock_timestamp()+make_interval(hours=>$2) WHERE id=$1`, [company, days * 24 - 1]);
  /** As if everything sent so far went out two days ago. */
  const later = () => pool.query("UPDATE organization_owner_reminders SET sent_at=sent_at-interval '2 days'");
  const addresses = async () => (await pool.query<{ person_id: string }>('SELECT person_id FROM organization_owner_addresses')).rows.map(row => row.person_id);
  return { ...f, organizations, lookup, owner, company, join, sent, tick, due, later, addresses };
}

test('OWN-007: an address is kept only for an owner, follows a new one, is in the download, and goes with the role', async () => {
  const f = await fixture(); try {
    const member = await f.join('member');
    await f.lookup.record(member.id, member.auth); await f.lookup.record(f.owner.id, f.owner.auth);
    assert.deepEqual(await f.addresses(), [f.owner.id]);
    // Somebody who signed in before they became owner.
    await f.organizations.changeRole(f.owner.id, f.company, member.id, 'owner', f.owner.auth);
    await f.lookup.record(member.id, member.auth);
    assert.deepEqual((await f.addresses()).sort(), [f.owner.id, member.id].sort());
    const moved = `${randomUUID()}@people.example.test`;
    await f.pool.query('UPDATE organization_owner_addresses SET failed_at=now() WHERE person_id=$1', [member.id]);
    await f.lookup.record(member.id, { ...member.auth, verifiedEmail: moved });
    assert.deepEqual((await f.pool.query('SELECT email,failed_at FROM organization_owner_addresses WHERE person_id=$1', [member.id])).rows, [{ email: moved, failed_at: null }]);
    assert.equal((await new AccountExportStore(f.pool).export(member.id, member.auth)).emailsAboutOwnedOrganizations?.address, moved);
    await f.organizations.changeRole(f.owner.id, f.company, member.id, 'member', f.owner.auth);
    await f.tick();
    assert.deepEqual(await f.addresses(), [f.owner.id]);
  } finally { await f.close(); }
});

test('OWN-007: several emails before the freeze, each once, then one when it is frozen, and none after a second owner', async () => {
  const f = await fixture(); try {
    await f.lookup.record(f.owner.id, f.owner.auth);
    await f.tick(); assert.equal(f.sent.length, 0, 'nothing on the first day: the page says it');
    for (const days of [60, 30, 14, 7, 1]) {
      await f.due('owners_due_at', days);
      assert.equal((await f.tick()).ownerReminder, true, `${days} days`);
      await f.later(); assert.equal((await f.tick()).ownerReminder, undefined, 'never twice');
    }
    assert.equal(f.sent.length, 5);
    assert.equal(f.sent[0]!.to, f.owner.auth.verifiedEmail);
    assert.match(f.sent[0]!.subject, /^Ama Foods needs a second owner by /);
    assert.match(f.sent[0]!.text, /the organization is frozen that day/);
    assert.match(f.sent[0]!.text, /does not make anyone a legal owner or cofounder/);
    assert.ok(f.sent[0]!.text.includes(`${webOrigin}/organizations/${f.company}`));
    await f.pool.query("UPDATE organizations SET owners_due_at=now()-interval '1 minute' WHERE id=$1", [f.company]);
    await f.tick(); assert.equal(f.sent.length, 5, 'not frozen yet, so nobody is told that it is');
    await new OwnerFreezeScheduler(f.pool).runOnce();
    await f.tick(); await f.later(); await f.tick();
    assert.equal(f.sent.length, 6); assert.equal(f.sent[5]!.subject, 'Ama Foods is frozen until it has a second owner');
    await f.join('owner'); await f.tick(); assert.equal(f.sent.length, 6);
  } finally { await f.close(); }
});

test('OWN-007: both rules in one email, the nearer date first; a late start sends one email, not a pile', async () => {
  const f = await fixture(); try {
    await f.lookup.record(f.owner.id, f.owner.auth);
    await f.join('member'); await f.join('member');
    await f.due('owners_due_at', 10); await f.due('managers_due_at', 5);
    await f.tick(); await f.tick();
    assert.equal(f.sent.length, 1);
    const { text } = f.sent[0]!, managers = text.indexOf('2 more administrators, by'), owners = text.indexOf('A second owner, by');
    assert.ok(managers > 0 && owners > managers, text);
    // Only administrators missing, and the date has passed.
    await f.join('owner'); await f.pool.query("UPDATE organizations SET managers_due_at=now()-interval '1 hour' WHERE id=$1", [f.company]);
    await f.later(); await f.tick();
    assert.equal(f.sent[1]!.subject, 'Ama Foods cannot add apps until it has enough administrators');
    assert.match(f.sent[1]!.text, /One more administrator\. Until then/);
    assert.doesNotMatch(f.sent[1]!.text, /frozen/);
  } finally { await f.close(); }
});

test('OWN-007: no reminder while an operator has suspended the organization; failures wait, and a refused address stops', async () => {
  const f = await fixture(); try {
    await f.lookup.record(f.owner.id, f.owner.auth); await f.due('owners_due_at', 7);
    const db = await f.pool.connect();
    try { await recordStanding(db, { organizationId: f.company, version: '1', status: 'suspended', reason: 'other', reference: 'TEST-1', changedBy: f.owner.id }); } finally { db.release(); }
    await f.pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [f.company]);
    await f.tick(); assert.equal(f.sent.length, 0);
    const again = await f.pool.connect();
    try { await recordStanding(again, { organizationId: f.company, version: '2', status: 'active', reason: null, reference: 'TEST-2', changedBy: f.owner.id }); } finally { again.release(); }
    await f.pool.query("UPDATE organizations SET status='active' WHERE id=$1", [f.company]);
    const ready = () => f.pool.query('UPDATE organization_owner_addresses SET try_after=clock_timestamp()');
    assert.equal((await f.tick('unavailable')).state, 'mail_unavailable');
    await ready(); assert.equal((await f.tick('retry')).outcome, 'retry');
    assert.equal((await f.tick()).ownerReminder, undefined, 'it waits before the next try');
    await ready(); assert.equal((await f.tick('refused')).outcome, 'failed');
    await ready(); await f.tick(); assert.equal(f.sent.length, 3, 'a refused address gets nothing more');
  } finally { await f.close(); }
});

test('OWN-007: a name with a link or an address in it never travels in our email', () => {
  const mail = ownerReminderMail({ organizationId: randomUUID(), organizationName: 'Win at www.prize.example', email: 'a@people.example.test', frozen: false,
    secondOwner: { owners: 1, dueAt: new Date('2099-01-20T00:00:00Z') }, managers: null }, webOrigin);
  assert.equal(mail.subject, 'Your organization needs a second owner by 20 January 2099');
  assert.doesNotMatch(mail.text + mail.html, /prize/);
});
