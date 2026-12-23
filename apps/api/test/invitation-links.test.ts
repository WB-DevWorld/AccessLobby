import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { InvitationLinksStore, invitationLinkContract } from '../src/invitation-links.js';
import { OrganizationError, OrganizationStore } from '../src/organizations.js';
import { OperatorError } from '../src/operators.js';

const denied = (status: number, code: string) => (error: unknown) =>
  (error instanceof OrganizationError || error instanceof OperatorError) && error.status === status && error.code === code;
async function fixture() {
  const db = await openIsolatedDatabase(), owner = randomUUID(), person = randomUUID(), other = randomUUID();
  await db.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[owner, person, other]]);
  const actor = { issuer: 'https://iam.invitation.example.test/realms/private', subject: randomUUID(), client: 'accesslobby-web',
    sid: randomUUID(), issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 300 };
  const otherActor = { ...actor, subject: randomUUID(), sid: randomUUID() };
  await db.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3),($1,$4,$5)',
    [actor.issuer, actor.subject, person, otherActor.subject, other]);
  const organizations = new OrganizationStore(db.pool), links = new InvitationLinksStore(db.pool);
  const org = await organizations.create(owner, 'Invitation test organization');
  const invite = await organizations.invite(owner, org.id, person, 'member');
  return { ...db, owner, person, other, actor, otherActor, organizations, links, org, invite };
}
async function blockedOn(pool: Awaited<ReturnType<typeof fixture>>['pool'], pid: number) {
  for (let i = 0; i < 200; i++) {
    if ((await pool.query('SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [pid])).rowCount) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Expected the invitation operation to wait on the controlled organization lock');
}

test('a client invalidated after HTTP preflight cannot read or answer an invitation', async () => {
  for (const operation of ['get', 'accept', 'decline'] as const) {
    const f = await fixture(), blocker = await f.pool.connect();
    let pending: Promise<PromiseSettledResult<unknown>[]> | undefined;
    try {
      await f.pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,
        admission,status,trust_class,activated_at,origin_challenge,origin_verified_at)
        VALUES($1,'accesslobby-web','Owned invitation client fixture',$2,'https://invitation-client.example.test/callback',
          'https://invitation-client.example.test/','hidden','authenticated_open','active','first_party',now(),'owned-proof',now())`,
      [randomUUID(), f.owner]);
      const before = (await f.pool.query('SELECT * FROM organization_invitations WHERE id=$1', [f.invite.id])).rows;
      const events = (await f.pool.query('SELECT * FROM organization_events ORDER BY id')).rows;
      await blocker.query('BEGIN');
      const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      await blocker.query("UPDATE applications SET status='suspended' WHERE client_id='accesslobby-web'");
      await blocker.query('SELECT id FROM organizations WHERE id=$1 FOR UPDATE', [f.org.id]);
      pending = Promise.allSettled([operation === 'get' ? f.links.get(f.person, f.actor, f.invite.id) :
        f.links.respond(f.person, f.actor, f.invite.id, { decision: operation })]);
      await blockedOn(f.pool, pid);
      await blocker.query('COMMIT');
      const result = (await pending)[0]!;
      assert.equal(result.status, 'rejected', operation);
      if (result.status === 'rejected') assert(denied(401, 'session_ended')(result.reason), operation);
      assert.deepEqual((await f.pool.query('SELECT * FROM organization_invitations WHERE id=$1', [f.invite.id])).rows, before);
      assert.deepEqual((await f.pool.query('SELECT * FROM organization_events ORDER BY id')).rows, events);
      assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM organization_memberships WHERE person_id=$1', [f.person])).rows[0].n, 0);
    } finally { await blocker.query('ROLLBACK'); blocker.release(); await pending; await f.close(); }
  }
});

test('direct invitation reads are recipient-only, disclose safe state and never create membership or change seven-day invitations', async () => {
  const f = await fixture(); try {
    const before = (await f.pool.query('SELECT * FROM organization_invitations WHERE id=$1', [f.invite.id])).rows[0];
    const events = (await f.pool.query('SELECT count(*) FROM organization_events')).rows[0].count;
    const page = await f.links.get(f.person, f.actor, f.invite.id.toUpperCase());
    assert.deepEqual(page, { contract: invitationLinkContract, invitation: { id: f.invite.id, organizationId: f.org.id,
      organizationName: f.org.name, role: 'member', status: 'pending', expiresAt: before.expires_at.toISOString(), decidedAt: null,
      organization: { organizationType: null, typeStatus: 'self_described', businessCategory: null, createdAt: page.invitation.organization.createdAt },
      inviter: { name: null, role: 'owner' }, sameNameAsYours: false, reported: false }, canRespond: true });
    assert(Math.abs(before.expires_at.getTime() - before.created_at.getTime() - 7 * 86400000) < 1000);
    assert.deepEqual((await f.pool.query('SELECT * FROM organization_invitations WHERE id=$1', [f.invite.id])).rows[0], before);
    assert.equal((await f.pool.query('SELECT count(*) FROM organization_memberships WHERE person_id=$1', [f.person])).rows[0].count, '0');
    assert.equal((await f.pool.query('SELECT count(*) FROM organization_events')).rows[0].count, events);
    for (const id of [f.invite.id, randomUUID(), 'not-an-id']) await assert.rejects(f.links.get(f.other, f.otherActor, id), denied(404, 'invitation_not_found'));
    for (const secret of [f.owner, f.person, f.actor.issuer, f.actor.subject, f.actor.sid]) assert(!JSON.stringify(page).includes(secret));
    await assert.rejects(f.links.get(f.person, f.otherActor, f.invite.id), denied(401, 'account_unauthorized'));
    await assert.rejects(f.organizations.invite(f.owner, f.org.id, 'person@example.test', 'member'), denied(400, 'invalid_invitation'));
    await assert.rejects(f.organizations.leaveOrRemove(f.owner, f.org.id, f.owner), denied(409, 'last_owner'));
  } finally { await f.close(); }
});

test('explicit accept and decline retain native response behavior, protect foreign invitations and expose terminal states safely', async () => {
  const f = await fixture(); try {
    for (const body of [undefined, null, [], {}, { decision: ['accept'] }, { decision: true }, { decision: 'accept', personId: f.other },
      { decision: 'accept', token: 'not-a-bearer-link' }, Object.create({ decision: 'accept' })]) {
      await assert.rejects(f.links.respond(f.person, f.actor, f.invite.id, body), denied(400, 'invalid_invitation_response'));
    }
    await assert.rejects(f.links.respond(f.other, f.otherActor, f.invite.id, { decision: 'accept' }), denied(404, 'invitation_not_found'));
    assert.deepEqual(await f.links.respond(f.person, f.actor, f.invite.id, { decision: 'accept' }), { organizationId: f.org.id, accepted: true });
    assert.equal((await f.links.get(f.person, f.actor, f.invite.id)).invitation.status, 'accepted');
    assert.equal((await f.links.get(f.person, f.actor, f.invite.id)).canRespond, false);
    await assert.rejects(f.links.respond(f.person, f.actor, f.invite.id, { decision: 'accept' }), denied(404, 'invitation_not_found'));
    const memberships = (await f.pool.query('SELECT role,status FROM organization_memberships WHERE organization_id=$1 AND person_id=$2', [f.org.id, f.person])).rows;
    assert.deepEqual(memberships, [{ role: 'member', status: 'active' }]);
    const otherInvite = await f.organizations.invite(f.owner, f.org.id, f.other, 'administrator');
    assert.deepEqual(await f.links.respond(f.other, f.otherActor, otherInvite.id, { decision: 'decline' }), { organizationId: f.org.id, accepted: false });
    assert.equal((await f.links.get(f.other, f.otherActor, otherInvite.id)).invitation.status, 'declined');
    assert.equal((await f.pool.query('SELECT count(*) FROM organization_memberships WHERE person_id=$1', [f.other])).rows[0].count, '0');
  } finally { await f.close(); }
});

test('expiry, revocation and inactive organizations are current recipient states and never actionable', async () => {
  const f = await fixture(); try {
    await f.pool.query("UPDATE organization_invitations SET expires_at=clock_timestamp()+interval '100 milliseconds' WHERE id=$1", [f.invite.id]);
    assert.equal((await f.links.get(f.person, f.actor, f.invite.id)).canRespond, true);
    await new Promise(resolve => setTimeout(resolve, 150));
    const expired = await f.links.get(f.person, f.actor, f.invite.id);
    assert.equal(expired.invitation.status, 'expired'); assert.equal(expired.canRespond, false);
    await assert.rejects(f.links.respond(f.person, f.actor, f.invite.id, { decision: 'accept' }), denied(404, 'invitation_not_found'));
    await f.organizations.revoke(f.owner, f.org.id, f.invite.id);
    assert.equal((await f.links.get(f.person, f.actor, f.invite.id)).invitation.status, 'revoked');
    const next = await f.organizations.invite(f.owner, f.org.id, f.person, 'administrator');
    await f.pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [f.org.id]);
    const unavailable = await f.links.get(f.person, f.actor, next.id);
    assert.equal(unavailable.invitation.status, 'unavailable'); assert.equal(unavailable.canRespond, false);
    await assert.rejects(f.links.respond(f.person, f.actor, next.id, { decision: 'accept' }), denied(404, 'invitation_not_found'));
  } finally { await f.close(); }
});

test('queued invitation reads and responses recheck cutoff and expiry under organization and person locks', async () => {
  const f = await fixture(), blocker = await f.pool.connect(); try {
    await blocker.query('BEGIN'); const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await blocker.query('SELECT id FROM organizations WHERE id=$1 FOR UPDATE', [f.org.id]);
    const attempts = Promise.allSettled([f.links.get(f.person, f.actor, f.invite.id),
      f.links.respond(f.person, f.actor, f.invite.id, { decision: 'accept' })]);
    await blockedOn(f.pool, pid);
    await f.pool.query('UPDATE persons SET session_not_before=$2 WHERE id=$1', [f.person, f.actor.issuedAt + 1]);
    await blocker.query('COMMIT');
    for (const result of await attempts) { assert.equal(result.status, 'rejected'); if (result.status === 'rejected') assert(denied(401, 'session_ended')(result.reason)); }
    assert.equal((await f.pool.query('SELECT status FROM organization_invitations WHERE id=$1', [f.invite.id])).rows[0].status, 'pending');
    const fresh = { ...f.actor, issuedAt: f.actor.issuedAt + 1 };
    await blocker.query('BEGIN'); await blocker.query('SELECT id FROM organizations WHERE id=$1 FOR UPDATE', [f.org.id]);
    const delayed = Promise.allSettled([f.links.get(f.person, fresh, f.invite.id), f.links.respond(f.person, fresh, f.invite.id, { decision: 'accept' })]);
    await blockedOn(f.pool, pid);
    await blocker.query("UPDATE organization_invitations SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [f.invite.id]);
    await blocker.query('COMMIT');
    const [read, respond] = await delayed;
    assert.equal(read!.status, 'fulfilled'); if (read!.status === 'fulfilled') { assert.equal(read!.value.invitation.status, 'expired'); assert.equal(read!.value.canRespond, false); }
    assert.equal(respond!.status, 'rejected'); if (respond!.status === 'rejected') assert(denied(404, 'invitation_not_found')(respond!.reason));
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await f.close(); }
});

test('response event failure rolls back membership and invitation; suspended and revoked sessions cannot respond', async () => {
  const f = await fixture(); try {
    await f.pool.query("ALTER TABLE organization_events ADD CONSTRAINT reject_accept CHECK(action <> 'invitation.accepted') NOT VALID");
    await assert.rejects(f.links.respond(f.person, f.actor, f.invite.id, { decision: 'accept' }));
    assert.equal((await f.links.get(f.person, f.actor, f.invite.id)).invitation.status, 'pending');
    assert.equal((await f.pool.query('SELECT count(*) FROM organization_memberships WHERE person_id=$1', [f.person])).rows[0].count, '0');
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.person]);
    await assert.rejects(f.links.get(f.person, f.actor, f.invite.id), denied(403, 'identity_suspended'));
    await assert.rejects(f.links.respond(f.person, f.actor, f.invite.id, { decision: 'decline' }), denied(403, 'identity_suspended'));
    await f.pool.query("UPDATE persons SET status='active' WHERE id=$1", [f.person]);
    await f.pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 hour')", [f.actor.issuer, f.actor.sid]);
    await assert.rejects(f.links.get(f.person, f.actor, f.invite.id), denied(401, 'session_ended'));
  } finally { await f.close(); }
});

test('invitation reads and responses reject a SID ended during native membership or event table waits', async () => {
  for (const operation of ['read', 'accept-read', 'accept-event', 'decline-event'] as const) {
    const f = await fixture(), blocker = await f.pool.connect(); try {
      const table = operation.endsWith('event') ? 'organization_events' : 'organization_memberships';
      await blocker.query('BEGIN'); const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      await blocker.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
      const queued = Promise.allSettled([operation === 'read' ? f.links.get(f.person, f.actor, f.invite.id) :
        f.links.respond(f.person, f.actor, f.invite.id, { decision: operation === 'decline-event' ? 'decline' : 'accept' })]);
      await blockedOn(f.pool, pid);
      const waiting = (await f.pool.query('SELECT query FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [pid])).rows;
      assert(waiting.some(row => row.query.includes(table)), operation);
      await f.pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 hour')", [f.actor.issuer, f.actor.sid]);
      await blocker.query('COMMIT');
      const result = (await queued)[0]!;
      assert.equal(result.status, 'rejected', operation);
      if (result.status === 'rejected') assert(denied(401, 'session_ended')(result.reason), operation);
      assert.equal((await f.pool.query('SELECT status FROM organization_invitations WHERE id=$1', [f.invite.id])).rows[0].status, 'pending', operation);
      assert.equal((await f.pool.query('SELECT count(*) FROM organization_memberships WHERE person_id=$1', [f.person])).rows[0].count, '0', operation);
      assert.equal((await f.pool.query("SELECT count(*) FROM organization_events WHERE action IN ('invitation.accepted','invitation.declined')")).rows[0].count, '0', operation);
    } finally { await blocker.query('ROLLBACK'); blocker.release(); await f.close(); }
  }
});

test('rejoining keeps the earlier membership term on record (MEM-001)', async () => {
  const f = await fixture();
  try {
    await f.links.respond(f.person, f.actor, f.invite.id, { decision: 'accept' });
    await f.organizations.leaveOrRemove(f.owner, f.org.id, f.person);
    const ended = (await f.pool.query('SELECT role,status,joined_at,ended_at FROM organization_memberships WHERE organization_id=$1 AND person_id=$2',
      [f.org.id, f.person])).rows[0];
    assert.equal(ended.status, 'removed');
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM organization_membership_terms')).rows[0].n, 0, 'ending a term archives nothing yet');
    const again = await f.organizations.invite(f.owner, f.org.id, f.person, 'administrator');
    await f.links.respond(f.person, f.actor, again.id, { decision: 'accept' });
    const current = (await f.pool.query('SELECT role,status,joined_at,ended_at FROM organization_memberships WHERE organization_id=$1 AND person_id=$2',
      [f.org.id, f.person])).rows[0];
    assert.equal(current.status, 'active');
    assert.equal(current.role, 'administrator');
    const terms = (await f.pool.query(`SELECT organization_id,person_id,role,status,joined_at,ended_at FROM organization_membership_terms
      WHERE organization_id=$1 AND person_id=$2`, [f.org.id, f.person])).rows;
    assert.deepEqual(terms, [{ organization_id: f.org.id, person_id: f.person, ...ended }], 'the earlier term keeps its own role, start and end');
    // Past terms cannot be changed or removed.
    await assert.rejects(f.pool.query("UPDATE organization_membership_terms SET role='owner'"), /append-only/);
    await assert.rejects(f.pool.query('DELETE FROM organization_membership_terms'));
    // Role changes within the current term archive nothing.
    await f.organizations.changeRole(f.owner, f.org.id, f.person, 'member');
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM organization_membership_terms')).rows[0].n, 1);
  } finally { await f.close(); }
});
