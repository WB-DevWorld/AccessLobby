import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { AuthenticatedSubject } from '../src/auth.js';
import { ApplicationStore } from '../src/applications.js';
import { openIsolatedDatabase } from './isolated-database.js';

for (const visibility of ['hidden', 'discoverable'] as const) {
  test(`${visibility} discovery uses the grant deadline after actual launch metadata waiting`, async () => {
    const f = await openIsolatedDatabase();
    const owner = randomUUID(), person = randomUUID();
    const auth: AuthenticatedSubject = { issuer: 'https://discovery.fixture.invalid', subject: randomUUID(), sid: randomUUID(),
      client: 'accesslobby-web', issuedAt: Math.floor(Date.now() / 1000), expiresAt: Math.floor(Date.now() / 1000) + 300 };
    const applications = new ApplicationStore(f.pool, ['accesslobby-web']);
    const blocker = await f.pool.connect();
    let held = false;
    let pending: Promise<Awaited<ReturnType<ApplicationStore['visible']>>> | undefined;
    try {
      await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active'),($2,'active')", [owner, person]);
      await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [auth.issuer, auth.subject, person]);
      const app = await applications.request(owner, { clientId: `discovery-${randomUUID()}`, name: 'Discovery deadline fixture',
        redirectUri: 'https://discovery.example.test/callback', logoutUri: 'https://discovery.example.test/', visibility, admission: 'grant_required' });
      await f.pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now() WHERE id=$1", [app.id]);
      await f.pool.query(`INSERT INTO application_launches(application_id,launch_url,revision,updated_by,reference)
        VALUES($1,'https://discovery.example.test/start',1,$2,'discovery-deadline-fixture')`, [app.id, owner]);
      const expiry = new Date(Date.now() + 2000);
      await applications.grant(owner, app.id, person, expiry.toISOString());
      const pid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await blocker.query('BEGIN'); held = true;
      await blocker.query('LOCK TABLE application_launches IN ACCESS EXCLUSIVE MODE');
      pending = applications.visible(person, auth, true);
      // Retain a rejection handler immediately; cleanup will await the result.
      void pending.catch(() => {});
      let blocked = false;
      for (let i = 0; i < 200; i++) {
        if ((await f.pool.query("SELECT 1 FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid)) AND query LIKE '%application_launches%'", [pid])).rowCount) {
          blocked = true; break;
        }
        await delay(5);
      }
      assert.equal(blocked, true, 'actual metadata query must wait while the grant is still current');
      assert(expiry.getTime() > Date.now(), 'fixture must enter its metadata wait before expiry');
      await delay(Math.max(0, expiry.getTime() - Date.now()) + 100);
      await blocker.query('COMMIT'); held = false;
      const rows = await pending;
      if (visibility === 'hidden') assert.deepEqual(rows, []);
      else {
        assert.equal(rows.length, 1); assert.equal(rows[0]!.admitted, false);
        assert.equal('launchUrl' in rows[0]!, false);
        assert.deepEqual(Object.keys(rows[0]!).sort(), ['admission', 'admitted', 'clientId', 'grantEnded', 'id', 'name', 'platform', 'visibility']);
        assert.equal((rows[0] as { grantEnded?: string }).grantEnded, 'expired');
      }
      assert.equal((await f.pool.query('SELECT count(*)::int AS count FROM application_grants WHERE application_id=$1', [app.id])).rows[0].count, 1);
    } finally {
      if (held) await blocker.query('ROLLBACK');
      await pending;
      blocker.release();
      await f.close();
    }
  });
}
