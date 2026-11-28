import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Pool } from 'pg';
import type { AuthenticatedSubject } from '../src/auth.js';
import { ApplicationReadinessStore } from '../src/application-readiness.js';
import { ApplicationReviewStore } from '../src/application-reviews.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { openIsolatedDatabase } from './isolated-database.js';

const rejected = (status: number) => (error: unknown) => error instanceof OperatorError && error.status === status;
async function waitForBlock(pool: Pool, blocker: number) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const result = await pool.query<{ waiting: boolean }>(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity
      WHERE $1::int=ANY(pg_blocking_pids(pid))) AS waiting`, [blocker]);
    if (result.rows[0]?.waiting) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('Expected the read to wait on the deliberately held PostgreSQL lock');
}
async function fixture(pool: Pool) {
  const actor = randomUUID(), owner = randomUUID(), appId = randomUUID();
  for (const id of [actor, owner]) await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
  await manageOperatorRole(pool, actor, 'grant', 'support_reader', 'read-fence-fixture');
  await pool.query("INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES('https://fence.invalid','reader-subject',$1)", [actor]);
  await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge)
    VALUES($1,$2,'Read fence fixture',$3,'https://fence.invalid/callback','https://fence.invalid/',
      'hidden','grant_required','private-challenge')`, [appId, `fence-${appId}`, owner]);
  const operators = new OperatorStore(pool), reviews = new ApplicationReviewStore(pool, operators);
  const readiness = new ApplicationReadinessStore(pool, operators);
  const auth: AuthenticatedSubject = { issuer: 'https://fence.invalid', subject: 'reader-subject', client: 'accesslobby-web',
    sid: 'private-fence-session', issuedAt: Math.floor(Date.now() / 1000) - 10, expiresAt: Math.floor(Date.now() / 1000) + 300 };
  const reads = [
    (token: AuthenticatedSubject) => operators.people(actor, undefined, undefined, 'active', token),
    (token: AuthenticatedSubject) => operators.organizations(actor, undefined, undefined, 'active', token),
    (token: AuthenticatedSubject) => reviews.list(actor, undefined, undefined, 'requested', token),
    (token: AuthenticatedSubject) => readiness.detail(actor, appId, token),
  ];
  return { actor, auth, reads };
}

test('real PostgreSQL queued directory/readiness reads recheck revoked grants after acquiring actor locks', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const f = await fixture(pool);
    for (const read of f.reads) {
      const blocker = await pool.connect();
      try {
        await blocker.query('BEGIN');
        const pid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
        await blocker.query('SELECT id FROM persons WHERE id=$1 FOR UPDATE', [f.actor]);
        await blocker.query(`UPDATE platform_operator_roles SET revoked_at=now(),revoke_reference='concurrent-read-revoke'
          WHERE person_id=$1 AND role='support_reader'`, [f.actor]);
        const pending = assert.rejects(read(f.auth), rejected(403));
        await waitForBlock(pool, pid);
        await blocker.query('COMMIT');
        await pending;
      } finally { await blocker.query('ROLLBACK'); blocker.release(); }
      await manageOperatorRole(pool, f.actor, 'grant', 'support_reader', 'read-fence-restored');
    }
  } finally { await close(); }
});

test('real PostgreSQL queued directory/readiness reads reject a cutoff advanced after authentication', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const f = await fixture(pool);
    for (let i = 0; i < f.reads.length; i++) {
      const auth = { ...f.auth, issuedAt: f.auth.issuedAt! + i };
      const blocker = await pool.connect();
      try {
        await blocker.query('BEGIN');
        const pid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
        await blocker.query('SELECT id FROM persons WHERE id=$1 FOR UPDATE', [f.actor]);
        await blocker.query('UPDATE persons SET session_not_before=$2,status_version=status_version+1 WHERE id=$1', [f.actor, auth.issuedAt + 1]);
        const pending = assert.rejects(f.reads[i]!(auth), rejected(401));
        await waitForBlock(pool, pid);
        await blocker.query('COMMIT');
        await pending;
      } finally { await blocker.query('ROLLBACK'); blocker.release(); }
    }
  } finally { await close(); }
});

test('real PostgreSQL directory/readiness reads reject expired, foreign, missing or ended browser authentication', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const f = await fixture(pool);
    for (const read of f.reads) {
      await read(f.auth);
      for (const auth of [{ ...f.auth, expiresAt: Math.floor(Date.now() / 1000) - 1 }, { ...f.auth, sid: undefined },
        { ...f.auth, subject: 'foreign-subject' }, { ...f.auth, issuer: 'https://foreign.invalid' },
        { ...f.auth, client: 'other-client' }]) await assert.rejects(read(auth), rejected(401));
    }
    await pool.query(`INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at)
      VALUES($1,$2,now()+interval '1 hour')`, [f.auth.issuer, f.auth.sid]);
    for (const read of f.reads) await assert.rejects(read(f.auth), rejected(401));
  } finally { await close(); }
});

test('real PostgreSQL session ending during a queued directory/readiness selection is rechecked before returning rows', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const f = await fixture(pool);
    for (let i = 0; i < f.reads.length; i++) {
      const auth = { ...f.auth, sid: `private-concurrent-ending-${i}` };
      const blocker = await pool.connect();
      try {
        await blocker.query('BEGIN');
        const pid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
        // Organization listing reads its own table; the other three select applications.
        await blocker.query(i === 1 ? 'LOCK TABLE organizations IN ACCESS EXCLUSIVE MODE' : 'LOCK TABLE applications IN ACCESS EXCLUSIVE MODE');
        const pending = assert.rejects(f.reads[i]!(auth), rejected(401));
        await waitForBlock(pool, pid);
        await pool.query(`INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at)
          VALUES($1,$2,now()+interval '1 hour')`, [auth.issuer, auth.sid]);
        await blocker.query('COMMIT');
        await pending;
      } finally { await blocker.query('ROLLBACK'); blocker.release(); }
    }
  } finally { await close(); }
});
