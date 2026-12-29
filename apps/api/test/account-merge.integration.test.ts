import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { AuthenticatedSubject } from '../src/auth.js';
import { AccountMergeScheduler, AccountMergeStore, closedByOpenMerge, maskedEmail, OrganizationMergeStore } from '../src/account-merge.js';
import { mergeMail } from '../src/account-merge-mail.js';
import { AccountExportStore } from '../src/account-export.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { mailTick } from '../src/mail-worker.js';
import type { MailMessage, MailOutcome } from '../src/mail-sender.js';
import { OperatorStore } from '../src/operators.js';
import { PersonControlStore } from '../src/person-controls.js';
import { applyRestoreRecord, parseRestoreRecord, takeRestoreRecord } from '../src/restore-record.js';
import { OwnerRequestStore } from '../src/owner-requests.js';
import { companyAccessFixture } from './company-access-fixture.js';

const now = () => Math.floor(Date.now() / 1000), day = 86_400_000;
const refusal = (code: string) => (error: unknown) => (error as { code?: string }).code === code || assert.fail(`expected ${code}, got ${String((error as { code?: string }).code ?? error)}`);
const signIn = { companySignIn: false };

async function fixture() {
  const f = await companyAccessFixture(), { pool } = f;
  const issuer = 'https://merge.fixture.invalid/realms/owned', identities = new PostgresIdentityStore(pool);
  /** A fresh sign-in, one second on when the account's earlier sign-ins ended. */
  const sign = (subject: string, email: string | undefined, ageSeconds = 0): AuthenticatedSubject => ({ issuer, subject, client: 'accesslobby-web', sid: randomUUID(),
    issuedAt: now() + 2, authTime: now() + 2 - ageSeconds, expiresAt: now() + 900, ...(email ? { verifiedEmail: email } : {}) });
  const account = async (email: string) => { const subject = randomUUID(); const actor = sign(subject, email); return { id: (await identities.resolve(actor)).id, email, actor, again: () => sign(subject, email) }; };
  const work = await account('ama.work@example.test'), home = await account('ama.home@example.test');
  await pool.query("UPDATE mail_worker_status SET state='ready',seen_at=now()");
  const merges = new AccountMergeStore(pool, true), owners = new OrganizationMergeStore(f.organizations), scheduler = new AccountMergeScheduler(pool);
  const sent: MailMessage[] = []; let outcome: MailOutcome = 'sent';
  const mail = async () => { let tick; do tick = await mailTick({ pool, webOrigin: 'https://accesslobby.example.test', send: async message => { if (outcome === 'sent') sent.push(message); return outcome; }, hourlyLimit: 100 });
    while (tick.mergeMailId && tick.outcome !== 'retry'); };
  /** Move a merge into the past, as if the days had gone by. */
  const age = async (days: number) => {
    await pool.query(`UPDATE account_merges SET created_at=created_at-make_interval(days=>$1),proof_ends_at=proof_ends_at-make_interval(days=>$1),confirmed_at=confirmed_at-make_interval(days=>$1),
      wait_ends_at=wait_ends_at-make_interval(days=>$1),merged_at=merged_at-make_interval(days=>$1),undo_until=undo_until-make_interval(days=>$1) WHERE ended_at IS NULL`, [days]);
  };
  const join = async (first = work, second = home) => { const { code } = await merges.start(first.id, first.actor, signIn); return (await merges.join(second.id, second.actor, { code, ...signIn })).merge!; };
  /** Both proofs and the confirmation: `closing` closes. */
  const confirm = async (closing = work, staying = home) => {
    const joined = await join(closing, staying) as any;
    await merges.confirm(staying.id, staying.actor, { mergeId: joined.id, close: 'other', acceptedApps: joined.closeOther.apps.map((app: any) => app.clientId) });
    return joined.id as string;
  };
  const complete = async (closing = work, staying = home) => {
    const id = await confirm(closing, staying); await mail();
    await pool.query("UPDATE account_merges SET wait_ends_at=now()-interval '1 second' WHERE id=$1", [id]);
    const result = await scheduler.runOnce();
    assert.equal(result.failed, 0);
    return { id, result };
  };
  const member = (organizationId: string, personId: string, role: string) => pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,$3,'active')`, [organizationId, personId, role]);
  const roleOf = async (organizationId: string, personId: string) => (await pool.query("SELECT role FROM organization_memberships WHERE organization_id=$1 AND person_id=$2 AND status='active'", [organizationId, personId])).rows[0]?.role ?? null;
  const access = async (organizationId: string, personId: string) => (await pool.query(`SELECT a.capability,a.source_kind,a.expires_at::text FROM organization_assignments a JOIN organization_membership_periods t ON t.id=a.term_id
    WHERE a.organization_id=$1 AND t.person_id=$2 AND a.ended_at IS NULL ORDER BY 1,2`, [organizationId, personId])).rows;
  const status = async (id: string) => (await pool.query('SELECT status,end_reason,first_email,second_email FROM account_merges WHERE id=$1', [id])).rows[0];
  return { ...f, identities, work, home, account, merges, owners, scheduler, mail, sent, setOutcome: (value: MailOutcome) => { outcome = value; }, age, join, confirm, complete, member, roleOf, access, status, sign };
}

test('both accounts prove themselves in one sitting; nothing else joins them', async () => {
  const f = await fixture(); try {
    const { merges, work, home, pool } = f;
    // Closed while the switch is off, or while email does not work.
    await assert.rejects(new AccountMergeStore(pool, false).start(work.id, work.actor, signIn), refusal('account_merge_not_available'));
    await pool.query("UPDATE mail_worker_status SET state='not_set_up'");
    await assert.rejects(merges.start(work.id, work.actor, signIn), refusal('account_merge_not_available'));
    await pool.query("UPDATE mail_worker_status SET state='ready',seen_at=now()-interval '1 hour'");
    assert.equal((await merges.status(work.id, work.actor)).available, false);
    await pool.query("UPDATE mail_worker_status SET seen_at=now()");
    for (const wrong of [undefined, {}, { companySignIn: false, more: 1 }]) await assert.rejects(merges.start(work.id, work.actor, wrong), refusal('invalid_account_merge'));
    await assert.rejects(merges.start(work.id, work.actor, { companySignIn: null }), refusal('company_sign_in'), 'unknown is not the same as no');
    await assert.rejects(merges.start(work.id, { ...work.actor, authTime: now() - 601 }, signIn), refusal('recent_sign_in_required'));
    await assert.rejects(merges.start(work.id, { ...work.actor, verifiedEmail: undefined }, signIn), refusal('verified_email_required'));

    const { code, merge } = await merges.start(work.id, work.actor, signIn);
    assert.equal(merge!.status, 'proving'); assert.match(code, /^[A-Za-z0-9_-]{43}$/);
    assert(!JSON.stringify((await pool.query('SELECT * FROM account_merges')).rows).includes(code), 'only the fingerprint is stored');
    assert.equal((await merges.status(home.id, home.actor)).merge, null, 'the other account learns nothing before it proves itself');
    await assert.rejects(merges.join(work.id, work.actor, { code, ...signIn }), refusal('same_account'));
    await assert.rejects(merges.join(home.id, home.actor, { code: 'A'.repeat(43), ...signIn }), refusal('account_merge_proof_expired'));
    await assert.rejects(merges.join(home.id, { ...home.actor, authTime: now() - 601 }, { code, ...signIn }), refusal('recent_sign_in_required'));
    await assert.rejects(merges.join(home.id, home.actor, { code, companySignIn: true }), refusal('company_sign_in'));
    const joined = (await merges.join(home.id, home.actor, { code, ...signIn })).merge!;
    assert.equal(joined.status, 'joined'); assert.equal(joined.otherEmail, 'am…@example.test');
    const third = await f.account('kofi@example.test');
    await assert.rejects(merges.join(third.id, third.actor, { code, ...signIn }), refusal('account_merge_proof_expired'), 'a code works once');
    await assert.rejects(merges.confirm(third.id, third.actor, { mergeId: joined.id, close: 'other', acceptedApps: [] }), refusal('account_merge_not_found'));
    await assert.rejects(merges.stop(third.id, third.actor, { mergeId: joined.id }), refusal('account_merge_not_found'));

    // The sitting ends after 30 minutes, and nobody is written to.
    await f.age(1);
    await assert.rejects(merges.confirm(home.id, home.actor, { mergeId: joined.id, close: 'other', acceptedApps: [] }), refusal('account_merge_proof_expired'));
    assert.equal((await merges.status(home.id, home.actor)).merge, null);
    assert.equal((await f.scheduler.runOnce()).expired, 1);
    assert.deepEqual(await f.status(joined.id), { status: 'stopped', end_reason: 'proof_expired', first_email: null, second_email: null });
    assert.equal((await pool.query('SELECT 1 FROM account_merge_mails')).rowCount, 0);
    assert.deepEqual([maskedEmail('a@b.test'), maskedEmail(null)], ['a…@b.test', null]);
  } finally { await f.close(); }
});

test('accounts that may not take part are refused at every step', async () => {
  const f = await fixture(); try {
    const { merges, work, home, pool } = f;
    const operator = await f.account('operator@example.test');
    await manageOperatorRole(pool, operator.id, 'grant', 'support_reader', 'merge-operator-fixture');
    await assert.rejects(merges.start(operator.id, operator.actor, signIn), refusal('operator_account'));
    await pool.query("INSERT INTO account_deletion_requests(id,person_id,status) VALUES($1,$2,'requested')", [randomUUID(), work.id]);
    await assert.rejects(merges.start(work.id, work.actor, signIn), refusal('deletion_open'));
    await pool.query("UPDATE account_deletion_requests SET status='cancelled',closed_at=now()");
    // The company that manages somebody's account decides about it, not the person.
    await f.member(f.companyA.id, work.id, 'member');
    await pool.query("INSERT INTO staff_import_settings(organization_id,status,domains,changed_by,reference) VALUES($1,'on','{example.test}',$2,'ticket:1')", [f.companyA.id, f.aOwner]);
    await pool.query("INSERT INTO staff_import_people(id,organization_id,user_name,email,active) VALUES($1,$2,'ama',$3,true)", [randomUUID(), f.companyA.id, work.email]);
    await assert.rejects(merges.start(work.id, work.actor, signIn), refusal('staff_import'));
    await pool.query('UPDATE staff_import_people SET active=false,stopped_at=now()');
    // A personal service cannot change hands.
    await pool.query(`INSERT INTO machine_identities(id,kind,name,purpose,owner_person_id,created_by,responsible_person_id,expires_at) VALUES($1,'service','Night copy','Copies the photos at night',$2,$2,$2,now()+interval '9 days')`, [randomUUID(), work.id]);
    const joined = await f.join() as any;
    assert.deepEqual(joined.closeOther.runningServices.map((item: any) => item.name), ['Night copy']);
    await assert.rejects(merges.confirm(home.id, home.actor, { mergeId: joined.id, close: 'other', acceptedApps: [] }), refusal('service_running'));
    // The account with the service can stay, and becoming an operator in the meantime stops it.
    await merges.confirm(home.id, home.actor, { mergeId: joined.id, close: 'this', acceptedApps: [] });
    await f.mail(); await pool.query("UPDATE account_merges SET wait_ends_at=now()");
    await manageOperatorRole(pool, home.id, 'grant', 'support_reader', 'merge-operator-fixture');
    assert.equal((await f.scheduler.runOnce()).stopped, 1);
    assert.equal((await f.status(joined.id)).end_reason, 'not_allowed');
    assert.equal((await pool.query("SELECT 1 FROM persons WHERE id=$1 AND status='active'", [home.id])).rowCount, 1);
  } finally { await f.close(); }
});

test('the person accepts app by app; either account can stop it; a warning that cannot be sent stops it', async () => {
  const f = await fixture(); try {
    const { merges, work, home, pool } = f;
    await pool.query("INSERT INTO person_application_connections(person_id,client_id,disconnected_at) VALUES($1,'shop',NULL),($1,'old-app',now()),($1,'accesslobby-web',NULL)", [work.id]);
    const joined = await f.join() as any;
    assert.deepEqual(joined.closeOther.apps.map((app: any) => app.clientId), ['old-app', 'shop']);
    for (const acceptedApps of [[], ['shop'], ['shop', 'old-app', 'another']]) await assert.rejects(merges.confirm(home.id, home.actor, { mergeId: joined.id, close: 'other', acceptedApps }), refusal('apps_not_accepted'));
    const waiting = (await merges.confirm(home.id, home.actor, { mergeId: joined.id, close: 'other', acceptedApps: ['shop', 'old-app'] })).merge as any;
    assert.equal(waiting.status, 'waiting'); assert.equal(waiting.closing, 'other');
    assert.equal(Math.round((Date.parse(waiting.waitEndsAt) - Date.now()) / day), 7);
    assert.deepEqual(await merges.websiteNotes(work.id), { accountMergeOpen: true });
    await assert.rejects(merges.start(work.id, work.actor, signIn), refusal('account_merge_open'));
    await f.mail();
    assert.deepEqual(f.sent.map(message => message.to).sort(), [home.email, work.email]);
    assert(f.sent.every(message => !message.text.includes(message.to === home.email ? work.email : home.email)), 'neither email names the other account');
    assert.equal((await pool.query('SELECT 1 FROM account_merge_mails WHERE email IS NOT NULL')).rowCount, 0, 'an address goes with its email');
    // Not before its time, and not by the account's old sign-in either.
    assert.deepEqual(await f.scheduler.runOnce(), { expired: 0, merged: 0, stopped: 0, finished: 0, failed: 0 });
    const old = { ...work.actor, authTime: now() - 5000 };
    assert.equal((await merges.stop(work.id, old, { mergeId: joined.id })).merge!.endReason, 'account_stopped');
    await f.mail();
    assert.equal(f.sent.filter(message => /stay separate/.test(message.subject)).length, 2);

    // An app used for the first time during the 7 days was never accepted.
    const again = await f.confirm(); await f.mail();
    await pool.query("INSERT INTO person_application_connections(person_id,client_id) VALUES($1,'new-app')", [work.id]);
    await pool.query("UPDATE account_merges SET wait_ends_at=now() WHERE id=$1", [again]);
    await f.scheduler.runOnce();
    assert.equal((await f.status(again)).end_reason, 'account_changed');

    // No warning, no merge.
    const third = await f.confirm(); f.setOutcome('refused'); await f.mail();
    await pool.query("UPDATE account_merges SET wait_ends_at=now() WHERE id=$1", [third]);
    await f.scheduler.runOnce();
    assert.equal((await f.status(third)).end_reason, 'warning_failed');
    // The 7 days count from the warning that was sent, not from a queue that stood still.
    f.setOutcome('sent'); const fourth = await f.confirm();
    await pool.query("UPDATE account_merges SET wait_ends_at=now() WHERE id=$1", [fourth]);
    assert.equal((await f.scheduler.runOnce()).merged, 0, 'still waiting for the email');
    await f.mail();
    assert.equal((await pool.query("SELECT 1 FROM account_merges WHERE id=$1 AND wait_ends_at>now()+interval '6 days'", [fourth])).rowCount, 1);
  } finally { await f.close(); }
});

test('after 7 days the place in a company moves with its team, job, guest date and access, and an undo gives it back', async () => {
  const f = await fixture(); try {
    const { work, home, pool, companyA, companyB, aOwner } = f;
    await f.member(companyA.id, work.id, 'member'); await f.member(companyB.id, work.id, 'administrator');
    // Fixture people have no sign-in, so the owner's records are written as the stores write them.
    const term = (await pool.query('SELECT id FROM organization_membership_periods WHERE organization_id=$1 AND person_id=$2 AND ended_at IS NULL', [companyA.id, work.id])).rows[0].id;
    const unit = randomUUID(), group = randomUUID(), rule = randomUUID(), stay = randomUUID();
    await pool.query("INSERT INTO organization_units(id,organization_id,kind,name,created_by) VALUES($1,$2,'team','Sales',$3)", [unit, companyA.id, aOwner]);
    await pool.query('INSERT INTO organization_unit_members(id,unit_id,organization_id,person_id,is_lead,added_by) VALUES($1,$2,$3,$4,true,$5)', [randomUUID(), unit, companyA.id, work.id, aOwner]);
    await pool.query("INSERT INTO organization_member_names(organization_id,person_id,name) VALUES($1,$2,'Ama Mensah')", [companyA.id, work.id]);
    await pool.query("INSERT INTO organization_external_participants(id,organization_id,term_id,kind,sponsor_person_id,ends_at,set_by) VALUES($1,$2,$3,'guest',$4,now()+interval '90 days',$4)", [randomUUID(), companyA.id, term, aOwner]);
    await pool.query("INSERT INTO organization_member_jobs(id,organization_id,term_id,job,job_key,set_by) VALUES($1,$2,$3,'Cashier','cashier',$4)", [randomUUID(), companyA.id, term, aOwner]);
    await pool.query("INSERT INTO assignment_groups(id,installation_id,organization_id,label,created_by) VALUES($1,$2,$3,'Till',$4)", [group, f.a.id, companyA.id, aOwner]);
    await pool.query("INSERT INTO organization_job_rules(id,installation_id,organization_id,job_key,group_id,capabilities,days,created_by) VALUES($1,$2,$3,'cashier',$4,'{sales.read}',30,$5)", [rule, f.a.id, companyA.id, group, aOwner]);
    await pool.query('INSERT INTO assignment_group_members(id,group_id,installation_id,organization_id,term_id,added_by) VALUES($1,$2,$3,$4,$5,$6)', [stay, group, f.a.id, companyA.id, term, aOwner]);
    await pool.query('INSERT INTO organization_job_rule_effects(rule_id,term_id,group_member_id) VALUES($1,$2,$3)', [rule, term, stay]);
    for (const [capability, source, member, days] of [['sales.read', 'group', stay, 12], ['studio.write', 'direct', null, 20]]) await pool.query(`INSERT INTO organization_assignments
      (id,installation_id,organization_id,term_id,capability,source_kind,group_member_id,expires_at,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,now()+make_interval(days=>$8),$9)`, [randomUUID(), f.a.id, companyA.id, term, capability, source, member, days, aOwner]);
    const before = await f.access(companyA.id, work.id);
    assert.equal(before.length, 2);
    // What the person has in their own name.
    const app = await f.apps.request(work.id, { clientId: 'ama-app', name: 'Ama App', redirectUri: 'https://ama.example.test/callback', logoutUri: 'https://ama.example.test/', visibility: 'hidden', admission: 'grant_required' });
    await pool.query('INSERT INTO person_favourite_applications(person_id,application_id) VALUES($1,$2)', [work.id, f.app.id]);
    const service = randomUUID();
    await pool.query(`INSERT INTO machine_identities(id,kind,name,purpose,owner_organization_id,created_by,responsible_person_id,expires_at) VALUES($1,'service','Stock count','Counts the stock at night',$2,$3,$3,now()+interval '30 days')`, [service, companyB.id, work.id]);

    const { id, result } = await f.complete();
    assert.deepEqual([result.merged, result.stopped], [1, 0]);
    assert.deepEqual([await f.roleOf(companyA.id, work.id), await f.roleOf(companyA.id, home.id), await f.roleOf(companyB.id, home.id)], [null, 'member', 'administrator']);
    assert.deepEqual(await f.access(companyA.id, home.id), before, 'the same access, ending on the same day');
    const place = async (personId: string) => (await pool.query(`SELECT (SELECT name FROM organization_member_names n WHERE n.organization_id=$1 AND n.person_id=$2) AS name,
      (SELECT job FROM organization_member_jobs j JOIN organization_membership_periods t ON t.id=j.term_id WHERE t.organization_id=$1 AND t.person_id=$2 AND j.ended_at IS NULL) AS job,
      (SELECT is_lead FROM organization_unit_members u WHERE u.organization_id=$1 AND u.person_id=$2 AND u.ended_at IS NULL) AS lead,
      (SELECT round(extract(epoch FROM e.ends_at-now())/86400)::int FROM organization_external_participants e JOIN organization_membership_periods t ON t.id=e.term_id WHERE t.organization_id=$1 AND t.person_id=$2 AND e.ended_at IS NULL) AS guest_days`, [companyA.id, personId])).rows[0];
    assert.deepEqual(await place(home.id), { name: 'Ama Mensah', job: 'Cashier', lead: true, guest_days: 90 });
    assert.equal((await pool.query('SELECT 1 FROM organization_job_rule_effects x JOIN organization_membership_periods t ON t.id=x.term_id WHERE x.rule_id=$1 AND t.person_id=$2', [rule, home.id])).rowCount, 1, 'a later job change still ends what the job gave');
    const ownerOf = async () => (await pool.query('SELECT owner_person_id FROM applications WHERE id=$1', [app.id])).rows[0].owner_person_id;
    const responsible = async () => (await pool.query('SELECT responsible_person_id FROM machine_identities WHERE id=$1', [service])).rows[0].responsible_person_id;
    assert.deepEqual([await ownerOf(), await responsible()], [home.id, home.id]);
    assert.equal((await pool.query('SELECT 1 FROM person_favourite_applications WHERE person_id=$1', [home.id])).rowCount, 1);
    assert.equal((await pool.query("SELECT 1 FROM organization_departures WHERE person_id=$1 AND reason='left'", [work.id])).rowCount, 2);

    // The closed account cannot be used, nor opened by an operator, and the export of the other one says what happened.
    assert.equal((await f.identities.resolve(work.actor)).status, 'suspended');
    await assert.rejects(f.merges.status(work.id, work.again()), refusal('identity_suspended'));
    const identityOperator = randomUUID(); await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [identityOperator]);
    await manageOperatorRole(pool, identityOperator, 'grant', 'identity_operator', 'merge-operator-fixture');
    const version = (await pool.query('SELECT status_version::text AS v FROM persons WHERE id=$1', [work.id])).rows[0].v;
    await assert.rejects(new PersonControlStore(pool, new OperatorStore(pool)).change(identityOperator, work.id, { status: 'active', expectedVersion: version, reference: 'ticket:1' }), refusal('merged_person'));
    assert.deepEqual((await new AccountExportStore(pool).export(home.id, home.actor)).accountMerges.map(item => [item.status, item.thisAccountCloses]), [['merged', false]]);

    // The closed account signs in again and takes it back, except what the company decided since.
    await pool.query("UPDATE organization_memberships SET status='removed',ended_at=now() WHERE organization_id=$1 AND person_id=$2", [companyB.id, home.id]);
    const back = work.again();
    assert.equal(await closedByOpenMerge(pool, work.id), true);
    await assert.rejects(f.merges.closedStatus(work.id, { ...work.actor, issuedAt: now() - 100, authTime: now() - 100 }), refusal('session_ended'), 'an old sign-in stays ended');
    assert.equal((await f.merges.closedStatus(work.id, back)).merge.id, id);
    await assert.rejects(f.merges.undoClosed(home.id, home.actor, { mergeId: id }), refusal('account_merge_not_found'));
    // A suspended organization is a gate, not an end: the place goes back all the same.
    await pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [companyA.id]);
    const undone = await f.merges.undoClosed(work.id, back, { mergeId: id });
    await pool.query("UPDATE organizations SET status='active' WHERE id=$1", [companyA.id]);
    assert.equal(undone.notReturned, 2, 'the company that removed the person, and its service');
    assert.deepEqual([await f.roleOf(companyA.id, work.id), await f.roleOf(companyA.id, home.id), await f.roleOf(companyB.id, work.id), await f.roleOf(companyB.id, home.id)], ['member', null, null, null]);
    assert.deepEqual(await f.access(companyA.id, work.id), before);
    assert.deepEqual(await place(work.id), { name: 'Ama Mensah', job: 'Cashier', lead: true, guest_days: 90 });
    assert.equal(await ownerOf(), work.id);
    assert.equal((await pool.query('SELECT 1 FROM person_favourite_applications WHERE person_id=$1', [home.id])).rowCount, 0);
    assert.deepEqual(await f.status(id), { status: 'undone', end_reason: null, first_email: null, second_email: null });
    assert.equal(await closedByOpenMerge(pool, work.id), false);
    assert.equal((await f.identities.resolve(back)).status, 'active');
  } finally { await f.close(); }
});

test('nothing moves out of a suspended organization, whose owners cannot object', async () => {
  const f = await fixture(); try {
    const { merges, work, home, pool, companyA } = f;
    await f.member(companyA.id, work.id, 'member');
    const standing = (status: string) => pool.query('UPDATE organizations SET status=$2 WHERE id=$1', [companyA.id, status]);
    await standing('suspended');
    const joined = await f.join() as any;
    await assert.rejects(merges.confirm(home.id, home.actor, { mergeId: joined.id, close: 'other', acceptedApps: [] }), refusal('organization_suspended'));
    await standing('active');
    await merges.confirm(home.id, home.actor, { mergeId: joined.id, close: 'other', acceptedApps: [] }); await f.mail();
    await standing('suspended');
    await pool.query('UPDATE account_merges SET wait_ends_at=now() WHERE id=$1', [joined.id]);
    assert.deepEqual(await f.scheduler.runOnce(), { expired: 0, merged: 0, stopped: 1, finished: 0, failed: 0 });
    assert.equal((await f.status(joined.id)).end_reason, 'not_allowed');
    assert.equal(await f.roleOf(companyA.id, work.id), 'member');
  } finally { await f.close(); }
});

test('two accounts in one company: only another owner can agree to the higher role, and a company is never left without an owner', async () => {
  const f = await fixture(); try {
    const { work, home, pool, companyA, companyB, owners, aOwner, james } = f;
    await f.member(companyA.id, work.id, 'administrator'); await f.member(companyA.id, home.id, 'member');
    // Company B: the closing account is its only owner.
    await pool.query("UPDATE organization_memberships SET role='member' WHERE organization_id=$1 AND person_id=$2", [companyB.id, f.bOwner]);
    await f.member(companyB.id, work.id, 'owner'); await f.member(companyB.id, home.id, 'member');
    const ownerSignIn = f.sign(aOwner, 'owner@example.test'), memberSignIn = f.sign(james, 'james@example.test');
    for (const [person, actor] of [[aOwner, ownerSignIn], [james, memberSignIn]] as const) await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2::text,$2::uuid)', [actor.issuer, person]);

    const joined = await f.join() as any;
    assert.deepEqual(joined.closeOther.organizations.map((item: any) => [item.name, item.role, item.keptRole, item.higherRole]), [['Company A', 'administrator', 'member', 'needs_owner'], ['Company B', 'owner', 'member', 'moves']]);
    await f.merges.stop(work.id, work.actor, { mergeId: joined.id });
    const id = await f.confirm();
    assert.deepEqual((await owners.list(james, companyA.id, memberSignIn)).merges, [], 'only owners are told');
    const [notice] = (await owners.list(aOwner, companyA.id, ownerSignIn)).merges;
    assert.deepEqual([notice!.closingPersonId, notice!.stayingPersonId, notice!.role, notice!.stayingRole, notice!.higherRole], [work.id, home.id, 'administrator', 'member', 'needs_owner']);
    await assert.rejects(owners.decide(james, companyA.id, id, { action: 'stop' }, memberSignIn), refusal('membership_permission_denied'));
    await assert.rejects(owners.decide(work.id, companyB.id, id, { action: 'agree_role' }, work.actor), refusal('own_account_merge'));
    await assert.rejects(owners.decide(aOwner, companyA.id, randomUUID(), { action: 'stop' }, ownerSignIn), refusal('account_merge_not_found'));

    // Without the owner's word the lower role stays.
    await f.mail(); await pool.query('UPDATE account_merges SET wait_ends_at=now() WHERE id=$1', [id]);
    assert.equal((await f.scheduler.runOnce()).merged, 1);
    assert.deepEqual([await f.roleOf(companyA.id, home.id), await f.roleOf(companyB.id, home.id), await f.roleOf(companyB.id, work.id)], ['member', 'owner', null]);
    await assert.rejects(f.merges.undo(work.id, work.again(), { mergeId: id }), refusal('account_merge_not_found'));
    assert.equal((await f.merges.undo(home.id, home.actor, { mergeId: id })).notReturned, 0);
    assert.deepEqual([await f.roleOf(companyA.id, work.id), await f.roleOf(companyB.id, home.id), await f.roleOf(companyB.id, work.id)], ['administrator', 'member', 'owner']);

    // With it, the higher role moves. An owner can also stop everything.
    work.actor = work.again();
    const second = await f.confirm();
    assert.equal((await owners.decide(aOwner, companyA.id, second, { action: 'agree_role' }, ownerSignIn)).merges[0]!.higherRole, 'agreed');
    await f.mail(); await pool.query('UPDATE account_merges SET wait_ends_at=now() WHERE id=$1', [second]);
    await f.scheduler.runOnce();
    assert.equal(await f.roleOf(companyA.id, home.id), 'administrator');
    await f.merges.undo(home.id, home.actor, { mergeId: second }); work.actor = work.again();
    const third = await f.confirm();
    assert.deepEqual((await owners.decide(aOwner, companyA.id, third, { action: 'stop' }, ownerSignIn)).merges, []);
    assert.deepEqual([(await f.status(third)).status, (await f.status(third)).end_reason], ['stopped', 'owner_stopped']);
  } finally { await f.close(); }
});

test('after 30 days the closed account goes through the ordinary deletion, once', async () => {
  const f = await fixture(); try {
    const { id } = await f.complete();
    await f.age(31);
    assert.equal((await f.scheduler.runOnce()).finished, 1);
    assert.deepEqual(await f.status(id), { status: 'finished', end_reason: null, first_email: null, second_email: null });
    assert.deepEqual((await f.pool.query('SELECT person_id,status FROM account_deletion_requests')).rows, [{ person_id: f.work.id, status: 'requested' }]);
    await assert.rejects(f.merges.undo(f.home.id, f.home.actor, { mergeId: id }), refusal('account_merge_closed'));
    await assert.rejects(f.merges.closedStatus(f.work.id, f.work.again()), refusal('identity_suspended'));
    assert.equal((await f.scheduler.runOnce()).finished, 0);
    // The account that stayed can join another one later.
    assert.equal((await f.merges.start(f.home.id, f.home.actor, signIn)).merge!.status, 'proving');
  } finally { await f.close(); }
});

test('a restored backup never goes on with a merge that was stopped, and never locks a person out of both accounts', async () => {
  const f = await fixture(); try {
    const { pool, work, home } = f;
    await f.member(f.companyA.id, work.id, 'member');
    const operator = randomUUID(); await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [operator]);
    await manageOperatorRole(pool, operator, 'grant', 'identity_operator', 'merge-operator-fixture');
    const options = { operator, reference: 'restore:1', apply: false };
    const waiting = await f.confirm(), record = parseRestoreRecord(JSON.stringify(await takeRestoreRecord(pool)));
    assert.equal((await applyRestoreRecord(pool, record, options)).changes.mergesStopped, 0, 'it was still waiting when the record was made');
    const { merges: _merges, ...older } = record;
    assert.equal((await applyRestoreRecord(pool, parseRestoreRecord(JSON.stringify(older)), options)).changes.mergesStopped, 1, 'without its word the merge stops');
    // Completed after the backup: the record neither closes the account nor ends its membership.
    await f.mail(); await pool.query('UPDATE account_merges SET wait_ends_at=now()'); await f.scheduler.runOnce();
    const after = await takeRestoreRecord(pool);
    assert.deepEqual(after.suspended, []);
    assert(!after.access!.memberships.some(row => row.person_id === work.id));
    await f.merges.undo(home.id, home.actor, { mergeId: waiting });
    const result = await applyRestoreRecord(pool, after, options);
    assert.deepEqual(result.needsAttention, [{ kind: 'merge_to_repeat', personId: work.id, deletionRequestId: null }]);
  } finally { await f.close(); }
});

test('the emails say what happens, when, and what to do', () => {
  const base = { id: randomUUID(), email: 'a@example.test', attempts: 1, wait_ends_at: new Date('2027-01-08T10:00:00Z'), undo_until: new Date('2027-02-07T10:00:00Z') };
  for (const closing of [true, false]) for (const kind of ['waiting', 'merged', 'stopped', 'undone'] as const) {
    const mail = mergeMail({ ...base, kind, closing }, 'https://accesslobby.example.test');
    assert.match(mail.text, /https:\/\/accesslobby\.example\.test\/accounts\/merge/);
    if (kind === 'waiting') assert.match(mail.text, closing ? /This account will close.*8 January 2027 at 10:00 UTC.*download the files you want to keep/s : /This account stays/);
    if (kind === 'merged') assert.match(mail.text, /7 February 2027/);
  }
});

test('OWN-003: an account cannot be in a merge and in a request for a new owner at the same time', async () => {
  const f = await fixture(); try {
    const { merges, work, home, pool } = f, organizationId = f.companyA.id;
    await f.member(organizationId, work.id, 'administrator');
    await pool.query("UPDATE organization_memberships SET joined_at=now()-interval '60 days' WHERE organization_id=$1 AND person_id=$2", [organizationId, work.id]);
    await pool.query(`INSERT INTO organization_contacts(organization_id,kind,email,updated_by,updated_at)
      SELECT $1,'billing','accounts@example.test',person_id,now()-interval '40 days' FROM organization_memberships WHERE organization_id=$1 AND role='owner' LIMIT 1`, [organizationId]);
    const requests = new OwnerRequestStore(pool, f.organizations), asker = { ...work.actor, acr: '2' };
    const ask = () => requests.ask(work.id, organizationId, { contact: 'billing' }, asker);
    // From the first proof on, the request waits.
    await merges.start(work.id, work.actor, signIn);
    await assert.rejects(ask(), refusal('account_merge_open'));
    // A sitting nobody finished holds nothing up.
    await pool.query("UPDATE account_merges SET proof_ends_at=now()-interval '1 second'");
    assert.equal((await ask()).request!.askedByYou, true);
    // The other way round: neither the person who asked nor the owner it is about can join accounts.
    await assert.rejects(merges.start(work.id, work.actor, signIn), refusal('owner_request_open'));
    await pool.query('UPDATE organization_owner_requests SET earlier_owners=ARRAY[$1::uuid]', [home.id]);
    await assert.rejects(merges.start(home.id, home.actor, signIn), refusal('owner_request_open'));
    // One whose time ran out no longer counts, also before anybody has looked at it.
    await pool.query("UPDATE organization_owner_requests SET requested_at=now()-interval '40 days',expires_at=now()-interval '1 day'");
    await merges.start(home.id, home.actor, signIn);

    // A request that opened during the days to object stops the merge.
    await pool.query('DELETE FROM organization_owner_requests');
    await f.confirm(); await f.mail();
    await assert.rejects(ask(), refusal('account_merge_open'));
    await pool.query(`INSERT INTO organization_owner_requests(id,organization_id,asked_by,status,proof_kind,proof_target,code,earlier_owners,expires_at)
      VALUES($1,$2,$3,'proof','contact','billing','AAAAABBBBB',ARRAY[$3::uuid],now()+interval '30 days')`, [randomUUID(), organizationId, work.id]);
    await pool.query("UPDATE account_merges SET wait_ends_at=now()-interval '1 second' WHERE status='waiting'");
    assert.deepEqual(await f.scheduler.runOnce(), { expired: 0, merged: 0, stopped: 1, finished: 0, failed: 0 });
  } finally { await f.close(); }
});
