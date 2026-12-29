import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { OperatorAccessDirectoryStore } from '../src/operator-access-directory.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OperatorError } from '../src/operators.js';
import { SessionRevocations } from '../src/logout.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const auth = () => ({ issuer: 'https://isolated-operator.example.test', subject: 'isolated-subject',
  client: 'accesslobby-web', sid: randomUUID(), issuedAt: Math.floor(Date.now() / 1000), expiresAt: Math.floor(Date.now() / 1000) + 300 });
const rejected = (status: number, code: string) => (e: unknown) => e instanceof OperatorError && e.status === status && e.code === code;

test('operator access directory filters and pages actual grant holders, preserving effective status and privacy', live, async () => {
  const { pool, close } = await openIsolatedDatabase();
  const actor = randomUUID(), subject = auth(), store = new OperatorAccessDirectoryStore(pool);
  try {
    await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [actor]);
    await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [subject.issuer, subject.subject, actor]);
    await manageOperatorRole(pool, actor, 'grant', 'support_reader', 'directory-reader-1');
    const ids = Array.from({ length: 28 }, (_, i) => `11111111-1234-4000-8000-${String(i).padStart(12, '0')}`);
    for (const id of ids) {
      await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
      await manageOperatorRole(pool, id, 'grant', 'application_reviewer', 'directory-reviewer-1');
    }
    await manageOperatorRole(pool, ids[0], 'revoke', 'application_reviewer', 'directory-revoked-1');
    await pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [ids[1]]);
    await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)',
      [subject.issuer, 'PRIVATE_PROVIDER_VALUE', ids[1]]);
    const first = await store.list(actor, subject, { q: '1111', role: 'application_reviewer' });
    assert.equal(first.operators.length, 25); assert(first.nextCursor);
    assert.equal(first.operators[0]!.personId, ids[1]);
    assert.equal(first.operators[0]!.grants[0]!.effective, false);
    const second = await store.list(actor, subject, { q: '1111', role: 'application_reviewer', after: first.nextCursor! });
    assert.equal(second.operators.length, 2); assert.equal(second.nextCursor, null);
    assert(!first.operators.some(row => second.operators.some(other => other.personId === row.personId)));
    const revoked = await store.list(actor, subject, { q: '1111', state: 'revoked' });
    assert.equal(revoked.operators.length, 1); assert.equal(revoked.operators[0]!.personId, ids[0]);
    assert.equal(revoked.operators[0]!.grants[0]!.revokeReference, 'directory-revoked-1');
    assert.equal(revoked.operators[0]!.grants[0]!.effective, false);
    const all = await store.list(actor, subject, { q: ids[0]!, state: 'all' });
    assert.equal(all.operators.length, 1);
    assert(!JSON.stringify([first, second, revoked]).includes('PRIVATE_PROVIDER_VALUE'));
    assert(!JSON.stringify(first).includes(subject.sid));
    assert.equal((await pool.query('SELECT count(*) FROM platform_operator_roles')).rows[0].count, '29');
  } finally { await close(); }
});

test('operator access directory denies ordinary, peer, expired, old-cutoff, revoked-session and revoked-role authority', live, async () => {
  const { pool, close } = await openIsolatedDatabase();
  const actor = randomUUID(), ordinary = randomUUID(), subject = auth(), store = new OperatorAccessDirectoryStore(pool);
  try {
    await pool.query("INSERT INTO persons(id,status) VALUES($1,'active'),($2,'active')", [actor, ordinary]);
    await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [subject.issuer, subject.subject, actor]);
    await manageOperatorRole(pool, actor, 'grant', 'support_reader', 'directory-reader-2');
    await assert.rejects(store.list(ordinary, subject, { unexpected: 'field' }), rejected(403, 'operator_access_denied'));
    await assert.rejects(store.list(actor, { ...subject, client: 'peer-client' }), rejected(403, 'operator_access_denied'));
    await assert.rejects(store.list(actor, { ...subject, expiresAt: 1 }), rejected(401, 'session_ended'));
    await pool.query('UPDATE persons SET session_not_before=$2 WHERE id=$1', [actor, subject.issuedAt + 1]);
    await assert.rejects(store.list(actor, subject), rejected(401, 'session_ended'));
    await pool.query('UPDATE persons SET session_not_before=0 WHERE id=$1', [actor]);
    await new SessionRevocations(pool).revoke(subject.issuer, subject.sid, randomUUID());
    await assert.rejects(store.list(actor, subject), rejected(401, 'session_ended'));
    await pool.query('DELETE FROM revoked_oidc_sessions');
    await manageOperatorRole(pool, actor, 'revoke', 'support_reader', 'directory-reader-revoked');
    await assert.rejects(store.list(actor, subject), rejected(403, 'operator_access_denied'));
  } finally { await close(); }
});

test('operator directory rejects unknown, repeated and malformed queries after authorization', live, async () => {
  const { pool, close } = await openIsolatedDatabase();
  const actor = randomUUID(), store = new OperatorAccessDirectoryStore(pool), subject = auth();
  try {
    await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [actor]);
    await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [subject.issuer, subject.subject, actor]);
    await manageOperatorRole(pool, actor, 'grant', 'identity_operator', 'directory-reader-3');
    for (const query of [{ unknown: 'x' }, { role: ['support_reader'] }, { q: 'a' },
      { state: 'effective' }, { role: 'owner' }, { q: ['Ama'] }, { q: 'a'.repeat(121) }, { q: '1111\n' }, []]) {
      await assert.rejects(store.list(actor, subject, query), rejected(400, 'invalid_operator_directory_query'));
    }
    // NAM-002: any other text is a name to look for, and never becomes part of the query itself.
    for (const q of ["' OR 1=1", '%%', '__', '\\\\']) assert.deepEqual((await store.list(actor, subject, { q })).operators, []);
    await assert.rejects(store.list(actor, subject, { after: 'no-cursor' }), rejected(400, 'invalid_operator_directory_cursor'));
  } finally { await close(); }
});
