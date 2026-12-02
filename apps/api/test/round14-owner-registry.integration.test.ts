import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { Pool } from 'pg';
import type { AuthenticatedSubject } from '../src/auth.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import { OwnedApplicationPageStore, parseOwnedApplicationPageQuery } from '../src/owned-application-page.js';
import { OwnerApplicationProgressStore } from '../src/owner-application-progress.js';
import { ActivationJobStore, claimActivationJob, failActivationJob } from '../src/activation-jobs.js';
import { OperatorStore } from '../src/operators.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { recordFixtureApproval } from './application-review-fixture.js';
import { openIsolatedDatabase } from './isolated-database.js';
const { parseOwnedApplicationPage } = createRequire(import.meta.url)('../../web/lib/owned-application-page.ts');

const refused = (status: number, code: string) => (error: unknown) => error instanceof ApplicationError && error.status === status && error.code === code;
async function ownerFixture(pool: Pool) {
  const owner = randomUUID(), other = randomUUID();
  await pool.query("INSERT INTO persons(id,status) VALUES($1,'active'),($2,'active')", [owner, other]);
  await pool.query("INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES('https://owner-registry.invalid','private-owner-subject',$1)", [owner]);
  const actor: AuthenticatedSubject = { issuer: 'https://owner-registry.invalid', subject: 'private-owner-subject', client: 'accesslobby-web',
    sid: 'private-owner-browser', issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 600 };
  return { owner, other, actor };
}

test('owner portfolio validates bounded native queries instead of accepting repeated/structured filters', () => {
  assert.deepEqual(parseOwnedApplicationPageQuery({ q: '  client_name  ', status: 'active' }), { q: 'client_name', status: 'active', after: null });
  for (const query of [null, [], { q: ['a', 'b'] }, { status: ['active'] }, { after: ['bad'] }, { q: 'x'.repeat(121) },
    { q: 'bad\nquery' }, { status: 'deleted' }, { after: 'bad' }, { personId: randomUUID() }]) {
    assert.throws(() => parseOwnedApplicationPageQuery(query), refused(400, 'invalid_owned_application_query'));
  }
});

test('real PostgreSQL owner portfolio pages25rows, matches literal filters and refuses foreign anchors', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const f = await ownerFixture(pool), ids = Array.from({ length: 31 }, (_, i) => `70000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
    for (let i = 0; i < ids.length; i++) await pool.query(`INSERT INTO applications
      (id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status,trust_class,created_at,
        activated_at,origin_verified_at,origin_verified_host)
      VALUES($1,$2,$3,$4,'https://portfolio.invalid/callback','https://portfolio.invalid/','hidden','grant_required','private-dns-value',$5,
        CASE WHEN $5='active' THEN 'first_party' ELSE 'unreviewed' END,'2026-12-01T19:00:00.123456Z',
        CASE WHEN $5='active' THEN clock_timestamp() END,CASE WHEN $5='active' THEN clock_timestamp() END,'_accesslobby-verify.portfolio.invalid')`,
    [ids[i], `portfolio-${i}`, i === 4 ? 'Literal %_\\ name' : `Portfolio app ${i}`, f.owner, i % 2 ? 'active' : 'cancelled']);
    const foreign = '60000000-0000-4000-8000-000000000001';
    await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge)
      VALUES($1,'foreign-client','Foreign app',$2,'https://foreign.invalid/callback','https://foreign.invalid/','hidden','grant_required','other-private-dns')`, [foreign, f.other]);
    const pages = new OwnedApplicationPageStore(pool);
    const first = await pages.list(f.owner, {}, f.actor);
    assert.equal(first.applications.length, 25); assert.equal(first.nextCursor, ids[24]);
    const second = await pages.list(f.owner, { after: first.nextCursor }, f.actor);
    assert.equal(second.applications.length, 6); assert.equal(second.nextCursor, null);
    assert.equal(parseOwnedApplicationPage(first, { q: '', status: '' })?.applications.length, 25);
    assert.equal(parseOwnedApplicationPage(second, { q: '', status: '', after: first.nextCursor! })?.applications.length, 6);
    assert.deepEqual([...first.applications, ...second.applications].map(row => row.id), ids);
    assert.equal(JSON.stringify(first).includes('private-dns-value'), false);
    assert.equal(JSON.stringify(first).includes(f.actor.subject), false);
    for (const q of ['%', '_', '\\']) assert.deepEqual((await pages.list(f.owner, { q }, f.actor)).applications.map(row => row.id), [ids[4]]);
    const active = await pages.list(f.owner, { status: 'active' }, f.actor);
    assert.equal(active.applications.length, 15); assert(active.applications.every(row => row.status === 'active'));
    assert.equal(parseOwnedApplicationPage(active, { q: '', status: 'active' })?.applications.length, 15);
    assert.equal(parseOwnedApplicationPage({ ...active, applications: [{ ...active.applications[0]!, status: 'requested' }] },
      { q: '', status: 'active' }), null);
    assert.equal(parseOwnedApplicationPage({ ...second, applications: [first.applications[0]!] },
      { q: '', status: '', after: first.nextCursor! }), null);
    await assert.rejects(pages.list(f.owner, { after: foreign }, f.actor), refused(400, 'invalid_owned_application_cursor'));
    await assert.rejects(pages.list(f.owner, { after: randomUUID() }, f.actor), refused(400, 'invalid_owned_application_cursor'));
    await assert.rejects(pages.list(f.owner, { after: ids[0], status: 'active' }, f.actor), refused(400, 'invalid_owned_application_cursor'));
    await assert.rejects(pages.list(f.owner, {}, { ...f.actor, client: 'ordinary-peer' }), refused(403, 'first_party_only'));
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM platform_operator_roles WHERE person_id=$1', [f.owner])).rows[0].n, 0);
  } finally { await close(); }
});

test('real PostgreSQL owner progress separates recorded review, current generations and private activation stages', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const f = await ownerFixture(pool), apps = new ApplicationStore(pool, []), progress = new OwnerApplicationProgressStore(pool);
    const app = await apps.request(f.owner, { clientId: 'owner-progress', name: 'Owner progress', platform: 'web',
      redirectUri: 'https://progress.invalid/callback', logoutUri: 'https://progress.invalid/', visibility: 'hidden', admission: 'grant_required' }, f.actor);
    assert.equal((await progress.detail(f.owner, app.id, f.actor)).phase, 'domain_required');
    await assert.rejects(progress.detail(f.other, app.id, f.actor), refused(404, 'application_not_found'));
    await pool.query("UPDATE applications SET origin_verified_at=clock_timestamp(),origin_verified_host='_accesslobby-verify.progress.invalid' WHERE id=$1", [app.id]);
    assert.equal((await progress.detail(f.owner, app.id, f.actor)).phase, 'review_required');
    const reviewer = await recordFixtureApproval(pool, app.id, 'round14-approval');
    let current = await progress.detail(f.owner, app.id, f.actor);
    assert.equal(current.phase, 'ready_for_operator'); assert.equal(current.approvalCurrent, true);
    assert.equal(current.freshDnsChecked, false); assert.equal(current.consumerUsabilityChecked, false);
    await manageOperatorRole(pool, reviewer, 'revoke', 'application_reviewer', 'round14-reviewer-revoked');
    await manageOperatorRole(pool, reviewer, 'grant', 'application_reviewer', 'round14-reviewer-restored');
    current = await progress.detail(f.owner, app.id, f.actor);
    assert.equal(current.review?.recordedDecision, 'approved'); assert.equal(current.review?.authorizationCurrent, false);
    assert.equal(current.approvalCurrent, false); assert.equal(current.phase, 'review_required');
    await pool.query("UPDATE applications SET name='Owner progress revised' WHERE id=$1", [app.id]);
    await recordFixtureApproval(pool, app.id, 'round14-new-approval', reviewer);
    const requester = randomUUID(); await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [requester]);
    await manageOperatorRole(pool, requester, 'grant', 'application_operator', 'round14-private-requester');
    const jobs = new ActivationJobStore(pool, new OperatorStore(pool));
    current = await progress.detail(f.owner, app.id, f.actor);
    const queued = await jobs.enqueue(requester, app.id, { configurationHash: current.configurationHash, reviewReference: 'round14-new-approval' });
    assert.equal((await progress.detail(f.owner, app.id, f.actor)).phase, 'activation_queued');
    const lease = await claimActivationJob(pool, queued.job.id); assert(lease);
    current = await progress.detail(f.owner, app.id, f.actor);
    assert.equal(current.phase, 'activation_running'); assert.equal(JSON.stringify(current).includes(lease.claimToken), false);
    await failActivationJob(pool, lease, 'activation_dns_unavailable', true);
    current = await progress.detail(f.owner, app.id, f.actor);
    assert.equal(current.phase, 'activation_attention'); assert.equal(current.activation?.state, 'failed');
    for (const secret of [reviewer, requester, f.owner, f.actor.sid!, f.actor.subject, queued.job.id, 'activation_dns_unavailable']) {
      assert.equal(JSON.stringify(current).includes(secret), false, secret);
    }
    await manageOperatorRole(pool, requester, 'revoke', 'application_operator', 'round14-requester-revoked');
    await manageOperatorRole(pool, requester, 'grant', 'application_operator', 'round14-requester-restored');
    assert.equal((await progress.detail(f.owner, app.id, f.actor)).phase, 'ready_for_operator');
    await pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=clock_timestamp() WHERE id=$1", [app.id]);
    current = await progress.detail(f.owner, app.id, f.actor);
    assert.equal(current.phase, 'active'); assert.equal(current.canManageEntry, true);
    assert.equal(current.consumerUsabilityChecked, false); assert.equal(current.freshDnsChecked, false);
    await pool.query("UPDATE applications SET backchannel_logout_uri='https://different.invalid/logout' WHERE id=$1", [app.id]);
    current = await progress.detail(f.owner, app.id, f.actor);
    assert.equal(current.configurationValid, false); assert.equal(current.phase, 'operator_required');
  } finally { await close(); }
});

test('real PostgreSQL new owner reads refuse expiry and a newly ended SID after awaited database work', async () => {
  const { pool, close } = await openIsolatedDatabase();
  const realNow = Date.now; let now = realNow();
  try {
    const f = await ownerFixture(pool), apps = new ApplicationStore(pool, []);
    const app = await apps.request(f.owner, { clientId: 'owner-fence', name: 'Owner fence', redirectUri: 'https://fence.invalid/callback',
      logoutUri: 'https://fence.invalid/', visibility: 'hidden', admission: 'grant_required' }, f.actor);
    for (const kind of ['page', 'progress'] as const) for (const ending of ['expiry', 'revoked'] as const) {
      await pool.query('DELETE FROM revoked_oidc_sessions');
      now = realNow(); Date.now = () => now;
      const actor = { ...f.actor, expiresAt: Math.floor(now / 1000) + 60 };
      let intercepted = false;
      const wrapped = Object.create(pool) as Pool;
      wrapped.connect = (async () => {
        const client = await pool.connect();
        return new Proxy(client, { get(target, key) {
          if (key === 'query') return async (...args: any[]) => {
            const result = await Reflect.apply(target.query, target, args);
            const sql = args[0];
            if (!intercepted && typeof sql === 'string' && (kind === 'page' ? sql.includes('ORDER BY id ASC LIMIT') : sql.includes('END AS review'))) {
              intercepted = true;
              if (ending === 'expiry') now += 61000;
              else await pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 hour')",
                [actor.issuer, actor.sid]);
            }
            return result;
          };
          const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
        } });
      }) as Pool['connect'];
      const result = kind === 'page' ? new OwnedApplicationPageStore(wrapped).list(f.owner, {}, actor) : new OwnerApplicationProgressStore(wrapped).detail(f.owner, app.id, actor);
      await assert.rejects(result, refused(401, 'session_ended')); assert.equal(intercepted, true);
      Date.now = realNow;
    }
  } finally { Date.now = realNow; await close(); }
});
