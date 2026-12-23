import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AccessRequestStore } from '../src/access-requests.js';
import { AccountConnectionsStore } from '../src/account-connections.js';
import { AccountExportStore, accountExportContract } from '../src/account-export.js';
import { DelegationStore } from '../src/delegations.js';
import { ExternalParticipantStore } from '../src/external-participants.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OperatorError } from '../src/operators.js';
import { JobRuleStore } from '../src/job-rules.js';
import { PeerSessions } from '../src/peer-sessions.js';
import { companyAccessFixture } from './company-access-fixture.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const refusal = (status: number, code: string) => (error: unknown) =>
  error instanceof OperatorError && error.status === status && error.code === code;

async function fixture() {
  const f = await openIsolatedDatabase();
  const issuer = 'https://export.fixture.invalid/realms/owned';
  const identities = new PostgresIdentityStore(f.pool);
  const web = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
  const person = await identities.resolve(web);
  const otherWeb = { ...web, subject: randomUUID(), sid: randomUUID() };
  const other = await identities.resolve(otherWeb);
  return { f, issuer, web, person, other, otherWeb, store: new AccountExportStore(f.pool),
    connections: new AccountConnectionsStore(f.pool), peers: new PeerSessions(f.pool, issuer, async () => true) };
}

test('the export holds the person\'s own record and nothing that identifies a session or another person', async () => {
  const { f, web, person, other, otherWeb, store, connections, peers } = await fixture();
  try {
    const orgId = randomUUID();
    await f.pool.query("INSERT INTO organizations(id,name,created_by) VALUES($1,'Harbour Clinic',$2)", [orgId, other.id]);
    await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'owner','active'),($1,$3,'member','active')", [orgId, other.id, person.id]);
    const unitId = randomUUID();
    await f.pool.query("INSERT INTO organization_units(id,organization_id,kind,name,created_by) VALUES($1,$2,'team','Night nurses',$3)", [unitId, orgId, other.id]);
    await f.pool.query('INSERT INTO organization_unit_members(id,unit_id,organization_id,person_id,added_by,is_lead) VALUES($1,$2,$3,$4,$5,true)',
      [randomUUID(), unitId, orgId, person.id, other.id]);
    const app = { ...web, client: 'matlao-web', sid: randomUUID() };
    await connections.record(person.id, app);
    await peers.issue(app, person.id);
    await connections.record(other.id, { ...otherWeb, client: 'enben-notes' });

    const result = await store.export(person.id, web);
    assert.equal(result.contract, accountExportContract);
    assert.equal(result.truncated, false);
    assert.equal(result.person.id, person.id);
    assert.equal(result.person.status, 'active');
    assert.deepEqual(result.signInLinks.map(link => link.subject), [web.subject]);
    assert.deepEqual(result.organizations.map(org => [org.name, org.role, org.status]), [['Harbour Clinic', 'member', 'active']]);
    assert.deepEqual(result.organizationUnits.map(unit => [unit.organizationName, unit.kind, unit.name, unit.lead, unit.endedAt]),
      [['Harbour Clinic', 'team', 'Night nurses', true, null]]);
    assert.deepEqual(result.connectedApps.map(item => item.clientId), ['matlao-web']);
    assert.deepEqual(result.favouriteApps, [], 'Favourites are part of the export (application-favourites test)');
    assert.equal(result.currentAppSessions.length, 1);
    assert.equal(result.currentAppSessions[0]!.clientId, 'matlao-web');

    const text = JSON.stringify(result);
    for (const secret of [web.sid, app.sid, other.id, otherWeb.subject]) assert(!text.includes(secret), 'No session ID or other person appears');
    assert(!/receipt_hash|"sid"/.test(text));
  } finally { await f.close(); }
});

test('only the person\'s own current first-party browser session can export', async () => {
  const { f, web, person, store } = await fixture();
  try {
    await assert.rejects(store.export(person.id, { ...web, client: 'matlao-web' }), refusal(401, 'account_session_unauthorized'));
    await assert.rejects(store.export(person.id, { ...web, expiresAt: now() - 1 }), refusal(401, 'account_session_unauthorized'));
    await assert.rejects(store.export(person.id, { ...web, subject: randomUUID() }), refusal(401, 'account_session_unauthorized'));
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [person.id]);
    await assert.rejects(store.export(person.id, web), refusal(403, 'identity_suspended'));
  } finally { await f.close(); }
});

test('the export holds the person\'s company access: requests, jobs, guest or supplier status and capabilities lent, never another person\'s id', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const f = await companyAccessFixture();
  try {
    const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
    const mia = randomUUID();
    await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [mia]);
    await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')", [f.companyA.id, mia]);
    await new JobRuleStore(f.pool).setJob(f.aOwner, f.companyA.id, f.james, { job: 'Sales' });
    await new ExternalParticipantStore(f.pool).setParticipation(f.aOwner, f.companyA.id, f.james,
      { kind: 'supplier', supplierName: 'Acme Print Ltd', sponsorPersonId: f.aOwner, endsAt: inDays(30) });
    await new AccessRequestStore(f.pool).request(f.james, f.a.id, { capability: 'studio.write', reason: 'Covering the spring catalogue', days: 30 });
    await f.assignments.addReason(f.aOwner, f.a.id, { termId: await f.termOf(f.a.id, f.aOwner), capability: 'studio.publish',
      expectedAuthorityRevision: await f.revisionOf(f.a.id, f.aOwner), expiresAt: inDays(60), source: { kind: 'direct' } });
    await new DelegationStore(f.pool).delegate(f.james, f.a.id, { delegatePersonId: mia, capability: 'studio.publish', endsAt: inDays(14), note: 'Holiday cover' });
    const actor = { issuer: 'https://export.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(),
      issuedAt: now(), expiresAt: now() + 300 };
    const miaSubject = randomUUID();
    await f.pool.query('INSERT INTO iam_subject_links(person_id,issuer,subject) VALUES($1,$3,$4),($2,$3,$5)', [f.james, mia, actor.issuer, actor.subject, miaSubject]);

    const result = await new AccountExportStore(f.pool).export(f.james, actor);
    assert.deepEqual(result.appAccessRequests.map(r => [r.organizationName, r.applicationName, r.capability, r.state, r.daysAsked]),
      [['Company A', 'Studio', 'studio.write', 'requested', 30]]);
    assert.deepEqual(result.jobs.map(j => [j.organizationName, j.job, j.endedAt]), [['Company A', 'Sales', null]]);
    assert.deepEqual(result.guestOrSupplier.map(p => [p.kind, p.supplierName, p.endedAt]), [['supplier', 'Acme Print Ltd', null]]);
    assert.deepEqual(result.capabilitiesLent.map(d => [d.direction, d.applicationName, d.capability, d.note]),
      [['lent', 'Studio', 'studio.publish', 'Holiday cover']]);
    const received = await new AccountExportStore(f.pool).export(mia, { ...actor, subject: miaSubject, sid: randomUUID() });
    assert.deepEqual(received.capabilitiesLent.map(d => d.direction), ['received']);
    assert.deepEqual([received.jobs, received.guestOrSupplier, received.appAccessRequests], [[], [], []]);
    const text = JSON.stringify(result);
    for (const id of [f.aOwner, mia, f.bOwner]) assert(!text.includes(id), 'No other person appears');
  } finally { await f.close(); }
});
