import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationStore } from '../src/applications.js';
import { companyTerms } from '../src/company-checks.js';
import { ExternalIdentityStore } from '../src/external-identities.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { OrganizationStore } from '../src/organizations.js';
import { SharingPermissionStore } from '../src/sharing-permissions.js';
import { parseStopReferences, SharingStopStore } from '../src/sharing-stops.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const fails = (status: number, code: string) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;

async function fixture() {
  const { pool, close } = await openIsolatedDatabase();
  const signIn = async (role?: string) => {
    const actor = { issuer: 'https://stops.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
    const id = (await new PostgresIdentityStore(pool).resolve(actor)).id;
    if (role) await pool.query("INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES($1,$2,'test:stops')", [id, role]);
    return { actor, id };
  };
  const [owner, person, other, reviewer] = [await signIn(), await signIn(), await signIn(), await signIn('application_reviewer')];
  const company = await new OrganizationStore(pool).create(owner.id, 'Outside Shop');
  const stranger = await new OrganizationStore(pool).create(other.id, 'Another company');
  await pool.query(`DO $$ DECLARE c text; BEGIN FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='applications'::regclass
    AND pg_get_constraintdef(oid) LIKE '%first_party%activated_at%' LOOP EXECUTE format('ALTER TABLE applications DROP CONSTRAINT %I',c); END LOOP; END $$`);
  const identities = new ExternalIdentityStore(pool), store = new SharingPermissionStore(pool, new OperatorStore(pool)), stops = new SharingStopStore(pool, new OperatorStore(pool));
  const check = async (legalName: string) => {
    await stops.submit(owner.id, owner.actor, company.id, { legalName, website: 'example.test', privacyNoticeUrl: 'https://example.test/privacy',
      privacyContact: 'privacy@example.test', acceptedTerms: companyTerms.version });
    await stops.review(reviewer.id, (await stops.queue(reviewer.id, reviewer.actor)).checks[0]!.id, { decision: 'approved', reference: 'ticket:0' }, reviewer.actor);
  };
  const app = async (clientId: string) => {
    const { id } = await new ApplicationStore(pool, ['accesslobby-web']).request(owner.id, { clientId, name: `App ${clientId}`, redirectUri: `https://${clientId}.example.test/callback`,
      logoutUri: `https://${clientId}.example.test/`, visibility: 'discoverable', admission: 'authenticated_open', organizationId: company.id });
    await pool.query("UPDATE applications SET trust_class='external',origin_verified_at=now(),origin_verified_host=$2 WHERE id=$1", [id, `${clientId}.example.test`]);
    await pool.query("UPDATE applications SET status='active',activated_at=now() WHERE id=$1", [id]);
    await identities.register(id);
    return id;
  };
  const ask = async (applicationId: string) => {
    const { id } = await store.propose(owner.id, owner.actor, applicationId, { purposeCode: 'orders', purpose: 'Send you news about your own orders.', name: 'optional', email: 'optional', work: 'none', neededReason: null });
    await store.review(reviewer.id, id, { decision: 'approved', reference: 'ticket:1' }, reviewer.actor);
  };
  const answer = async (applicationId: string, choice: 'allowed' | 'refused', name = false, email = false) => {
    const screen = await store.screen(person.id, person.actor, applicationId, 'orders');
    return store.decide(person.id, person.actor, applicationId, 'orders', { requestId: screen.requestId, wordingHash: screen.wordingHash, choice, name, email, organizationId: null });
  };
  const list = async () => (await stops.stops(owner.id, owner.actor, company.id)).stops;
  const reference = (stop: Awaited<ReturnType<typeof list>>[number]) => ({ applicationId: stop.applicationId, purposeCode: stop.purposeCode, version: stop.version, organizationAnswer: stop.organizationAnswer, subject: stop.subject });
  return { pool, close, owner, person, other, reviewer, company, stranger, identities, store, stops, check, app, ask, answer, list, reference };
}

test('the company learns by private ID who stopped, and states what it deleted', async () => {
  const f = await fixture();
  try {
    const app = await f.app('stop-shop');
    await f.check('Outside Shop Limited'); await f.ask(app);
    // Refusing without ever sharing, or stopping before the app got an ID, leaves nothing to delete.
    await f.answer(app, 'refused'); await f.answer(app, 'allowed'); await f.store.withdraw(f.person.id, f.person.actor, app, 'orders');
    assert.deepEqual(await f.list(), []);
    await f.answer(app, 'allowed', true, true);
    const { subject } = await f.identities.subjectFor(f.person.id, app);
    assert.deepEqual(await f.list(), []);

    // Sharing less: only the dropped item is due.
    await f.answer(app, 'allowed', false, true);
    let open = await f.list();
    assert.deepEqual(open.map(item => [item.subject, item.everything, item.name, item.email, item.overdue]), [[subject, false, true, false, false]]);
    assert.equal(Date.parse(open[0]!.deleteBy) - Date.parse(open[0]!.stoppedAt), 30 * 86_400_000);
    // Sharing it again: nothing is due.
    await f.answer(app, 'allowed', true, true);
    assert.deepEqual(await f.list(), []);

    const endings = async () => (await f.pool.query('SELECT 1 FROM external_session_endings WHERE person_id=$1 AND application_id=$2', [f.person.id, app])).rowCount;
    const before = await endings();
    await f.store.withdraw(f.person.id, f.person.actor, app, 'orders');
    assert.equal(await endings(), before! + 1, 'The app is also told to end its session');
    open = await f.list();
    assert.deepEqual(open.map(item => [item.subject, item.everything]), [[subject, true]]);
    assert(!JSON.stringify(await f.stops.stops(f.owner.id, f.owner.actor, f.company.id)).includes(f.person.id), 'Never the person’s AccessLobby ID');
    assert.deepEqual((await f.stops.company(f.owner.id, f.owner.actor, f.company.id)).stops, { open: 1, overdue: 0 });
    const own = async () => (await f.store.mine(f.person.id, f.person.actor)).permissions[0]!;
    assert.deepEqual([(await own()).deleteBy, (await own()).deletedAt, (await own()).privacyContact], [open[0]!.deleteBy, null, 'privacy@example.test']);

    const body = { stops: open.map(f.reference) };
    await assert.rejects(f.stops.stops(f.person.id, f.person.actor, f.company.id), fails(404, 'organization_not_found'));
    await assert.rejects(f.stops.confirmDeleted(f.other.id, f.other.actor, f.stranger.id, body), fails(409, 'sharing_stops_changed'));
    await assert.rejects(f.stops.confirmDeleted(f.owner.id, f.owner.actor, f.company.id, { stops: [{ ...body.stops[0]!, version: 1 }] }), fails(409, 'sharing_stops_changed'));
    assert.equal((await f.stops.confirmDeleted(f.owner.id, f.owner.actor, f.company.id, body)).confirmed, 1);
    assert.equal((await f.stops.confirmDeleted(f.owner.id, f.owner.actor, f.company.id, body)).confirmed, 0);
    assert.deepEqual(await f.list(), []);
    assert((await own()).deletedAt);
    for (const sql of ['DELETE FROM sharing_deletions', 'UPDATE sharing_deletions SET version=1', 'TRUNCATE sharing_deletions']) await assert.rejects(f.pool.query(sql), /append-only|permission denied/);

    // Allowing and stopping again is a new stop.
    await f.answer(app, 'allowed', false, true); await f.answer(app, 'refused');
    assert.deepEqual((await f.list()).map(item => item.everything), [true]);
  } finally { await f.close(); }
});

test('a deleted account counts as stopping, and reviewers see companies that are late', async () => {
  const f = await fixture();
  try {
    const app = await f.app('late-shop');
    await f.check('Outside Shop Limited'); await f.ask(app); await f.answer(app, 'allowed', false, true); await f.identities.subjectFor(f.person.id, app);
    assert.deepEqual(await f.list(), []);
    await f.pool.query(`INSERT INTO account_deletion_requests(id,person_id,requested_at,status,closed_by,closed_at,reference)
      VALUES($1,$2,now()-interval '32 days','completed',$3,now()-interval '31 days','ticket:9')`, [randomUUID(), f.person.id, f.reviewer.id]);
    // The app got its ID after that date in this shortened test, so move it back too.
    await f.pool.query("UPDATE external_subject_uses SET first_used_at=now()-interval '40 days'");
    assert.deepEqual((await f.list()).map(item => [item.everything, item.overdue]), [[true, true]]);
    const { overdue } = await f.stops.queue(f.reviewer.id, f.reviewer.actor);
    assert.deepEqual(overdue.map(item => [item.organization.id, item.waiting]), [[f.company.id, 1]]);
    assert(!JSON.stringify(overdue).includes('alx_'));
    await assert.rejects(f.stops.queue(f.owner.id, f.owner.actor), fails(403, 'operator_access_denied'));
  } finally { await f.close(); }
});

test('approving a company joins its apps under one private ID, and the screen says so', async () => {
  const f = await fixture();
  try {
    const [first, second] = [await f.app('first-shop'), await f.app('second-shop')];
    assert.notEqual((await f.identities.subjectFor(f.person.id, first)).subject, (await f.identities.subjectFor(f.person.id, second)).subject);
    await f.check('Outside Shop Limited'); await f.ask(first);
    const joined = (await f.identities.subjectFor(f.person.id, first)).subject;
    assert.equal((await f.identities.subjectFor(f.person.id, second)).subject, joined);
    assert((await f.store.screen(f.person.id, f.person.actor, first, 'orders')).wording.includes('get the same private ID: App second-shop.'));
    // The yearly check with a new name keeps the IDs.
    await f.check('Outside Shop Group Limited');
    assert.equal((await f.identities.subjectFor(f.person.id, first)).subject, joined);
    assert.deepEqual((await f.pool.query('SELECT legal_name FROM external_companies')).rows, [{ legal_name: 'Outside Shop Group Limited' }]);
  } finally { await f.close(); }
});

test('a deletion statement names exact stops', () => {
  const stop = { applicationId: randomUUID(), purposeCode: 'orders', version: 1, organizationAnswer: 0, subject: `alx_${'a'.repeat(43)}` };
  assert.equal(parseStopReferences({ stops: [stop] }).length, 1);
  for (const bad of [null, {}, { stops: [] }, { stops: [stop, stop] }, { stops: Array(101).fill(stop) }, { stops: [{ ...stop, personId: randomUUID() }] }, { stops: [{ ...stop, version: 0 }] }, { stops: [{ ...stop, organizationAnswer: -1 }] }, { stops: [{ ...stop, subject: 'x' }] }, { stops: [stop], all: true }]) {
    assert.throws(() => parseStopReferences(bad), fails(400, 'invalid_sharing_stops'));
  }
});
