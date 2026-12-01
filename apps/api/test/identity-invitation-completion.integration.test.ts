import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Pool } from 'pg';
import { PostgresIdentityStore } from '../src/identity.js';
import { InvitationLinksStore } from '../src/invitation-links.js';
import { SessionRevocations } from '../src/logout.js';
import { OrganizationError, OrganizationStore } from '../src/organizations.js';
import { lockRequestAuthentication, RequestAuthenticationError } from '../src/request-authentication.js';
import { openIsolatedDatabase } from './isolated-database.js';

async function blockedQuery(pool: Pool, blockerPid: number, fragment: string) {
  for (let attempt = 0; attempt < 300; attempt++) {
    const waiting = await pool.query<{ query: string }>(`SELECT query FROM pg_stat_activity
      WHERE $1::int=ANY(pg_blocking_pids(pid)) AND wait_event_type='Lock'`, [blockerPid]);
    if (waiting.rows.some(row => row.query.includes(fragment))) return;
    await delay(5);
  }
  assert.fail('The intended PostgreSQL query must actually wait on the owned blocker');
}

test('first-login mapping cannot persist a person or provider link after its bearer expires during an actual advisory-lock wait', async () => {
  const f = await openIsolatedDatabase(), blocker = await f.pool.connect();
  let queued: Promise<unknown> | undefined;
  try {
    const actor = { issuer: 'https://identity-completion.fixture.invalid', subject: randomUUID(), client: 'fixture-client',
      sid: randomUUID(), issuedAt: Math.floor(Date.now() / 1000), expiresAt: Math.floor(Date.now() / 1000) + 2 };
    await blocker.query('BEGIN');
    await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify([actor.issuer, actor.subject])]);
    const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    queued = new PostgresIdentityStore(f.pool).resolve(actor).then(value => value, error => error);
    await blockedQuery(f.pool, pid, 'pg_advisory_xact_lock');
    assert(actor.expiresAt > Math.floor(Date.now() / 1000), 'The bearer must still be valid when its actual wait is observed');
    await delay(Math.max(0, actor.expiresAt * 1000 - Date.now()) + 20);
    await blocker.query('COMMIT');
    const result = await queued;
    const counts = (await f.pool.query(`SELECT (SELECT count(*)::int FROM persons) AS people,
      (SELECT count(*)::int FROM iam_subject_links) AS links`)).rows[0];
    assert.deepEqual(counts, { people: 0, links: 0 }, 'Expired first authentication must leave no durable identity writes');
    assert(result instanceof RequestAuthenticationError && result.status === 401 && result.code === 'session_ended');
    const fresh = { ...actor, issuedAt: Math.floor(Date.now() / 1000), expiresAt: Math.floor(Date.now() / 1000) + 300 };
    const first = await new PostgresIdentityStore(f.pool).resolve(fresh);
    assert.equal((await new PostgresIdentityStore(f.pool).resolve(fresh)).id, first.id);
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await queued; await f.close(); }
});

test('existing identity lookup preserves idempotent own logout without granting ended authentication private-read authority', async () => {
  const f = await openIsolatedDatabase();
  try {
    const actor = { issuer: 'https://identity-completion.fixture.invalid', subject: randomUUID(), client: 'fixture-client',
      sid: randomUUID(), issuedAt: Math.floor(Date.now() / 1000), expiresAt: Math.floor(Date.now() / 1000) + 300 };
    const identities = new PostgresIdentityStore(f.pool), revocations = new SessionRevocations(f.pool);
    const person = await identities.resolve(actor);
    assert.equal(await revocations.revokeAuthenticated(actor, person.id, 'owned-idempotent-logout'), true);
    assert.equal((await identities.resolve(actor)).id, person.id);
    assert.equal(await revocations.revokeAuthenticated(actor, person.id, 'owned-idempotent-logout'), false);
    const db = await f.pool.connect();
    try {
      await db.query('BEGIN');
      await assert.rejects(lockRequestAuthentication(db, person.id, actor), (error: unknown) =>
        error instanceof RequestAuthenticationError && error.status === 401 && error.code === 'session_ended');
    } finally { await db.query('ROLLBACK'); db.release(); }
    assert.equal((await f.pool.query('SELECT count(*)::int AS count FROM persons')).rows[0].count, 1);
    assert.equal((await f.pool.query('SELECT count(*)::int AS count FROM iam_subject_links')).rows[0].count, 1);
  } finally { await f.close(); }
});

for (const route of ['legacy', 'link'] as const) {
  for (const decision of ['accept', 'decline'] as const) {
    test(`invitation ${route} ${decision} rolls back membership and decision when the invitation expires during its actual event write`, async () => {
      const f = await openIsolatedDatabase(), blocker = await f.pool.connect();
      let queued: Promise<unknown> | undefined;
      try {
        const owner = randomUUID(), recipient = randomUUID();
        await f.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[owner, recipient]]);
        const actor = { issuer: 'https://invitation-completion.fixture.invalid', subject: randomUUID(), client: 'accesslobby-web',
          sid: randomUUID(), issuedAt: Math.floor(Date.now() / 1000), expiresAt: Math.floor(Date.now() / 1000) + 300 };
        await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [actor.issuer, actor.subject, recipient]);
        const organizations = new OrganizationStore(f.pool), links = new InvitationLinksStore(f.pool);
        const organization = await organizations.create(owner, 'Completion deadline fixture');
        const invitation = await organizations.invite(owner, organization.id, recipient, 'member');
        const expiration = (await f.pool.query<{ expires_at: Date }>(`UPDATE organization_invitations
          SET expires_at=clock_timestamp()+interval '2 seconds' WHERE id=$1 RETURNING expires_at`, [invitation.id])).rows[0]!.expires_at;
        await blocker.query('BEGIN');
        await blocker.query('LOCK TABLE organization_events IN ACCESS EXCLUSIVE MODE');
        const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        const response = route === 'legacy' ? organizations.respond(recipient, invitation.id, decision === 'accept', actor) :
          links.respond(recipient, actor, invitation.id, { decision });
        queued = response.then(value => value, error => error);
        await blockedQuery(f.pool, pid, 'INSERT INTO organization_events');
        assert(expiration.getTime() > Date.now(), 'The invitation must still be current when its event write begins waiting');
        await delay(Math.max(0, expiration.getTime() - Date.now()) + 20);
        await blocker.query('COMMIT');
        const result = await queued;
        const stored = (await f.pool.query('SELECT status,decided_at FROM organization_invitations WHERE id=$1', [invitation.id])).rows[0];
        assert.deepEqual(stored, { status: 'pending', decided_at: null }, 'An expired invitation decision must not commit');
        assert.equal((await f.pool.query('SELECT count(*)::int AS count FROM organization_memberships WHERE person_id=$1', [recipient])).rows[0].count, 0);
        assert.equal((await f.pool.query("SELECT count(*)::int AS count FROM organization_events WHERE action IN ('invitation.accepted','invitation.declined')")).rows[0].count, 0);
        assert(result instanceof OrganizationError && result.status === 404 && result.code === 'invitation_not_found');
      } finally { await blocker.query('ROLLBACK'); blocker.release(); await queued; await f.close(); }
    });
  }
}
