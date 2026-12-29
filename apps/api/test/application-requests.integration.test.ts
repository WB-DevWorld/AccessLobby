import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Pool } from 'pg';
import { suspendForDeletion } from '../src/account-deletion.js';
import { AccountExportStore } from '../src/account-export.js';
import { ApplicationEntryRequestStore } from '../src/application-entry-requests.js';
import { ApplicationRequestStore } from '../src/application-requests.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import type { MailMessage, MailOutcome } from '../src/mail-sender.js';
import { mailTick } from '../src/mail-worker.js';
import { OwnedApplicationPageStore } from '../src/owned-application-page.js';
import { PersonEmailLookupStore } from '../src/person-email-lookup.js';
import { applyRestoreRecord, parseRestoreRecord, takeRestoreRecord } from '../src/restore-record.js';
import { openIsolatedDatabase } from './isolated-database.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;

interface Person { id: string; actor: AuthenticatedSubject }
async function person(pool: Pool, email?: string): Promise<Person> {
  const id = randomUUID(), subject = `requests-${id}`, now = Math.floor(Date.now() / 1000);
  await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
  await pool.query("INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES('https://requests.invalid',$2,$1)", [id, subject]);
  return { id, actor: { issuer: 'https://requests.invalid', subject, client: 'accesslobby-web', sid: `sid-${id}`, issuedAt: now - 1, expiresAt: now + 600,
    ...(email ? { verifiedEmail: email } : {}) } };
}
async function app(pool: Pool, owner: string, name: string, organizationId: string | null = null) {
  const id = randomUUID(), clientId = `requests-${id.slice(0, 8)}`;
  await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,owner_organization_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status,trust_class,
      activated_at,origin_verified_at,origin_verified_host)
    VALUES($1,$2,$3,$4,$5,$6,$7,'hidden','grant_required','private-challenge','active','first_party',now(),now(),'_accesslobby-verify.x')`,
  [id, clientId, name, owner, organizationId, `https://${clientId}.example.org/callback`, `https://${clientId}.example.org/`]);
  return { id, clientId };
}
async function organization(pool: Pool, name: string, members: [string, string][]) {
  const id = randomUUID();
  await pool.query("INSERT INTO organizations(id,name,created_by,status) VALUES($1,$2,$3,'active')", [id, name, members[0]![0]]);
  for (const [personId, role] of members) await pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,$3,'active')`, [id, personId, role]);
  return id;
}
/** An approved agent of `organizationId` that asked to use `applicationId`. */
async function agentRequest(pool: Pool, asker: string, organizationId: string, applicationId: string, status = 'approved') {
  const id = randomUUID();
  await pool.query(`INSERT INTO machine_identities(id,kind,name,purpose,owner_organization_id,created_by,responsible_person_id,expires_at)
    VALUES($1,'ai_agent','Report agent '||left($1::uuid::text,8),'Prepares the weekly report.',$2,$3,$3,now()+interval '90 days')`, [id, organizationId, asker]);
  if (status !== 'requested') await pool.query(`UPDATE machine_identities SET status=$2,decided_by=$3,decided_at=now(),decision_reference='ticket:1',version=version+1 WHERE id=$1`, [id, status, (await person(pool)).id]);
  await pool.query(`INSERT INTO machine_app_permissions(id,machine_identity_id,application_id,requested_access,requested_by,requested_at) VALUES($1,$2,$3,'read',$4,now()-interval '90 seconds')`, [randomUUID(), id, applicationId, asker]);
}
const mailer = (pool: Pool) => {
  const sent: MailMessage[] = [];
  return { sent, tick: (outcome: MailOutcome = 'sent', hourlyLimit = 60) => mailTick({ pool, webOrigin: 'https://web.example.test', hourlyLimit,
    send: async message => { sent.push(message); return outcome; } }) };
};
/** Moves the clock: everything this person's emails depend on happened `minutes` earlier. */
const later = async (pool: Pool, minutes: number) => {
  await pool.query(`UPDATE application_entry_requests SET requested_at=requested_at-make_interval(mins=>$1)`, [minutes]);
  await pool.query(`UPDATE application_request_emails SET notified_through=notified_through-make_interval(mins=>$1),sent_at=sent_at-make_interval(mins=>$1),try_after=try_after-make_interval(mins=>$1)`, [minutes]);
};

test('a manager sees everything that waits for an answer, in one place, and nobody else does (NOTE-002)', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), requests = new ApplicationRequestStore(pool), entry = new ApplicationEntryRequestStore(pool);
  try {
    const [owner, admin, member, ama, kofi, asker] = [await person(pool), await person(pool), await person(pool), await person(pool), await person(pool), await person(pool)];
    const shop = await organization(pool, 'Shop', [[owner.id, 'owner'], [admin.id, 'administrator'], [member.id, 'member']]);
    const other = await organization(pool, 'Reports', [[asker.id, 'owner']]);
    const stock = await app(pool, owner.id, 'Stock room', shop), till = await app(pool, owner.id, 'Till');
    await entry.ask(ama.id, stock.clientId, { name: 'Ama Mensah' }, ama.actor);
    await entry.ask(kofi.id, stock.clientId, { name: 'Kofi' }, kofi.actor);
    await agentRequest(pool, asker.id, other, stock.id);
    // Not approved by AccessLobby yet, so the owner cannot answer it with any effect.
    await agentRequest(pool, asker.id, other, till.id, 'requested');

    const seen = await requests.list(admin.id, admin.actor);
    assert.deepEqual(seen.applications.map(row => [row.id, row.name, row.people, row.services]), [[stock.id, 'Stock room', 2, 1]]);
    assert.deepEqual(seen.email, { available: true, sending: false, address: null, failedAt: null });
    assert(!JSON.stringify(seen).includes('Ama') && !JSON.stringify(seen).includes(ama.id));
    assert.equal((await new OwnedApplicationPageStore(pool).list(owner.id, {}, owner.actor)).waitingRequests, 3);
    for (const outsider of [member, asker, ama]) assert.deepEqual((await requests.list(outsider.id, outsider.actor)).applications, []);

    // A question of one's own needs no notice, and an answer takes it off the list.
    await entry.ask(admin.id, stock.clientId, { name: 'Admin' }, admin.actor);
    assert.equal((await requests.list(admin.id, admin.actor)).applications[0]!.people, 2);
    await entry.decline(owner.id, stock.id, kofi.id, owner.actor);
    await new ApplicationStore(pool, []).grant(owner.id, stock.id, ama.id, undefined, owner.actor);
    assert.deepEqual((await requests.list(admin.id, admin.actor)).applications.map(row => [row.people, row.services]), [[0, 1]]);

    await assert.rejects(requests.list(admin.id, { ...admin.actor, client: 'other-app' }), refused(403, 'first_party_only'));
  } finally { await close(); }
});

test('an email goes only to who asked for it, at their confirmed address, once for each new request (NOTE-002)', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), requests = new ApplicationRequestStore(pool), entry = new ApplicationEntryRequestStore(pool);
  try {
    const owner = await person(pool, 'owner@example.test'), admin = await person(pool, 'admin@example.test'), nobody = await person(pool, 'nobody@example.test');
    const [ama, kofi, esi, asker] = [await person(pool), await person(pool), await person(pool), await person(pool)];
    const shop = await organization(pool, 'Shop', [[owner.id, 'owner'], [admin.id, 'administrator']]);
    const stock = await app(pool, owner.id, 'Stock room', shop), odd = await app(pool, owner.id, 'win at prizes.example.com', shop);
    const { sent, tick } = mailer(pool);

    for (const bad of [null, {}, { on: 'yes' }, { on: true, email: 'else@example.test' }]) await assert.rejects(requests.setEmail(owner.id, bad, owner.actor), refused(400, 'invalid_request_email'));
    await assert.rejects(requests.setEmail(owner.id, { on: true }, { ...owner.actor, verifiedEmail: undefined }), refused(409, 'confirmed_email_required'));
    await assert.rejects(requests.setEmail(nobody.id, { on: true }, nobody.actor), refused(409, 'no_managed_application'));
    await entry.ask(ama.id, stock.clientId, { name: 'Ama Mensah' }, ama.actor);
    assert.equal((await requests.setEmail(owner.id, { on: true }, owner.actor)).email.address, 'owner@example.test');

    // Ama's request was on the page already. A new one waits a minute, then goes to the owner only.
    assert.deepEqual(await tick(), { state: 'ready' });
    await entry.ask(kofi.id, stock.clientId, { name: 'Kofi Secret' }, kofi.actor);
    await entry.ask(kofi.id, odd.clientId, { name: 'Kofi Secret' }, kofi.actor);
    assert.deepEqual(await tick(), { state: 'ready' }, 'a request may still be on its way into the database');
    await later(pool, 2);
    assert.deepEqual(await tick(), { state: 'ready', requestEmail: true, outcome: 'sent' });
    assert.deepEqual(sent.map(mail => mail.to), ['owner@example.test']);
    const mail = sent[0]!;
    assert.match(mail.text, /Stock room: 1 person\n/); assert.match(mail.text, /One of your apps: 1 person\n/);
    assert.match(mail.text, /https:\/\/web\.example\.test\/apps\/manage\/requests/);
    for (const secret of ['Kofi', 'prizes', kofi.id, owner.id]) assert(!`${mail.text}${mail.html}${mail.messageId}${mail.subject}`.includes(secret), secret);

    // Never twice for one request, and at most one email in an hour.
    assert.deepEqual(await tick(), { state: 'ready' });
    await entry.ask(esi.id, stock.clientId, { name: 'Esi' }, esi.actor);
    await agentRequest(pool, asker.id, await organization(pool, 'Reports', [[asker.id, 'owner']]), stock.id);
    await later(pool, 2);
    assert.deepEqual(await tick(), { state: 'ready' });
    assert.deepEqual(await tick('sent', 1), { state: 'limited' }, 'these emails count towards the hourly limit');
    await later(pool, 59);
    assert.equal((await tick()).outcome, 'sent');
    assert.match(sent[1]!.text, /Stock room: 1 person, 1 service or AI agent\n/);

    // Off means the address is gone.
    assert.equal((await requests.setEmail(owner.id, { on: false }, owner.actor)).email.address, null);
    assert.equal((await pool.query('SELECT 1 FROM application_request_emails')).rowCount, 0);
    assert.equal(sent.length, 2);
  } finally { await close(); }
});

test('a mail problem is retried, a refused address stops, and nothing is sent to somebody who lost the app or the account (NOTE-002)', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), requests = new ApplicationRequestStore(pool), entry = new ApplicationEntryRequestStore(pool);
  try {
    const owner = await person(pool, 'owner@example.test'), admin = await person(pool, 'admin@example.test'), ama = await person(pool), kofi = await person(pool);
    const shop = await organization(pool, 'Shop', [[owner.id, 'owner'], [admin.id, 'administrator']]), stock = await app(pool, owner.id, 'Stock room', shop);
    const { sent, tick } = mailer(pool), row = async (id: string) => (await pool.query('SELECT * FROM application_request_emails WHERE person_id=$1', [id])).rows[0];
    await requests.setEmail(admin.id, { on: true }, admin.actor);
    await entry.ask(ama.id, stock.clientId, { name: 'Ama' }, ama.actor);
    await later(pool, 2);

    // The account's own problem costs no attempt; a passing one does, and both keep the request.
    assert.deepEqual(await tick('unavailable'), { state: 'mail_unavailable' });
    assert.equal((await row(admin.id)).attempts, 0);
    await later(pool, 2);
    assert.deepEqual(await tick('retry'), { state: 'ready', requestEmail: true, outcome: 'retry' });
    assert.deepEqual(await tick(), { state: 'ready' }, 'waits before the next try');
    await later(pool, 2);
    assert.deepEqual(await tick('refused'), { state: 'ready', requestEmail: true, outcome: 'failed' });
    await later(pool, 90);
    assert.deepEqual(await tick(), { state: 'ready' });
    assert((await requests.list(admin.id, admin.actor)).email.failedAt, 'the page says that the address refused it');
    assert.equal((await requests.setEmail(admin.id, { on: true }, admin.actor)).email.failedAt, null);

    // Answered before the email went: none is sent.
    const count = sent.length;
    await entry.ask(kofi.id, stock.clientId, { name: 'Kofi' }, kofi.actor);
    await later(pool, 2);
    await entry.decline(owner.id, stock.id, kofi.id, owner.actor);
    assert.deepEqual(await tick(), { state: 'ready' });

    // No longer an administrator: nothing more, and the address goes. An organization that is only suspended keeps the choice.
    await pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [shop]);
    await tick(); assert(await row(admin.id));
    await pool.query("UPDATE organizations SET status='active' WHERE id=$1", [shop]);
    await pool.query("UPDATE organization_memberships SET role='member' WHERE organization_id=$1 AND person_id=$2", [shop, admin.id]);
    await tick(); assert.equal(await row(admin.id), undefined);
    assert.equal(sent.length, count);

    // The address follows a new confirmed one, shows in the person's download, and goes with the account.
    await requests.setEmail(owner.id, { on: true }, owner.actor);
    const moved = { ...owner.actor, verifiedEmail: 'new@example.test' };
    await new PersonEmailLookupStore(pool, {} as never).record(owner.id, moved);
    assert.equal((await requests.list(owner.id, moved)).email.address, 'new@example.test');
    assert.equal((await new AccountExportStore(pool).export(owner.id, moved)).emailsAboutAppRequests?.address, 'new@example.test');
    const db = await pool.connect();
    try { await suspendForDeletion(db, owner.id, 'active', admin.id, 'ticket:9'); } finally { db.release(); }
    assert.equal(await row(owner.id), undefined);
  } finally { await close(); }
});

test('a restored backup does not bring back emails a person had turned off (NOTE-002, RST-003)', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), requests = new ApplicationRequestStore(pool);
  try {
    const stays = await person(pool, 'stays@example.test'), stopped = await person(pool, 'stopped@example.test'), operator = await person(pool);
    await pool.query("INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES($1,'identity_operator','ticket:1')", [operator.id]);
    for (const who of [stays, stopped]) { await app(pool, who.id, 'App'); await requests.setEmail(who.id, { on: true }, who.actor); }
    await requests.setEmail(stopped.id, { on: false }, stopped.actor);
    const text = JSON.stringify(await takeRestoreRecord(pool));
    assert(!text.includes('example.test'), 'the record holds no address');
    await requests.setEmail(stopped.id, { on: true }, stopped.actor); // As the older backup has it.
    const options = { operator: operator.id, reference: 'ticket:2', apply: true };
    assert.equal((await applyRestoreRecord(pool, parseRestoreRecord(text), options)).changes.requestEmailsStopped, 1);
    assert.deepEqual((await pool.query('SELECT person_id FROM application_request_emails')).rows.map(row => row.person_id), [stays.id]);
    assert.throws(() => parseRestoreRecord(JSON.stringify({ ...JSON.parse(text), requestEmails: ['x'] })));
  } finally { await close(); }
});
