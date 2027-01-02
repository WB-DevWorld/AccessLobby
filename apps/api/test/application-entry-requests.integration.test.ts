import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Pool } from 'pg';
import { AccountExportStore } from '../src/account-export.js';
import { suspendForDeletion } from '../src/account-deletion.js';
import { ApplicationEntryRequestStore, openEntryRequestLimit } from '../src/application-entry-requests.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { openIsolatedDatabase } from './isolated-database.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;

async function person(pool: Pool): Promise<{ id: string; actor: AuthenticatedSubject }> {
  const id = randomUUID(), subject = `entry-${id}`, now = Math.floor(Date.now() / 1000);
  await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
  await pool.query("INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES('https://entry.invalid',$2,$1)", [id, subject]);
  return { id, actor: { issuer: 'https://entry.invalid', subject, client: 'accesslobby-web', sid: `sid-${id}`, issuedAt: now - 1, expiresAt: now + 600 } };
}
async function app(pool: Pool, owner: string, admission = 'grant_required', name = 'Stock room') {
  const id = randomUUID(), clientId = `entry-${id.slice(0, 8)}`;
  await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status,trust_class,
      activated_at,origin_verified_at,origin_verified_host)
    VALUES($1,$2,$3,$4,$5,$6,'hidden',$7,'private-challenge','active','first_party',now(),now(),'_accesslobby-verify.x')`,
  [id, clientId, name, owner, `https://${clientId}.example.org/callback`, `https://${clientId}.example.org/`, admission]);
  return { id, clientId };
}

test('a refused person asks, the manager lets them in with the ordinary grant, and a later end lets them ask again (ENT-001)', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), apps = new ApplicationStore(pool, []), requests = new ApplicationEntryRequestStore(pool);
  try {
    const owner = await person(pool), ama = await person(pool), stock = await app(pool, owner.id);
    await assert.rejects(apps.entry(ama.id, stock.clientId), refused(403, 'application_entry_denied'));
    assert.equal((await requests.mine(ama.id, stock.clientId, ama.actor)).state, 'can_ask');
    const asked = await requests.ask(ama.id, stock.clientId, { name: ' Ama Mensah ' }, ama.actor);
    assert.deepEqual([asked.state, asked.name, asked.application.name, asked.personId], ['waiting', 'Ama Mensah', 'Stock room', ama.id]);
    // Asking lets nobody in, and asking again only corrects the name.
    await assert.rejects(apps.entry(ama.id, stock.clientId), refused(403, 'application_entry_denied'));
    const again = await requests.ask(ama.id, stock.clientId, { name: 'Ama K. Mensah' }, ama.actor);
    assert.equal(again.requestedAt, asked.requestedAt);
    assert.deepEqual((await requests.list(owner.id, stock.id, owner.actor)).waiting, [{ personId: ama.id, name: 'Ama K. Mensah', requestedAt: asked.requestedAt }]);

    await apps.grant(owner.id, stock.id, ama.id, undefined, owner.actor);
    const open = await requests.mine(ama.id, stock.clientId, ama.actor);
    assert.deepEqual([open.state, open.launchUrl], ['open', `https://${stock.clientId}.example.org/`]);
    const list = await requests.list(owner.id, stock.id, owner.actor);
    assert.deepEqual([list.waiting, list.letIn], [[], [{ personId: ama.id, name: 'Ama K. Mensah' }]]);
    await apps.entry(ama.id, stock.clientId);
    await assert.rejects(requests.ask(ama.id, stock.clientId, { name: 'Ama' }, ama.actor), refused(409, 'entry_already_open'));

    // Taking the entry away does not bring the old question back.
    await apps.revoke(owner.id, stock.id, ama.id, owner.actor);
    assert.deepEqual((await requests.list(owner.id, stock.id, owner.actor)).waiting, []);
    assert.equal((await requests.mine(ama.id, stock.clientId, ama.actor)).state, 'can_ask');
    assert.equal((await requests.ask(ama.id, stock.clientId, { name: 'Ama' }, ama.actor)).state, 'waiting');
  } finally { await close(); }
});

test('a no removes the name and holds for a day; an unanswered question ends after 30 days (ENT-001)', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), requests = new ApplicationEntryRequestStore(pool);
  try {
    const owner = await person(pool), ama = await person(pool), stock = await app(pool, owner.id);
    await requests.ask(ama.id, stock.clientId, { name: 'Ama' }, ama.actor);
    assert.equal((await requests.decline(owner.id, stock.id, ama.id, owner.actor)).declined, true);
    await assert.rejects(requests.decline(owner.id, stock.id, ama.id, owner.actor), refused(404, 'entry_request_not_found'));
    assert.equal((await pool.query('SELECT name FROM application_entry_requests')).rows[0].name, null);
    const no = await requests.mine(ama.id, stock.clientId, ama.actor);
    assert.equal(no.state, 'declined'); assert(Date.parse(no.askAgainAt!) > Date.now());
    await assert.rejects(requests.ask(ama.id, stock.clientId, { name: 'Ama' }, ama.actor), refused(409, 'entry_request_declined'));
    assert.equal((await pool.query("SELECT target_person_id FROM application_events WHERE action='application.entry_declined'")).rows[0].target_person_id, ama.id);
    await pool.query("UPDATE application_entry_requests SET declined_at=now()-interval '25 hours'");
    assert.equal((await requests.ask(ama.id, stock.clientId, { name: 'Ama' }, ama.actor)).state, 'waiting');
    await pool.query("UPDATE application_entry_requests SET requested_at=now()-interval '31 days'");
    assert.deepEqual((await requests.list(owner.id, stock.id, owner.actor)).waiting, []);
    assert.equal((await requests.mine(ama.id, stock.clientId, ama.actor)).state, 'can_ask');
  } finally { await close(); }
});

test('a person takes a waiting question back; it goes from both sides, and a no still holds for its day (ENT-001)', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), requests = new ApplicationEntryRequestStore(pool);
  try {
    const owner = await person(pool), ama = await person(pool), kofi = await person(pool), stock = await app(pool, owner.id);
    await requests.ask(ama.id, stock.clientId, { name: 'Ama' }, ama.actor);
    const mine = await requests.waiting(ama.id, ama.actor);
    assert.deepEqual(mine.waiting.map(row => [row.clientId, row.name]), [[stock.clientId, 'Stock room']]);
    assert.deepEqual((await requests.waiting(kofi.id, kofi.actor)).waiting, []);
    await assert.rejects(requests.withdraw(kofi.id, stock.clientId, kofi.actor), refused(409, 'entry_request_not_waiting'));
    assert.equal((await requests.withdraw(ama.id, stock.clientId, ama.actor)).state, 'can_ask');
    assert.deepEqual([(await requests.list(owner.id, stock.id, owner.actor)).waiting, (await requests.waiting(ama.id, ama.actor)).waiting], [[], []]);
    assert.equal((await pool.query('SELECT 1 FROM application_entry_requests')).rowCount, 0, 'The typed name is gone too');
    await assert.rejects(requests.withdraw(ama.id, stock.clientId, ama.actor), refused(409, 'entry_request_not_waiting'));
    // Taking it back is no way around "not now".
    await requests.ask(ama.id, stock.clientId, { name: 'Ama' }, ama.actor);
    await requests.decline(owner.id, stock.id, ama.id, owner.actor);
    await assert.rejects(requests.withdraw(ama.id, stock.clientId, ama.actor), refused(409, 'entry_request_not_waiting'));
    assert.equal((await requests.mine(ama.id, stock.clientId, ama.actor)).state, 'declined');
  } finally { await close(); }
});

test('only the person asks and only the app\'s managers answer; other apps say nothing (ENT-001)', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), requests = new ApplicationEntryRequestStore(pool);
  try {
    const owner = await person(pool), ama = await person(pool), kofi = await person(pool);
    const stock = await app(pool, owner.id), open = await app(pool, owner.id, 'authenticated_open');
    await requests.ask(ama.id, stock.clientId, { name: 'Ama' }, ama.actor);
    for (const other of [ama, kofi]) {
      await assert.rejects(requests.list(other.id, stock.id, other.actor), refused(404, 'application_not_found'));
      await assert.rejects(requests.decline(other.id, stock.id, ama.id, other.actor), refused(404, 'application_not_found'));
    }
    await assert.rejects(requests.ask(ama.id, stock.clientId, { name: 'Ama' }, { ...ama.actor, client: stock.clientId }), refused(403, 'first_party_only'));
    await assert.rejects(requests.mine(ama.id, stock.clientId, kofi.actor), (error: any) => error.status === 401);
    assert.equal((await requests.mine(kofi.id, stock.clientId, kofi.actor)).state, 'can_ask', 'Another person\'s question stays theirs');
    for (const bad of [null, [], {}, { name: '' }, { name: 'A' }, { name: 'see www.example.org' }, { name: 'Ama', note: 'x' }])
      await assert.rejects(requests.ask(kofi.id, stock.clientId, bad, kofi.actor), refused(400, 'invalid_entry_request'));

    // An open app needs no question; closed sign-up, unknown, protected and stopped apps.
    assert.equal((await requests.mine(ama.id, open.clientId, ama.actor)).state, 'open');
    await assert.rejects(requests.list(owner.id, open.id, owner.actor), refused(409, 'application_grants_unavailable'));
    await pool.query('UPDATE applications SET signup_open=false WHERE id=$1', [open.id]);
    assert.equal((await requests.mine(ama.id, open.clientId, ama.actor)).state, 'closed');
    await assert.rejects(requests.ask(ama.id, open.clientId, { name: 'Ama' }, ama.actor), refused(409, 'application_signup_closed'));
    for (const id of ['no-such-app', 'accesslobby-web', 'Bad Id']) await assert.rejects(requests.mine(ama.id, id, ama.actor), refused(404, 'application_not_found'));
    await pool.query("UPDATE applications SET status='suspended' WHERE id=$1", [stock.id]);
    await assert.rejects(requests.mine(ama.id, stock.clientId, ama.actor), refused(404, 'application_not_found'));
  } finally { await close(); }
});

test('questions are limited for each person, exported to them and removed with the account (ENT-001)', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), requests = new ApplicationEntryRequestStore(pool);
  try {
    const owner = await person(pool), ama = await person(pool), made = [];
    for (let index = 0; index <= openEntryRequestLimit; index++) made.push(await app(pool, owner.id));
    const answers = await Promise.allSettled(made.map(item => requests.ask(ama.id, item.clientId, { name: 'Ama' }, ama.actor)));
    assert.equal(answers.filter(answer => answer.status === 'fulfilled').length, openEntryRequestLimit);
    assert(answers.some(answer => answer.status === 'rejected' && refused(429, 'too_many_entry_requests')(answer.reason)));
    const exported = (await new AccountExportStore(pool).export(ama.id, ama.actor)).entryRequests;
    assert.equal(exported.length, openEntryRequestLimit);
    assert.deepEqual([exported[0]!.applicationName, exported[0]!.name, exported[0]!.declinedAt], ['Stock room', 'Ama', null]);
    const db = await pool.connect();
    try { await suspendForDeletion(db, ama.id, 'active', owner.id, 'REMOVE-AMA'); } finally { db.release(); }
    assert.equal((await pool.query('SELECT 1 FROM application_entry_requests')).rowCount, 0);
  } finally { await close(); }
});
