import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationStore } from '../src/applications.js';
import { AccountExportStore } from '../src/account-export.js';
import { companyTerms } from '../src/company-checks.js';
import { ExternalIdentityStore } from '../src/external-identities.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { OrganizationInstallationStore } from '../src/organization-installations.js';
import { OrganizationSharingStore } from '../src/organization-sharing.js';
import { OrganizationStore } from '../src/organizations.js';
import { SharingPermissionStore } from '../src/sharing-permissions.js';
import { hourlySharingRemoval, removeEndedSharing } from '../src/sharing-retention.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const fails = (status: number, code: string) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;

/** An outside company with one app that asks for work details, and a customer organization with an administrator and a member. */
async function fixture(work: 'optional' | 'needed') {
  const { pool, close } = await openIsolatedDatabase();
  const signIn = async (role?: string) => {
    const actor = { issuer: 'https://work.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
    const id = (await new PostgresIdentityStore(pool).resolve(actor)).id;
    if (role) await pool.query("INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES($1,$2,'test:work')", [id, role]);
    return { actor, id };
  };
  const [seller, boss, member, reviewer] = [await signIn(), await signIn(), await signIn(), await signIn('application_reviewer')];
  const organizations = new OrganizationStore(pool), company = await organizations.create(seller.id, 'Outside Tools'), customer = await organizations.create(boss.id, 'Customer Clinic');
  await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')", [customer.id, member.id]);
  const { id: app } = await new ApplicationStore(pool, ['accesslobby-web']).request(seller.id, { clientId: 'work-tools', name: 'Work tools', redirectUri: 'https://tools.example.test/callback',
    logoutUri: 'https://tools.example.test/', visibility: 'discoverable', admission: 'authenticated_open', organizationId: company.id });
  await pool.query("UPDATE applications SET trust_class='external',origin_verified_at=now(),origin_verified_host='tools.example.test' WHERE id=$1", [app]);
  await pool.query("UPDATE applications SET status='active',activated_at=now() WHERE id=$1", [app]);
  await new ExternalIdentityStore(pool).register(app);
  const store = new SharingPermissionStore(pool, new OperatorStore(pool)), sharing = new OrganizationSharingStore(pool, new OperatorStore(pool)), installations = new OrganizationInstallationStore(pool);
  await sharing.submit(seller.id, seller.actor, company.id, { legalName: 'Outside Tools Limited', website: 'example.test', privacyNoticeUrl: 'https://example.test/privacy', privacyContact: 'privacy@example.test', acceptedTerms: companyTerms.version });
  await sharing.review(reviewer.id, (await sharing.queue(reviewer.id, reviewer.actor)).checks[0]!.id, { decision: 'approved', reference: 'ticket:0' }, reviewer.actor);
  const propose = async (purpose = 'Open your team’s workspace.') => {
    const { id } = await store.propose(seller.id, seller.actor, app, { purposeCode: 'sign_in', purpose, name: 'none', email: 'none', work, neededReason: work === 'needed' ? 'The app opens a team workspace.' : null });
    await store.review(reviewer.id, id, { decision: 'approved', reference: 'ticket:1' }, reviewer.actor);
  };
  await propose();
  const install = async () => {
    const offered = (await installations.offer(seller.id, app, { customerOrganizationId: customer.id }, seller.actor)).installation;
    return (await installations.decide(boss.id, offered.id, { decision: 'accept', expectedRevision: offered.revision, workspaceBindingRef: 'clinic-42' }, boss.actor)).installation;
  };
  const decide = async (choice: 'allowed' | 'refused' | 'withdrawn', who = boss) => {
    const request = (await sharing.outsideApps(boss.id, boss.actor, customer.id)).applications[0]?.requests[0];
    return sharing.decideForOrganization(who.id, who.actor, customer.id, { applicationId: app, purposeCode: 'sign_in', requestId: request?.requestId ?? randomUUID(), wordingHash: request?.wordingHash ?? 'x', choice });
  };
  const screen = () => store.screen(member.id, member.actor, app, 'sign_in');
  const answer = async (organizationId: string | null, choice: 'allowed' | 'refused' = 'allowed') => {
    const shown = await screen();
    return store.decide(member.id, member.actor, app, 'sign_in', { requestId: shown.requestId, wordingHash: shown.wordingHash, choice, name: false, email: false, organizationId });
  };
  return { pool, close, seller, boss, member, company, customer, app, store, sharing, installations, propose, install, decide, screen, answer, release: () => store.release(member.id, app, 'sign_in') };
}

test('work details need the organization and then the person, and name one organization only', async () => {
  const f = await fixture('optional');
  try {
    assert.deepEqual((await f.screen()).organizations, []);
    await assert.rejects(f.answer(f.customer.id), fails(409, 'organization_not_allowed'));
    // Confirming the installation alone allows nothing.
    await f.install();
    assert.deepEqual((await f.screen()).organizations, []);
    await assert.rejects(f.decide('allowed', f.member), fails(404, 'organization_not_found'));
    await assert.rejects(f.sharing.outsideApps(f.seller.id, f.seller.actor, f.customer.id), fails(404, 'organization_not_found'));
    assert.equal((await f.decide('allowed')).changed, true);
    assert.equal((await f.decide('allowed')).changed, false);
    // The organization's yes shares nothing until the person agrees.
    assert.deepEqual(await f.release(), { state: 'not_asked', name: false, email: false, work: null });
    const shown = await f.screen();
    assert.deepEqual(shown.organizations, [{ id: f.customer.id, name: 'Customer Clinic', role: 'member' }]);
    assert(shown.wording.includes('Your work details'));
    await assert.rejects(f.answer(f.company.id), fails(409, 'organization_not_allowed'));
    await f.answer(null);
    assert.deepEqual(await f.release(), { state: 'allowed', name: false, email: false, work: null });
    await f.answer(f.customer.id);
    assert.deepEqual(await f.release(), { state: 'allowed', name: false, email: false, work: { organization: 'Customer Clinic', role: 'member', workspace: 'clinic-42' } });
    const mine = (await f.store.mine(f.member.id, f.member.actor)).permissions[0]!;
    assert.equal(mine.organization, 'Customer Clinic'); assert(mine.askAgainAt);
    assert.equal((await new AccountExportStore(f.pool).export(f.member.id, f.member.actor)).sharingDecisions.at(-1)!.sharedOrganization, 'Customer Clinic');
    // Sharing without work details again asks the company to delete them.
    await new ExternalIdentityStore(f.pool).subjectFor(f.member.id, f.app);
    await f.answer(null);
    assert.equal((await f.sharing.stops(f.seller.id, f.seller.actor, f.company.id)).stops.length, 1);
    await f.answer(f.customer.id);
    assert.equal((await f.sharing.stops(f.seller.id, f.seller.actor, f.company.id)).stops.length, 0, 'Shared again, so nothing to delete');
    await f.answer(null);
    assert.deepEqual((await f.sharing.stops(f.seller.id, f.seller.actor, f.company.id)).stops.map(stop => [stop.everything, stop.work, stop.name]), [[false, true, false]]);
  } finally { await f.close(); }
});

test('work details stop at once when the organization stops, the person leaves, the app is removed or the request changes', async () => {
  const f = await fixture('needed');
  try {
    const installation = await f.install(); await f.decide('allowed');
    await assert.rejects(f.answer(null), fails(400, 'needed_item_missing'));
    await f.answer(f.customer.id);
    const state = async () => (await f.release()).state;
    assert.equal(await state(), 'allowed');
    await f.decide('withdrawn');
    assert.equal(await state(), 'organization_ended');
    assert.equal((await f.release()).work, null);
    assert.equal((await f.pool.query('SELECT 1 FROM external_session_endings WHERE person_id=$1', [f.member.id])).rowCount, 1, 'Members’ sign-ins end');
    assert.equal((await f.decide('withdrawn')).changed, false);
    await f.decide('allowed');
    assert.equal(await state(), 'allowed');

    await f.pool.query("UPDATE organization_memberships SET status='removed',ended_at=now() WHERE person_id=$1", [f.member.id]);
    assert.equal(await state(), 'organization_ended');
    await f.pool.query("UPDATE organization_memberships SET status='active',ended_at=NULL WHERE person_id=$1", [f.member.id]);
    assert.equal(await state(), 'allowed');

    // A guest's end date ends it with no write to the membership.
    const guest = (endsAt: string) => f.pool.query(`INSERT INTO organization_external_participants(id,organization_id,term_id,kind,sponsor_person_id,set_by,set_at,ends_at)
      SELECT gen_random_uuid(),organization_id,id,'guest',$1,$1,now()-interval '9 days',${endsAt} FROM organization_membership_periods WHERE person_id=$2 AND ended_at IS NULL`, [f.boss.id, f.member.id]);
    const ordinary = () => f.pool.query("UPDATE organization_external_participants SET ended_at=now(),end_reason='made_member' WHERE ended_at IS NULL");
    await guest("now()+interval '1 day'");
    assert.equal(await state(), 'allowed');
    await ordinary(); await guest("now()-interval '1 day'");
    assert.equal(await state(), 'organization_ended');
    await ordinary();
    assert.equal(await state(), 'allowed');

    // A changed request needs both answers again.
    await f.propose('Open your team’s workspace and its calendar.');
    assert.equal(await state(), 'request_changed');
    assert.equal((await f.sharing.outsideApps(f.boss.id, f.boss.actor, f.customer.id)).applications[0]!.requests[0]!.choice, 'request_changed');
    await assert.rejects(f.answer(f.customer.id), fails(409, 'organization_not_allowed'));
    await f.decide('allowed'); await f.answer(f.customer.id);
    assert.equal(await state(), 'allowed');

    // Removing the app ends it, and installing it again does not bring the old yes back.
    await f.installations.end(f.boss.id, installation.id, { expectedRevision: installation.revision }, f.boss.actor);
    assert.equal(await state(), 'organization_ended');
    await f.install();
    assert.equal(await state(), 'organization_ended');
    await f.decide('allowed');
    assert.equal(await state(), 'allowed');
    for (const sql of ['DELETE FROM organization_sharing_decisions', "UPDATE organization_sharing_decisions SET choice='allowed'", 'TRUNCATE organization_sharing_decisions CASCADE']) await assert.rejects(f.pool.query(sql), /append-only|permission denied/);
  } finally { await f.close(); }
});

test('when the organization stops or removes the app, the company must delete its members’ work details', async () => {
  const f = await fixture('optional');
  try {
    const list = async () => (await f.sharing.stops(f.seller.id, f.seller.actor, f.company.id)).stops;
    const due = async () => (await list()).map(stop => [stop.organizationAnswer, stop.everything, stop.name, stop.email, stop.work]);
    const confirm = async () => (await f.sharing.confirmDeleted(f.seller.id, f.seller.actor, f.company.id, { stops: (await list()).map(({ applicationId, purposeCode, version, organizationAnswer, stay, subject }) =>
      ({ applicationId, purposeCode, version, organizationAnswer, stay, subject })) })).confirmed;
    const installation = await f.install(); await f.decide('allowed');
    // A member who shares without work details, or whose app never got a private ID, leaves nothing to delete.
    await f.answer(null); await f.decide('withdrawn');
    assert.deepEqual(await due(), []);
    await f.decide('allowed'); await f.answer(f.customer.id); await f.decide('withdrawn');
    assert.deepEqual(await due(), []);
    await f.decide('allowed');
    const { subject } = await new ExternalIdentityStore(f.pool).subjectFor(f.member.id, f.app);
    assert.deepEqual(await due(), []);

    await f.decide('withdrawn');
    assert.deepEqual(await due(), [[5, false, false, false, true]]);
    const [stop] = await list();
    assert.equal(stop!.subject, subject);
    assert.equal(Date.parse(stop!.deleteBy) - Date.parse(stop!.stoppedAt), 30 * 86_400_000);
    assert.deepEqual((await f.sharing.company(f.seller.id, f.seller.actor, f.company.id)).stops, { open: 1, overdue: 0 });
    // Refusing afterwards keeps the first date; allowing again cancels it.
    await f.decide('refused');
    assert.deepEqual(await list(), [stop]);
    await f.decide('allowed');
    assert.deepEqual(await due(), []);

    // Stopping again is a new stop, and each is stated once.
    await f.decide('withdrawn');
    assert.deepEqual(await due(), [[8, false, false, false, true]]);
    await assert.rejects(f.sharing.confirmDeleted(f.seller.id, f.seller.actor, f.company.id, { stops: [{ applicationId: stop!.applicationId, purposeCode: stop!.purposeCode, version: stop!.version,
      organizationAnswer: stop!.organizationAnswer, stay: null, subject }] }), fails(409, 'sharing_stops_changed'));
    assert.equal(await confirm(), 1);
    assert.deepEqual(await due(), []);

    // Removing the app counts as stopping, also after an earlier statement.
    await f.decide('allowed');
    await f.installations.end(f.boss.id, installation.id, { expectedRevision: installation.revision }, f.boss.actor);
    assert.deepEqual(await due(), [[10, false, false, false, true]]);
    // The member stopping later is its own stop. The organization's keeps its earlier date.
    const before = (await list())[0]!;
    await f.answer(null, 'refused');
    assert.deepEqual((await due()).map(item => item.slice(0, 2)), [[10, false], [0, true]]);
    assert.equal((await list())[0]!.deleteBy, before.deleteBy);
    assert.equal(await confirm(), 2);
    assert.deepEqual(await due(), []);
    for (const sql of ['DELETE FROM organization_stop_deletions', 'UPDATE organization_stop_deletions SET version=1', 'TRUNCATE organization_stop_deletions']) await assert.rejects(f.pool.query(sql), /append-only|permission denied/);
  } finally { await f.close(); }
});

test('an organization answers the exact words it was shown', async () => {
  const f = await fixture('optional');
  try {
    await f.install();
    const { requestId, wordingHash, wording } = (await f.sharing.outsideApps(f.boss.id, f.boss.actor, f.customer.id)).applications[0]!.requests[0]!;
    assert(wording.startsWith('Outside Tools Limited asks Customer Clinic'));
    const body = { applicationId: f.app, purposeCode: 'sign_in', requestId, wordingHash, choice: 'allowed' };
    const send = (over: object) => f.sharing.decideForOrganization(f.boss.id, f.boss.actor, f.customer.id, { ...body, ...over });
    await assert.rejects(send({ wordingHash: '0'.repeat(64) }), fails(409, 'sharing_request_changed'));
    await assert.rejects(send({ choice: 'withdrawn' }), fails(404, 'organization_sharing_not_found'));
    for (const bad of [{ choice: 'maybe' }, { applicationId: 'x' }, { extra: true }]) await assert.rejects(send(bad), fails(400, 'invalid_organization_sharing'));
    await send({ choice: 'refused' });
    assert.deepEqual((await f.screen()).organizations, []);
    await assert.rejects(f.sharing.decideForOrganization(f.seller.id, f.seller.actor, f.company.id, body), fails(404, 'organization_sharing_not_found'));
  } finally { await f.close(); }
});

test('when a member leaves or a guest\'s end date passes, the company must delete their work details', async () => {
  const f = await fixture('optional');
  try {
    const list = async () => (await f.sharing.stops(f.seller.id, f.seller.actor, f.company.id)).stops;
    const confirm = async (stops: Awaited<ReturnType<typeof list>>) => (await f.sharing.confirmDeleted(f.seller.id, f.seller.actor, f.company.id, { stops: stops.map(({ applicationId, purposeCode, version, organizationAnswer, stay, subject }) =>
      ({ applicationId, purposeCode, version, organizationAnswer, stay, subject })) })).confirmed;
    const membership = (status: string) => f.pool.query("UPDATE organization_memberships SET status=$2,ended_at=CASE WHEN $2='active' THEN NULL ELSE now() END WHERE person_id=$1", [f.member.id, status]);
    await f.install(); await f.decide('allowed'); await new ExternalIdentityStore(f.pool).subjectFor(f.member.id, f.app); await f.answer(f.customer.id);
    assert.deepEqual(await list(), []);

    await membership('left');
    const [gone] = await list();
    assert.deepEqual([gone!.organizationAnswer, gone!.everything, gone!.work, gone!.name], [0, false, true, false]);
    assert.match(gone!.stay!, /^[0-9a-f]{32}$/);
    const period = (await f.pool.query('SELECT id FROM organization_membership_periods WHERE person_id=$1', [f.member.id])).rows[0].id;
    assert(!JSON.stringify(gone).includes(period), 'Never an ID that another company could match');
    // The organization stopping afterwards adds no second line, and coming back cancels it.
    await f.decide('withdrawn'); assert.deepEqual(await list(), [gone]);
    await f.decide('allowed'); assert.equal((await list()).length, 1);
    await membership('active'); assert.deepEqual(await list(), []);
    await assert.rejects(confirm([gone!]), fails(409, 'sharing_stops_changed'));

    // Leaving again is a new stop with its own statement, which cannot be changed.
    await membership('removed');
    const again = await list(); assert.notEqual(again[0]!.stay, gone!.stay);
    await assert.rejects(confirm([gone!]), fails(409, 'sharing_stops_changed'));
    assert.equal(await confirm(again), 1); assert.equal(await confirm(again), 0); assert.deepEqual(await list(), []);
    for (const sql of ['DELETE FROM member_stop_deletions', 'UPDATE member_stop_deletions SET version=1', 'TRUNCATE member_stop_deletions']) await assert.rejects(f.pool.query(sql), /append-only|permission denied/);
    await membership('active');

    // A guest's end date counts without any write. A later date cancels it. Leaving afterwards keeps the first day.
    const guest = async (endsAt: string) => {
      await f.pool.query("UPDATE organization_external_participants SET ended_at=now(),end_reason='changed' WHERE ended_at IS NULL");
      await f.pool.query(`INSERT INTO organization_external_participants(id,organization_id,term_id,kind,sponsor_person_id,set_by,set_at,ends_at)
        SELECT gen_random_uuid(),organization_id,id,'guest',$1,$1,now()-interval '9 days',${endsAt} FROM organization_membership_periods WHERE person_id=$2 AND ended_at IS NULL`, [f.boss.id, f.member.id]);
    };
    await guest("clock_timestamp()+interval '300 milliseconds'"); assert.deepEqual(await list(), []);
    await new Promise(resolve => setTimeout(resolve, 350));
    const [expired] = await list(); assert.equal(expired!.work, true);
    await membership('left'); assert.deepEqual(await list(), [expired]);
    assert.equal(await confirm([expired!]), 1); assert.deepEqual(await list(), []);
    await membership('active'); await guest("now()+interval '5 days'"); assert.deepEqual(await list(), []);

    // An organization that stopped first keeps its own line when the member leaves later.
    await f.decide('withdrawn'); const first = await list(); assert.equal(first[0]!.stay, null);
    await membership('left'); assert.deepEqual(await list(), first);
  } finally { await f.close(); }
});

test('a decision about sharing is removed 3 years after it ended, and nothing earlier', async () => {
  const f = await fixture('optional');
  try {
    const installation = await f.install(); await f.decide('allowed');
    const request = (await f.pool.query('SELECT id FROM sharing_requests')).rows[0].id;
    // Dates are given in days before today; three years are at most 1096 days.
    const decided = (person: string, version: number, choice: string, daysAgo: number, organization: string | null = null, purpose = 'sign_in') => f.pool.query(`INSERT INTO sharing_decisions
      (person_id,application_id,purpose_code,version,request_id,choice,wording,language,decided_at,share_organization_id,ask_again_at)
      SELECT $1,$2,$3,$4,$5,$6,'Words shown.','en',t.at,$8::uuid,CASE WHEN $8::uuid IS NOT NULL THEN t.at+interval '365 days' END FROM (SELECT now()-make_interval(days=>$7) AS at) t`,
    [person, f.app, purpose, version, request, choice, daysAgo, organization]);
    const left = async (person: string) => (await f.pool.query<{ version: number }>('SELECT version FROM sharing_decisions WHERE person_id=$1 ORDER BY version', [person])).rows.map(row => row.version);
    const [stopped, standing, lapsed, closed] = [f.member.id, f.boss.id, f.seller.id, (await f.pool.query("INSERT INTO persons(id,status) VALUES(gen_random_uuid(),'active') RETURNING id")).rows[0].id];

    await decided(stopped, 1, 'allowed', 2000, f.customer.id); await decided(stopped, 2, 'withdrawn', 1200); await decided(stopped, 3, 'allowed', 1090); await decided(stopped, 4, 'withdrawn', 1000);
    // An old yes that asks for nothing extra stands until it is stopped. One with work details runs out by itself.
    await decided(standing, 1, 'allowed', 3000); await decided(lapsed, 1, 'allowed', 1400, f.customer.id); await decided(closed, 1, 'allowed', 3000);
    await f.pool.query(`INSERT INTO account_deletion_requests(id,person_id,requested_at,status,closed_by,closed_at,reference) VALUES($1,$2,now()-interval '1201 days','completed',$3,now()-interval '1200 days','ticket:9')`,
      [randomUUID(), closed, f.boss.id]);
    await f.pool.query('INSERT INTO sharing_uses(person_id,application_id,purpose_code) SELECT p,$2,$3 FROM unnest($1::uuid[]) p', [[stopped, closed], f.app, 'sign_in']);
    await f.pool.query('INSERT INTO sharing_deletions(person_id,application_id,purpose_code,version,organization_id,confirmed_by) VALUES($1,$2,$3,1,$4,$5),($1,$2,$3,3,$4,$5)', [stopped, f.app, 'sign_in', f.company.id, f.seller.id]);

    // Nobody can remove what is not due, or an ending before the yes it ended.
    for (const where of [`person_id='${standing}'`, `person_id='${lapsed}'`, `person_id='${stopped}' AND version=4`, `person_id='${stopped}' AND version=2`]) {
      await assert.rejects(f.pool.query(`DELETE FROM sharing_decisions WHERE ${where}`), /append-only|permission denied/, where);
    }
    assert.equal(await removeEndedSharing(f.pool), 3);
    assert.deepEqual([await left(stopped), await left(standing), await left(lapsed), await left(closed)], [[3, 4], [1], [1], []]);
    assert.deepEqual((await f.pool.query('SELECT version FROM sharing_deletions')).rows, [{ version: 3 }]);
    assert.deepEqual((await f.pool.query('SELECT person_id FROM sharing_uses')).rows, [{ person_id: stopped }]);
    assert.equal(await removeEndedSharing(f.pool), 0);

    // An organization's old answers go the same way; its standing one stays.
    const other = (await new OrganizationStore(f.pool).create(f.boss.id, 'Old customer')).id;
    const answered = (version: number, choice: string, daysAgo: number, organization = other) => f.pool.query(`INSERT INTO organization_sharing_decisions(organization_id,application_id,purpose_code,version,request_id,installation_id,choice,wording,decided_by,decided_at)
      VALUES($1,$2,'sign_in',$3,$4,$5,$6,'Words shown.',$7,now()-make_interval(days=>$8))`, [organization, f.app, version, request, installation.id, choice, f.boss.id, daysAgo]);
    await answered(1, 'allowed', 2000); await answered(2, 'withdrawn', 1200); await answered(3, 'allowed', 1150);
    assert.equal(await removeEndedSharing(f.pool), 2);
    assert.deepEqual((await f.pool.query('SELECT organization_id,version FROM organization_sharing_decisions ORDER BY version')).rows, [{ organization_id: f.customer.id, version: 1 }, { organization_id: other, version: 3 }]);

    // The worker does it at the first pass and then once an hour.
    let clock = 0; const pass = hourlySharingRemoval(() => clock);
    await decided(standing, 2, 'withdrawn', 1200);
    assert.equal(await pass(f.pool), 2);
    await decided(standing, 3, 'refused', 1190);
    assert.equal(await pass(f.pool), 0); clock = 3_600_000; assert.equal(await pass(f.pool), 1);
  } finally { await f.close(); }
});
