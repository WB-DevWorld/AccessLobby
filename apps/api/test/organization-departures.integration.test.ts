import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { companyAccessFixture } from './company-access-fixture.js';
import { MemberChangesStore } from '../src/member-changes.js';
import { departureProof, OrganizationDepartureStore, sessionCheckSeconds } from '../src/organization-departures.js';
import type { AuthenticatedSubject } from '../src/auth.js';

const code = (status: number, value: string) => (error: any) => error?.status === status && error?.code === value;

test('LEAVE-001: closed is said only with proof', () => {
  const ended = new Date('2026-12-25T12:00:00Z'), at = (seconds: number) => ended.getTime() + seconds * 1000;
  const app = { entry_ended: true, open_sessions: 1, delivery: null, delivered_at: null, entry_again: false } as const;
  const say = (change: object, seconds = 0, notices = true) => { const { state, proof } = departureProof({ ...app, ...change }, ended, at(seconds), notices); return [state, proof]; };
  assert.deepEqual(say({}), ['waiting', 'sessions_ending']);
  assert.deepEqual(say({}, sessionCheckSeconds), ['closed', 'sessions_refused']);
  assert.deepEqual(say({ open_sessions: 0 }, 3600), ['cannot_confirm', 'entry_refused']);
  assert.deepEqual(say({ entry_ended: false }, 3600), ['cannot_confirm', 'app_decides'], 'a session says nothing about an app the person may still enter');
  assert.deepEqual(say({ delivery: 'delivered', delivered_at: ended }), ['closed', 'app_told']);
  assert.deepEqual(say({ open_sessions: 0, delivery: 'pending' }), ['waiting', 'telling_app']);
  assert.deepEqual(say({ open_sessions: 0, delivery: 'pending' }, 0, false), ['cannot_confirm', 'app_not_reached'], 'nothing is being sent');
  assert.deepEqual(say({ open_sessions: 0, delivery: 'escalated' }), ['cannot_confirm', 'app_not_reached']);
  assert.deepEqual(say({ entry_again: true }, 3600), ['cannot_confirm', 'given_again']);
});

test('LEAVE-001: one removal ends membership, company access and entry to the company’s own apps, and records each app', async () => {
  const f = await companyAccessFixture(); try {
    const issuer = 'https://iam.leavers.example.test/realms/private', seconds = Math.floor(Date.now() / 1000);
    const signIn = async (personId: string): Promise<AuthenticatedSubject> => {
      const subject = randomUUID();
      await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [issuer, subject, personId]);
      return { issuer, subject, client: 'accesslobby-web', sid: randomUUID(), issuedAt: seconds - 1, expiresAt: seconds + 300 };
    };
    const auth = await signIn(f.aOwner), jamesAuth = await signIn(f.james), otherAuth = await signIn(f.bOwner);
    // Company A's own app, which James may enter, with one session open; and a notice address on the installed app.
    const own = await f.apps.request(f.aOwner, { clientId: 'leavers-own', name: 'Stock app', redirectUri: 'https://stock.example.test/cb', logoutUri: 'https://stock.example.test/',
      visibility: 'hidden', admission: 'grant_required', organizationId: f.companyA.id });
    await f.pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now() WHERE id=$1", [own.id]);
    for (const app of [own.id, f.app.id]) await f.pool.query("INSERT INTO application_grants(application_id,person_id,status,granted_by) VALUES($1,$2,'active',$3)", [app, f.james, f.aOwner]);
    await f.pool.query(`INSERT INTO peer_session_receipts(receipt_hash,issuer,sid,client_id,person_id,expires_at) VALUES($1,$2,'sid','leavers-own',$3,now()+interval '1 hour')`, ['a'.repeat(64), issuer, f.james]);
    await f.pool.query('INSERT INTO authority_event_recipients(application_id,enrolled_by) VALUES($1,$2)', [f.app.id, f.publisherOwner]);
    await f.assignments.addReason(f.aOwner, f.a.id, { termId: await f.termOf(f.a.id, f.aOwner), capability: 'sales.read',
      expectedAuthorityRevision: await f.revisionOf(f.a.id, f.aOwner), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), source: { kind: 'direct' } });

    const changes = new MemberChangesStore(f.organizations), departures = new OrganizationDepartureStore(f.organizations, true);
    const [preview] = (await changes.preview(f.aOwner, f.companyA.id, 'remove', [f.james], auth)).people;
    assert.deepEqual([preview?.entryEnds, preview?.companyAccess.length], [['Stock app'], 1]);
    await changes.apply(f.aOwner, f.companyA.id, { change: 'remove', people: [{ personId: f.james, expectedRole: 'member' }] }, auth);

    const grants = (await f.pool.query('SELECT application_id,status FROM application_grants WHERE person_id=$1', [f.james])).rows;
    assert.equal(grants.find(row => row.application_id === own.id)?.status, 'revoked');
    assert.equal(grants.find(row => row.application_id === f.app.id)?.status, 'active', 'entry given by another company’s app stays theirs to end');
    const list = async (person?: string) => (await departures.list(f.aOwner, f.companyA.id, person ? { person } : {}, auth)).departures;
    const [left] = await list(f.james);
    assert.deepEqual([left?.personId, left?.reason, left?.memberAgain], [f.james, 'removed', false]);
    assert.deepEqual(left?.apps.map(app => [app.name, app.entryEnded, app.accessEnded, app.state, app.proof]),
      [['Stock app', true, false, 'waiting', 'sessions_ending'], ['Studio', false, true, 'waiting', 'telling_app']]);
    await f.pool.query("UPDATE authority_event_deliveries SET status='delivered',delivered_at=clock_timestamp()");
    await f.pool.query("UPDATE application_grants SET status='active',revoked_at=NULL WHERE application_id=$1", [own.id]);
    assert.deepEqual((await list())[0]?.apps.map(app => app.proof), ['given_again', 'app_told']);
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM application_events WHERE action='application.revoked' AND target_person_id=$1", [f.james])).rows[0].n, 1);

    // Members and other companies cannot read it, and a record never changes.
    await assert.rejects(departures.list(f.james, f.companyA.id, {}, jamesAuth), code(404, 'organization_not_found'));
    await assert.rejects(departures.list(f.james, f.companyB.id, {}, jamesAuth), code(403, 'membership_permission_denied'));
    await assert.rejects(departures.list(f.bOwner, f.companyA.id, {}, otherAuth), code(404, 'organization_not_found'));
    await assert.rejects(departures.list(f.aOwner, f.companyA.id, { people: f.james }, auth), code(400, 'invalid_departure_query'));
    await assert.rejects(f.pool.query('UPDATE organization_departure_apps SET open_sessions=0'), /never changed/);
    // Leaving by oneself is recorded too.
    await f.organizations.leaveOrRemove(f.james, f.companyB.id, f.james, jamesAuth);
    assert.deepEqual((await departures.list(f.bOwner, f.companyB.id, {}, otherAuth)).departures.map(item => [item.reason, item.apps.length]), [['left', 0]]);
  } finally { await f.close(); }
});
