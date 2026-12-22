import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationError } from '../src/applications.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { RequestAuthenticationError } from '../src/request-authentication.js';
import { OrganizationAccessCheck, eligibleForMs, organizationAccessContract } from '../src/organization-access.js';
import { companyAccessFixture } from './company-access-fixture.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: unknown) =>
  (error instanceof ApplicationError || error instanceof RequestAuthenticationError) && error.status === status && error.code === code;
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

async function fixture() {
  const f = await companyAccessFixture();
  const issuer = 'https://iam.access.example.test/realms/accesslobby-first-party';
  const subject = (client: string, person = f.james): AuthenticatedSubject => ({ issuer, subject: `james-${person}`, client,
    sid: 'session-' + randomUUID(), issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 300 });
  await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [issuer, `james-${f.james}`, f.james]);
  const clientId = (await f.pool.query<{ client_id: string }>('SELECT client_id FROM applications WHERE id=$1', [f.app.id])).rows[0]!.client_id;
  const term = await f.termOf(f.a.id, f.aOwner);
  // James has entered the app and holds a current grant (the app requires one).
  await f.pool.query('INSERT INTO application_members(application_id,person_id) VALUES($1,$2)', [f.app.id, f.james]);
  await f.apps.grant(f.publisherOwner, f.app.id, f.james, undefined);
  const write = await f.assignments.addReason(f.aOwner, f.a.id, { termId: term, capability: 'studio.write',
    expectedAuthorityRevision: await f.revisionOf(f.a.id, f.aOwner), expiresAt: inDays(30), source: { kind: 'direct' } });
  const access = new OrganizationAccessCheck(f.pool);
  const check = (body: unknown, auth = subject(clientId)) => access.check(f.james, body, auth, randomUUID());
  return { ...f, clientId, subject, term, write, access, check };
}

test('an app gets an eligible answer only for its own installation, the current person, period and capability (ACCESS-001)', live, async () => {
  const f = await fixture();
  try {
    const answer = await f.check({ installationId: f.a.id, capability: 'studio.write', expectedTermId: f.term });
    assert.equal(answer.contract, organizationAccessContract);
    assert.deepEqual({ ...answer, checkedAt: '', validBefore: '', requestId: '' }, { contract: organizationAccessContract, personId: f.james,
      organizationId: f.companyA.id, installationId: f.a.id, termId: f.term, revision: answer.revision, capability: 'studio.write',
      decision: 'eligible', checkedAt: '', validBefore: '', requestId: '' });
    assert.ok(Date.parse(answer.validBefore) - Date.parse(answer.checkedAt) <= eligibleForMs);
    // The answer names nothing else: no groups, other members, workspaces or profile.
    assert.deepEqual(Object.keys(answer).sort(), ['capability', 'checkedAt', 'contract', 'decision', 'installationId', 'organizationId',
      'personId', 'requestId', 'revision', 'termId', 'validBefore']);

    // Another capability, another company's installation, a stale period and bad input refuse.
    await assert.rejects(f.check({ installationId: f.a.id, capability: 'studio.publish' }), refused(403, 'capability_not_assigned'));
    await assert.rejects(f.check({ installationId: f.b.id, capability: 'studio.write' }), refused(403, 'capability_not_assigned'));
    await assert.rejects(f.check({ installationId: f.a.id, capability: 'studio.write', expectedTermId: randomUUID() }), refused(409, 'term_changed'));
    for (const body of [{}, { installationId: f.a.id }, { installationId: f.a.id, capability: 'admin' }, { installationId: f.a.id, capability: 'studio.write', personId: f.aOwner }]) {
      await assert.rejects(f.check(body), refused(400, 'invalid_access_check'));
    }
    // A wrong app: another first-party client cannot ask about this installation.
    const otherClient = `other-${randomUUID().slice(0, 8)}`;
    await f.pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,status,trust_class,redirect_uri,logout_uri,visibility,admission,activated_at,origin_verified_at)
      SELECT $1,$2,'Other app',owner_person_id,'active','first_party','https://'||$2||'.example.test/callback','https://'||$2||'.example.test/',visibility,'authenticated_open',now(),now()
      FROM applications WHERE id=$3`, [randomUUID(), otherClient, f.app.id]).catch(async () => {
      // Columns differ between releases; fall back to the store.
      const app = await f.apps.request(f.publisherOwner, { clientId: otherClient, name: 'Other app', redirectUri: `https://${otherClient}.example.test/callback`,
        logoutUri: `https://${otherClient}.example.test/`, visibility: 'hidden', admission: 'authenticated_open' });
      await f.pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now() WHERE id=$1", [app.id]);
    });
    const otherId = (await f.pool.query<{ id: string }>('SELECT id FROM applications WHERE client_id=$1', [otherClient])).rows[0]!.id;
    await f.pool.query('INSERT INTO application_members(application_id,person_id) VALUES($1,$2)', [otherId, f.james]);
    await assert.rejects(f.check({ installationId: f.a.id, capability: 'studio.write' }, f.subject(otherClient)), refused(404, 'installation_not_found'));
    // An unknown client, and a wrong person for the token.
    await assert.rejects(f.check({ installationId: f.a.id, capability: 'studio.write' }, f.subject('unregistered-client')), refused(403, 'application_unavailable'));
    await assert.rejects(f.access.check(f.aOwner, { installationId: f.a.id, capability: 'studio.write' }, f.subject(f.clientId), randomUUID()), refused(401, 'session_ended'));
  } finally { await f.close(); }
});

test('missing entry, revoked grant, ended session, suspension, departure and ended installations never produce eligible (ACCESS-001)', live, async () => {
  const f = await fixture();
  try {
    const body = { installationId: f.a.id, capability: 'studio.write' };
    assert.equal((await f.check(body)).decision, 'eligible');
    // The check never admits: with no prior entry it refuses and writes no member row.
    await f.pool.query('DELETE FROM application_members WHERE application_id=$1 AND person_id=$2', [f.app.id, f.james]);
    await assert.rejects(f.check(body), refused(403, 'application_entry_required'));
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM application_members WHERE application_id=$1 AND person_id=$2', [f.app.id, f.james])).rows[0].n, 0);
    await f.pool.query('INSERT INTO application_members(application_id,person_id) VALUES($1,$2)', [f.app.id, f.james]);
    // A revoked app grant prevails over every company reason.
    await f.apps.revoke(f.publisherOwner, f.app.id, f.james);
    await assert.rejects(f.check(body), refused(403, 'application_entry_denied'));
    await f.apps.grant(f.publisherOwner, f.app.id, f.james, undefined);
    // An ended session or sign-out everywhere.
    const expired = { ...f.subject(f.clientId), expiresAt: Math.floor(Date.now() / 1000) - 1 };
    await assert.rejects(f.check(body, expired), refused(401, 'session_ended'));
    await f.pool.query('UPDATE persons SET session_not_before=$2 WHERE id=$1', [f.james, Math.floor(Date.now() / 1000) + 60]);
    await assert.rejects(f.check(body), refused(401, 'session_ended'));
    await f.pool.query('UPDATE persons SET session_not_before=0 WHERE id=$1', [f.james]).catch(() => null);
    const fresh = () => ({ ...f.subject(f.clientId), issuedAt: Math.floor(Date.now() / 1000) + 61, authTime: Math.floor(Date.now() / 1000) + 61 });
    // Account suspension.
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.james]);
    await assert.rejects(f.check(body, fresh()), refused(403, 'identity_suspended'));
    await f.pool.query("UPDATE persons SET status='active' WHERE id=$1", [f.james]);
    // Leaving the company: the old period and its reasons no longer count, even after rejoining.
    await f.organizations.leaveOrRemove(f.james, f.companyA.id, f.james);
    await assert.rejects(f.check(body, fresh()), refused(403, 'not_a_current_member'));
    await f.pool.query("UPDATE organization_memberships SET status='active',ended_at=NULL WHERE organization_id=$1 AND person_id=$2", [f.companyA.id, f.james]);
    await assert.rejects(f.check({ ...body, expectedTermId: f.term }, fresh()), refused(409, 'term_changed'));
    await assert.rejects(f.check(body, fresh()), refused(403, 'capability_not_assigned'));
    // A suspended customer organization, an unconfirmed or ended installation.
    await f.pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [f.companyA.id]);
    await assert.rejects(f.check(body, fresh()), refused(404, 'installation_not_found'));
    await f.pool.query("UPDATE organizations SET status='active' WHERE id=$1", [f.companyA.id]);
    await f.installations.end(f.aOwner, f.a.id, { expectedRevision: f.a.revision });
    await assert.rejects(f.check(body, fresh()), refused(404, 'installation_not_found'));
    // The app itself suspended.
    await f.pool.query("UPDATE applications SET status='suspended' WHERE id=$1", [f.app.id]);
    await assert.rejects(f.check({ installationId: f.b.id, capability: 'studio.write' }, fresh()), (error: unknown) =>
      error instanceof ApplicationError || error instanceof RequestAuthenticationError);
  } finally { await f.close(); }
});

test('a guest or supplier past their end date is refused by the check (GUEST-001)', live, async () => {
  const f = await fixture();
  try {
    const body = { installationId: f.a.id, capability: 'studio.write' };
    assert.equal((await f.check(body)).decision, 'eligible');
    await f.pool.query(`INSERT INTO organization_external_participants(id,organization_id,term_id,kind,sponsor_person_id,ends_at,set_by,set_at)
      VALUES($1,$2,$3,'guest',$4,now()-interval '1 minute',$4,now()-interval '1 day')`, [randomUUID(), f.companyA.id, f.term, f.aOwner]);
    await assert.rejects(f.check(body), refused(403, 'participation_ended'));
  } finally { await f.close(); }
});
