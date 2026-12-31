import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { ApplicationStore } from '../src/applications.js';
import { OrganizationStore } from '../src/organizations.js';
import { AuthorityEventPublisher, InProcessAuthorityTransport, authorityNoticeContract, retryDelaySeconds,
  type AuthorityNotice, type DeliveryOutcome } from '../src/authority-events.js';

const live = { skip: !process.env.TEST_DATABASE_URL };

async function fixture() {
  const db = await openIsolatedDatabase();
  const apps = new ApplicationStore(db.pool, ['accesslobby-web']);
  const organizations = new OrganizationStore(db.pool);
  const [owner, staff, outsider] = [randomUUID(), randomUUID(), randomUUID()];
  await db.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[owner, staff, outsider]]);
  const org = await organizations.create(owner, 'Publisher company');
  const make = async (name: string, organizationId?: string) => {
    const clientId = `events-${randomUUID().slice(0, 8)}`;
    const app = await apps.request(owner, { clientId, name, redirectUri: `https://${clientId}.example.test/callback`,
      logoutUri: `https://${clientId}.example.test/`, visibility: 'hidden', admission: 'grant_required', ...(organizationId ? { organizationId } : {}) });
    await db.pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now() WHERE id=$1", [app.id]);
    return app;
  };
  const companyApp = await make('Company app', org.id), personalApp = await make('Unrelated app');
  for (const app of [companyApp, personalApp]) {
    await db.pool.query('INSERT INTO authority_event_recipients(application_id,enrolled_by) VALUES($1,$2)', [app.id, owner]);
  }
  const events = async (scopeId: string) => (await db.pool.query<{ id: string; revision: string; kind: string; person_id: string | null }>(
    'SELECT id,revision::text,kind,person_id FROM authority_events WHERE scope_id=$1 ORDER BY revision', [scopeId])).rows;
  return { ...db, apps, organizations, owner, staff, outsider, org, companyApp, personalApp, events };
}

/** The reference recipient: a notice only asks it to re-read authority. */
function recipient(audience: string, readCurrent: () => Promise<boolean>) {
  const applied = new Set<string>(); const watermark = new Map<string, bigint>(); const reads: string[] = [];
  let allowed = false;
  const handle = async (notice: AuthorityNotice): Promise<DeliveryOutcome> => {
    if (notice.contract !== authorityNoticeContract || notice.audience !== audience) return { status: 'refused', reason: 'wrong_audience' };
    if (applied.has(notice.eventId)) return { status: 'accepted' };
    const key = `${notice.stream.kind}:${notice.stream.id}`, revision = BigInt(notice.revision);
    // Old or repeated revisions never move state backwards; any notice triggers a fresh read.
    allowed = await readCurrent(); reads.push(notice.eventId);
    if (revision > (watermark.get(key) ?? 0n)) watermark.set(key, revision);
    applied.add(notice.eventId);
    return { status: 'accepted' };
  };
  return { handle, applied, watermark, reads, allowed: () => allowed };
}

test('each authority change and its event commit or roll back together (EVT-001)', live, async () => {
  const f = await fixture();
  try {
    // Founding the organization started the owner's membership.
    assert.deepEqual((await f.events(f.org.id)).map(e => [e.revision, e.kind, e.person_id]), [['1', 'membership.started', f.owner]]);
    await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')", [f.org.id, f.staff]);
    await f.organizations.changeRole(f.owner, f.org.id, f.staff, 'administrator');
    await f.organizations.leaveOrRemove(f.owner, f.org.id, f.staff);
    assert.deepEqual((await f.events(f.org.id)).map(e => [e.revision, e.kind]),
      [['1', 'membership.started'], ['2', 'membership.started'], ['3', 'membership.role_changed'], ['4', 'membership.ended']]);

    // Interrupted after the change but before commit: neither the change nor its event survives.
    const client = await f.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("UPDATE organization_memberships SET status='active',ended_at=NULL WHERE organization_id=$1 AND person_id=$2", [f.org.id, f.staff]);
      assert.equal((await client.query('SELECT count(*)::int AS n FROM authority_events WHERE scope_id=$1', [f.org.id])).rows[0].n, 5);
      await client.query('ROLLBACK');
    } finally { client.release(); }
    assert.equal((await f.events(f.org.id)).length, 4);
    assert.equal((await f.pool.query('SELECT status FROM organization_memberships WHERE organization_id=$1 AND person_id=$2', [f.org.id, f.staff])).rows[0].status, 'removed');
    // The rolled-back revision is free again: the next change gets 5, with no gap.
    await f.pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [f.org.id]);
    assert.deepEqual((await f.events(f.org.id)).at(-1), { ...(await f.events(f.org.id)).at(-1)!, revision: '5', kind: 'organization.suspended' });

    // A failing statement inside the change rolls back the change too.
    await assert.rejects(f.pool.query(`WITH g AS (INSERT INTO application_grants(application_id,person_id,status,granted_by)
      VALUES($1,$2,'active',$3) RETURNING 1) SELECT 1/0 FROM g`, [f.personalApp.id, f.staff, f.owner]));
    assert.equal((await f.events(f.personalApp.id)).filter(e => e.kind.startsWith('grant.')).length, 0);

    // Grants, app status and people produce events on their own streams.
    // (The organization is suspended now, so its app's grants cannot change; the personal app's can.)
    await f.apps.grant(f.owner, f.personalApp.id, f.staff, undefined);
    await f.apps.revoke(f.owner, f.personalApp.id, f.staff);
    assert.deepEqual((await f.events(f.personalApp.id)).map(e => e.kind), ['application.status_changed', 'grant.granted', 'grant.revoked']);
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.staff]);
    await f.pool.query('UPDATE persons SET session_not_before=session_not_before+1 WHERE id=$1', [f.staff]);
    assert.deepEqual((await f.events(f.staff)).map(e => e.kind), ['person.suspended', 'person.sessions_ended']);

    // History is append-only, for every role; streams only advance.
    const [first] = await f.events(f.org.id);
    await assert.rejects(f.pool.query("UPDATE authority_events SET kind='membership.ended' WHERE id=$1", [first!.id]));
    await assert.rejects(f.pool.query('DELETE FROM authority_events WHERE id=$1', [first!.id]));
    await assert.rejects(f.pool.query("UPDATE authority_streams SET revision=1 WHERE scope_id=$1", [f.org.id]));
    await assert.rejects(f.pool.query('DELETE FROM authority_streams WHERE scope_id=$1', [f.org.id]));
  } finally { await f.close(); }
});

test('delivery reaches only affected enrolled apps, retries with the same event ID and never grants (EVT-001)', live, async () => {
  const f = await fixture();
  // A minute ahead of the database, whose own clock dates the first attempt.
  let clock = new Date(Date.now() + 60_000);
  try {
    await f.pool.query('DELETE FROM authority_event_deliveries');
    const transport = new InProcessAuthorityTransport();
    let companyUp = false;
    const company = recipient(f.companyApp.id, async () =>
      (await f.pool.query("SELECT 1 FROM application_grants WHERE application_id=$1 AND person_id=$2 AND status='active'", [f.companyApp.id, f.staff])).rowCount === 1);
    const unrelated = recipient(f.personalApp.id, async () => true);
    transport.register(f.companyApp.id, async notice => companyUp ? company.handle(notice) : { status: 'failed', reason: 'recipient_unavailable' });
    transport.register(f.personalApp.id, unrelated.handle);
    const publisher = new AuthorityEventPublisher(f.pool, transport, { now: () => clock });

    await f.apps.grant(f.owner, f.companyApp.id, f.staff, undefined);
    await f.apps.revoke(f.owner, f.companyApp.id, f.staff);
    // A membership change in the publisher organization reaches its app; nothing reaches the unrelated app.
    await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')", [f.org.id, f.staff]);
    const deliveries = async () => (await f.pool.query<{ application_id: string; status: string; attempts: number; event_id: string }>(
      'SELECT application_id,status,attempts,event_id FROM authority_event_deliveries ORDER BY next_attempt_at, event_id')).rows;
    assert.equal((await deliveries()).length, 3);
    assert.ok((await deliveries()).every(d => d.application_id === f.companyApp.id));

    // The recipient is down: committed events stay pending with a later retry.
    assert.equal(await publisher.runOnce(), 3);
    assert.ok((await deliveries()).every(d => d.status === 'pending' && d.attempts === 1));
    assert.equal(await publisher.runOnce(), 0, 'nothing is due before the retry delay');

    // Aborted after commit, before settling: the lease expires and the retry reuses the event ID.
    const firstIds = new Set((await deliveries()).map(d => d.event_id));
    clock = new Date(clock.getTime() + retryDelaySeconds(1) * 1000);
    companyUp = true;
    const crashing = new AuthorityEventPublisher(f.pool, { send: async (app, notice) => { await company.handle(notice); throw new Error('crash'); } }, { now: () => clock });
    assert.equal(await crashing.runOnce(), 3);
    clock = new Date(clock.getTime() + retryDelaySeconds(2) * 1000);
    assert.equal(await publisher.runOnce(), 3);
    assert.ok((await deliveries()).every(d => d.status === 'delivered'));
    assert.deepEqual(new Set(company.applied), firstIds, 'the same event IDs, applied once each');
    assert.equal(company.reads.length, 3, 'duplicates were dropped without another read');

    // The recipient's state comes from its fresh read, never from the notice: the grant was revoked.
    assert.equal(company.allowed(), false);
    assert.equal(unrelated.applied.size, 0);

    // A reversed, duplicate or misaddressed notice cannot grant anything.
    const [granted] = (await f.pool.query<{ id: string; scope_kind: 'application'; scope_id: string; revision: string; kind: string; recorded_at: Date }>(
      "SELECT id,scope_kind,scope_id,revision::text,kind,recorded_at FROM authority_events WHERE scope_id=$1 AND kind='grant.granted'", [f.companyApp.id])).rows;
    const replay: AuthorityNotice = { contract: authorityNoticeContract, eventId: randomUUID(), audience: f.companyApp.id,
      stream: { kind: 'application', id: f.companyApp.id }, revision: granted!.revision, kind: 'grant.granted', recordedAt: new Date().toISOString() };
    assert.deepEqual(await company.handle(replay), { status: 'accepted' });
    assert.equal(company.allowed(), false, 'an old grant notice re-reads and stays refused');
    assert.deepEqual(await company.handle({ ...replay, eventId: randomUUID(), audience: f.personalApp.id }), { status: 'refused', reason: 'wrong_audience' });
    const latest = BigInt((await f.events(f.companyApp.id)).at(-1)!.revision);
    assert.ok(BigInt(granted!.revision) < latest);
    assert.equal(company.watermark.get(`application:${f.companyApp.id}`), latest, 'an older revision does not move the watermark back');
  } finally { await f.close(); }
});

test('a refused or repeatedly failing delivery stops and stays visible; the event remains (EVT-001)', live, async () => {
  const f = await fixture();
  // A minute ahead of the database, whose own clock dates the first attempt.
  let clock = new Date(Date.now() + 60_000);
  try {
    await f.pool.query('DELETE FROM authority_event_deliveries');
    await f.apps.grant(f.owner, f.companyApp.id, f.staff, undefined);
    const refusing = new AuthorityEventPublisher(f.pool, { send: async () => ({ status: 'refused', reason: 'wrong_audience' }) }, { now: () => clock });
    assert.equal(await refusing.runOnce(), 1);
    assert.deepEqual((await f.pool.query('SELECT status,last_failure FROM authority_event_deliveries')).rows, [{ status: 'refused', last_failure: 'wrong_audience' }]);

    await f.apps.revoke(f.owner, f.companyApp.id, f.staff);
    const failing = new AuthorityEventPublisher(f.pool, { send: async () => ({ status: 'failed', reason: 'Not A Code!' }) }, { now: () => clock, maxAttempts: 2 });
    assert.equal(await failing.runOnce(), 1);
    clock = new Date(clock.getTime() + retryDelaySeconds(1) * 1000);
    assert.equal(await failing.runOnce(), 1);
    const last = (await f.pool.query("SELECT d.status,d.attempts,d.last_failure,e.kind FROM authority_event_deliveries d JOIN authority_events e ON e.id=d.event_id WHERE e.kind='grant.revoked'")).rows;
    assert.deepEqual(last, [{ status: 'escalated', attempts: 2, last_failure: 'unexplained', kind: 'grant.revoked' }]);
    // The withdrawal itself stays committed whatever happened to its notice.
    assert.equal((await f.pool.query("SELECT status FROM application_grants WHERE application_id=$1 AND person_id=$2", [f.companyApp.id, f.staff])).rows[0].status, 'revoked');
  } finally { await f.close(); }
});
