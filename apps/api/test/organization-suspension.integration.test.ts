import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AccessReviewScheduler } from '../src/access-review-scheduler.js';
import { AccessReviewStore } from '../src/access-reviews.js';
import { ApplicationReadinessStore } from '../src/application-readiness.js';
import { ApplicationReviewStore } from '../src/application-reviews.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OperatorStore } from '../src/operators.js';
import { OrganizationAccessCheck } from '../src/organization-access.js';
import { proofHost } from '../src/origin-proof.js';
import { OrganizationSuspensionStore, shownReason } from '../src/organization-suspension.js';
import { companyAccessFixture } from './company-access-fixture.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: any) => error?.status === status && error?.code === code;
const issuer = 'https://iam.standing.example.test/realms/accesslobby-first-party';
const suspend = { status: 'suspended', reason: 'fraud', reference: 'case:41', expectedVersion: '0', confirmationName: 'Company A' };
const lift = { status: 'active', reason: null, reference: 'case:42', expectedVersion: '1', confirmationName: null };

async function fixture() {
  const f = await companyAccessFixture(), operators = new OperatorStore(f.pool), store = new OrganizationSuspensionStore(f.pool, operators);
  const now = Math.floor(Date.now() / 1000), staff = randomUUID(), second = randomUUID(), reader = randomUUID(), platformOwner = randomUUID();
  const auth = (person: string, client = 'accesslobby-web', acr = '2'): AuthenticatedSubject =>
    ({ issuer, subject: person, client, sid: `sid-${person}`, issuedAt: now - 1, expiresAt: now + 600, acr });
  await f.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[staff, second, reader, platformOwner]]);
  await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) SELECT $1,p::text,p FROM unnest($2::uuid[]) p',
    [issuer, [staff, second, reader, platformOwner, f.aOwner, f.james, f.bOwner, f.publisherOwner]]);
  for (const [person, role] of [[staff, 'identity_operator'], [second, 'identity_operator'], [reader, 'support_reader'], [platformOwner, 'platform_owner']] as const) {
    await manageOperatorRole(f.pool, person, 'grant', role, 'standing-fixture');
  }
  const change = (body: unknown, person = staff, org = f.companyA.id) => store.change(person, org, body, auth(person));
  return { ...f, operators, store, auth, change, staff, second, reader, platformOwner };
}

test('only an identity operator with a fresh second step suspends, on the state they saw and with the typed name (ORG-003)', live, async () => {
  const f = await fixture();
  try {
    const status = async () => (await f.pool.query('SELECT status FROM organizations WHERE id=$1', [f.companyA.id])).rows[0].status;
    for (const person of [f.reader, f.platformOwner, f.aOwner, f.james]) await assert.rejects(f.change(suspend, person), refused(403, 'operator_access_denied'));
    await assert.rejects(f.store.change(f.staff, f.companyA.id, suspend, f.auth(f.staff, 'accesslobby-web', '1')), refused(403, 'operator_step_up_required'));
    await assert.rejects(f.store.detail(f.aOwner, f.companyA.id, f.auth(f.aOwner)), refused(403, 'operator_access_denied'));
    for (const body of [null, {}, { ...suspend, extra: 1 }, { ...suspend, reason: 'dislike' }, { ...suspend, reason: null }, { ...suspend, reference: 'a b' },
      { ...suspend, expectedVersion: 0 }, { ...suspend, confirmationName: null }, { ...suspend, status: 'gone' }, { ...lift, reason: 'fraud' }, { ...lift, confirmationName: 'Company A' }]) {
      await assert.rejects(f.change(body), refused(400, 'invalid_organization_suspension'), JSON.stringify(body));
    }
    await assert.rejects(f.change({ ...suspend, confirmationName: 'Company B' }), refused(409, 'organization_name_mismatch'));
    await assert.rejects(f.change({ ...suspend, expectedVersion: '3' }), refused(409, 'stale_organization_suspension'));
    for (const id of [randomUUID(), 'x']) await assert.rejects(f.change(suspend, f.staff, id), refused(404, 'organization_not_found'));
    assert.equal(await status(), 'active');

    const before = await f.store.detail(f.reader, f.companyA.id, f.auth(f.reader));
    assert.deepEqual([before.organization.status, before.organization.version, before.permission, before.changes, before.reach],
      ['active', '0', 'role_required', [], { members: 2, installations: 1, services: 0, applications: 0 }]);
    const first = await f.change(suspend);
    assert.deepEqual([first.changed, first.organization], [true, { id: f.companyA.id, status: 'suspended', version: '1' }]);
    assert.deepEqual([(await f.change(suspend)).changed, await status()], [false, 'suspended'], 'the same request sent twice is confirmed, not repeated');
    await assert.rejects(f.change({ ...suspend, reference: 'case:43' }), refused(409, 'stale_organization_suspension'));
    const shown = await f.store.detail(f.staff, f.companyA.id, f.auth(f.staff));
    assert.equal(shown.permission, 'allowed');
    assert.deepEqual(shown.changes.map(({ changedAt: _at, ...row }) => row), [{ version: '1', status: 'suspended', reason: 'fraud', reference: 'case:41', changedBy: f.staff }]);

    // An operator who works for the company can't lift what a colleague decided.
    await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')", [f.companyA.id, f.second]);
    await assert.rejects(f.change(lift, f.second), refused(403, 'own_organization_suspension'));
    assert.equal((await f.store.detail(f.second, f.companyA.id, f.auth(f.second))).permission, 'own_organization');
    assert.equal((await f.change(lift)).organization.status, 'active');
    // An old page cannot bring the suspension back or lift a newer one.
    await assert.rejects(f.change(suspend), refused(409, 'stale_organization_suspension'));
    assert.equal((await f.change({ ...suspend, reason: 'legal_request', expectedVersion: '2' })).organization.version, '3');
    await assert.rejects(f.change(lift), refused(409, 'stale_organization_suspension'));

    assert.deepEqual((await f.pool.query("SELECT actor_person_id,action,target_id,reference FROM operator_audit_events WHERE target_type='organization' ORDER BY id")).rows.map(row => Object.values(row)),
      [[f.staff, 'operator.organization.suspended', f.companyA.id, 'case:41'], [f.staff, 'operator.organization.reinstated', f.companyA.id, 'case:42'],
        [f.staff, 'operator.organization.suspended', f.companyA.id, 'case:41']]);
    // Decisions are never changed or removed. The runtime role has no DELETE at all.
    await assert.rejects(f.pool.query("UPDATE organization_standing_changes SET reason='other'"), (e: any) => e.code === '55000');
    await assert.rejects(f.pool.query('DELETE FROM organization_standing_changes'), (e: any) => ['55000', '42501'].includes(e.code));
  } finally { await f.close(); }
});

test('while suspended the company does nothing, its people keep their accounts, and lifting brings everything back (ORG-003)', live, async () => {
  const f = await fixture();
  try {
    const client = (await f.pool.query<{ client_id: string }>('SELECT client_id FROM applications WHERE id=$1', [f.app.id])).rows[0]!.client_id;
    await f.pool.query('INSERT INTO application_members(application_id,person_id) VALUES($1,$2)', [f.app.id, f.james]);
    await f.apps.grant(f.publisherOwner, f.app.id, f.james, undefined);
    for (const [installation, owner] of [[f.a, f.aOwner], [f.b, f.bOwner]] as const) {
      await f.assignments.addReason(owner, installation.id, { termId: await f.termOf(installation.id, owner), capability: 'studio.write',
        expectedAuthorityRevision: await f.revisionOf(installation.id, owner), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), source: { kind: 'direct' } });
    }
    const invited = randomUUID();
    await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [invited]);
    const invitation = await f.organizations.invite(f.aOwner, f.companyA.id, invited, 'member');
    const access = new OrganizationAccessCheck(f.pool);
    const may = async (installationId: string) => (await access.check(f.james, { installationId, capability: 'studio.write' }, f.auth(f.james, client), randomUUID())
      .then(answer => answer.decision as string, (error: any) => error.code as string));
    const names = async () => (await f.organizations.list(f.james)).contexts.flatMap(row => row.type === 'organization' ? [row.name] : []);
    const revision = async (kind: string, id: string) => Number((await f.pool.query('SELECT revision FROM authority_streams WHERE scope_kind=$1 AND scope_id=$2', [kind, id])).rows[0]?.revision ?? 0);
    const overview = (person: string) => f.organizations.readWorkspace(person, f.companyA.id, false, f.auth(person), async () => 'open');

    assert.deepEqual([await may(f.a.id), await may(f.b.id), await names(), await overview(f.james)], ['eligible', 'eligible', ['Company A', 'Company B'], 'open']);
    const active = await f.organizations.standing(f.aOwner, f.companyA.id, f.auth(f.aOwner));
    assert.deepEqual(active.organization, { id: f.companyA.id, name: 'Company A', role: 'owner', status: 'active', since: null, reason: null });
    const rows = () => f.pool.query(`SELECT (SELECT count(*) FROM organization_memberships WHERE status='active') AS m,(SELECT count(*) FROM organization_assignments WHERE ended_at IS NULL) AS a,
      (SELECT count(*) FROM organization_installations WHERE state='confirmed') AS i,(SELECT count(*) FROM organization_invitations WHERE status='pending') AS v`).then(result => result.rows[0]);
    const kept = await rows(), streams = [await revision('installation', f.a.id), await revision('installation', f.b.id), await revision('organization', f.companyA.id)];

    await f.change(suspend);
    assert.notEqual(await may(f.a.id), 'eligible');
    assert.equal(await may(f.b.id), 'eligible', 'the same person keeps their work for another company');
    const list = await f.organizations.list(f.james);
    assert.deepEqual(await names(), ['Company B']);
    assert.deepEqual(list.suspendedOrganizations.map(({ since, ...row }) => [row, typeof since]), [[{ id: f.companyA.id, name: 'Company A', role: 'member' }, 'string']]);
    assert.deepEqual((await f.organizations.list(f.bOwner)).suspendedOrganizations, [], 'nobody outside the company is told');
    for (const person of [f.aOwner, f.james]) await assert.rejects(overview(person), refused(404, 'organization_not_found'));
    await assert.rejects(f.organizations.invite(f.aOwner, f.companyA.id, randomUUID(), 'member'), refused(404, 'organization_not_found'));
    await assert.rejects(f.organizations.changeRole(f.aOwner, f.companyA.id, f.james, 'administrator'), refused(404, 'organization_not_found'));
    assert.deepEqual((await f.organizations.list(invited)).invitations, []);
    // Apps: the old answer leaves the company out, the newer one says what is the matter.
    assert.deepEqual((await f.organizations.activeMemberships(f.james)).map(row => row.name), ['Company B']);
    assert.deepEqual((await f.organizations.activeMemberships(f.james, undefined, true)).map(row => [row.name, row.organizationStatus]), [['Company A', 'suspended'], ['Company B', 'active']]);
    // An app that remembers answers is told to ask again, only for this company.
    assert.deepEqual([await revision('installation', f.a.id), await revision('installation', f.b.id), await revision('organization', f.companyA.id)], [streams[0]! + 1, streams[1], streams[2]! + 1]);
    assert.equal((await f.pool.query("SELECT kind FROM authority_events WHERE scope_kind='installation' AND scope_id=$1 ORDER BY revision DESC LIMIT 1", [f.a.id])).rows[0].kind, 'installation.organization_suspended');

    // Owners learn why; members learn that. Strangers learn nothing.
    assert.equal((await f.organizations.standing(f.aOwner, f.companyA.id, f.auth(f.aOwner))).organization.reason, 'fraud');
    const told = (await f.organizations.standing(f.james, f.companyA.id, f.auth(f.james))).organization;
    assert.deepEqual([told.status, told.reason, typeof told.since], ['suspended', null, 'string']);
    await assert.rejects(f.organizations.standing(f.bOwner, f.companyA.id, f.auth(f.bOwner)), refused(404, 'organization_not_found'));
    assert.deepEqual(await rows(), kept, 'nothing was ended');

    await f.change(lift);
    assert.deepEqual([await may(f.a.id), await names(), await overview(f.aOwner), await rows()], ['eligible', ['Company A', 'Company B'], 'open', kept]);
    assert.deepEqual((await f.organizations.list(invited)).invitations.map(row => row.id), [invitation.id]);
    assert.deepEqual((await f.organizations.list(f.james)).suspendedOrganizations, []);
  } finally { await f.close(); }
});

test('a member may leave a suspended company; nobody is removed from it and the last owner stays (ORG-003)', live, async () => {
  const f = await fixture();
  try {
    await f.change({ ...suspend, reason: 'legal_request' });
    assert.equal((await f.organizations.standing(f.aOwner, f.companyA.id, f.auth(f.aOwner))).organization.reason, null, 'the detail of a legal request is not passed on');
    assert.deepEqual(['fraud', 'other', 'legal_request', null].map(shownReason), ['fraud', null, null, null]);
    await assert.rejects(f.organizations.leaveOrRemove(f.aOwner, f.companyA.id, f.james, f.auth(f.aOwner)), refused(404, 'organization_not_found'));
    await assert.rejects(f.organizations.leaveOrRemove(f.aOwner, f.companyA.id, f.aOwner, f.auth(f.aOwner)), (error: any) => error.status === 409);
    await assert.rejects(f.organizations.leaveOrRemove(f.bOwner, f.companyA.id, f.bOwner, f.auth(f.bOwner)), refused(404, 'organization_not_found'));
    assert.equal((await f.organizations.leaveOrRemove(f.james, f.companyA.id, f.james, f.auth(f.james))).status, 'left');
    assert.deepEqual((await f.organizations.list(f.james)).suspendedOrganizations, []);
  } finally { await f.close(); }
});

test('an access review waits while nobody can answer it, and a week after (ORG-003)', live, async () => {
  const f = await fixture();
  try {
    const reviews = new AccessReviewStore(f.pool), scheduler = new AccessReviewScheduler(f.pool), term = await f.termOf(f.a.id, f.aOwner);
    await f.assignments.addReason(f.aOwner, f.a.id, { termId: term, capability: 'finance', expectedAuthorityRevision: await f.revisionOf(f.a.id, f.aOwner),
      expiresAt: new Date(Date.now() + 60 * 86_400_000).toISOString(), source: { kind: 'direct' } });
    const age = async (table: string, sql: string, values: unknown[]) => {
      await f.pool.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`); await f.pool.query(sql, values); await f.pool.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
    };
    await reviews.setSchedule(f.aOwner, f.a.id, { title: 'Monthly review', everyDays: 30, dueInDays: 7, onMissed: 'end' });
    await f.change(suspend);
    assert.deepEqual(await scheduler.runOnce(), { closed: 0, started: 0 }, 'no new review starts');
    await f.change(lift);
    assert.deepEqual(await scheduler.runOnce(), { closed: 0, started: 1 });
    await age('access_reviews', "UPDATE access_reviews SET created_at=now()-interval '20 days',due_at=now()-interval '13 days'", []);
    await f.change({ ...suspend, expectedVersion: '2' });
    assert.deepEqual(await scheduler.runOnce(), { closed: 0, started: 0 });
    await f.change({ ...lift, expectedVersion: '3' });
    assert.deepEqual(await scheduler.runOnce(), { closed: 0, started: 0 }, 'people get a week to answer');
    assert.equal((await f.reasons(f.a.id, term, 'finance')).length, 1);
    await age('organization_standing_changes', "UPDATE organization_standing_changes SET changed_at=changed_at-interval '8 days'", []);
    assert.deepEqual(await scheduler.runOnce(), { closed: 1, started: 0 });
    assert.equal((await f.reasons(f.a.id, term, 'finance')).length, 0);
  } finally { await f.close(); }
});

test('an app a suspended company asked for is not approved or activated until the suspension is lifted (ORG-003)', live, async () => {
  const f = await fixture();
  try {
    const reviewer = randomUUID(), clientId = `standing-${randomUUID().slice(0, 8)}`;
    await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [reviewer]);
    await manageOperatorRole(f.pool, reviewer, 'grant', 'application_reviewer', 'standing-fixture');
    const app = await f.apps.request(f.aOwner, { clientId, name: 'Counter', redirectUri: `https://${clientId}.example.test/callback`, logoutUri: `https://${clientId}.example.test/`,
      visibility: 'hidden', admission: 'grant_required', organizationId: f.companyA.id });
    await f.pool.query('UPDATE applications SET origin_verified_at=now(),origin_verified_host=$2 WHERE id=$1', [app.id, proofHost(`https://${clientId}.example.test/callback`)]);
    const reviews = new ApplicationReviewStore(f.pool, f.operators), readiness = new ApplicationReadinessStore(f.pool, f.operators);
    const { configurationHash } = (await reviews.detail(reviewer, app.id)).application, approve = { decision: 'approved', reference: 'review:9', configurationHash };
    await f.change(suspend);
    await assert.rejects(reviews.record(reviewer, app.id, approve), refused(409, 'application_review_unavailable'));
    assert.equal((await readiness.detail(reviewer, app.id)).prerequisites.ownerActive, false);
    await f.change(lift);
    await reviews.record(reviewer, app.id, approve);
    assert.equal((await readiness.detail(reviewer, app.id)).prerequisites.ownerActive, true);
  } finally { await f.close(); }
});
