import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { AuthenticatedSubject } from '../src/auth.js';
import { AuditToolsStore } from '../src/audit-tools.js';
import { OrganizationInspectionStore } from '../src/organization-inspection.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { OrganizationStore } from '../src/organizations.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { openIsolatedDatabase } from './isolated-database.js';

async function fixture() {
  const database = await openIsolatedDatabase();
  const actor = randomUUID();
  await database.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [actor]);
  await manageOperatorRole(database.pool, actor, 'grant', 'support_reader', 'production-read-fixture');
  const auth: AuthenticatedSubject = { issuer: 'https://read-auth.fixture.invalid', subject: randomUUID(),
    sid: randomUUID(), client: 'accesslobby-web', issuedAt: Math.floor(Date.now() / 1000),
    expiresAt: Math.floor(Date.now() / 1000) + 300 };
  await database.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)',
    [auth.issuer, auth.subject, actor]);
  const org = await new OrganizationStore(database.pool).create(actor, 'Private investigation fixture');
  const operators = new OperatorStore(database.pool);
  return { ...database, actor, auth, org, audit: new AuditToolsStore(database.pool, operators),
    organizations: new OrganizationInspectionStore(database.pool, operators) };
}

const operations = [
  { name: 'audit list', table: 'operator_audit_events', run: (f: Awaited<ReturnType<typeof fixture>>) => f.audit.list(f.actor, {}, f.auth) },
  { name: 'audit CSV', table: 'operator_audit_events', run: (f: Awaited<ReturnType<typeof fixture>>) => f.audit.export(f.actor, {}, f.auth) },
  { name: 'organization detail', table: 'organizations', run: (f: Awaited<ReturnType<typeof fixture>>) => f.organizations.detail(f.actor, f.org.id, f.auth) },
  { name: 'organization invitations', table: 'organization_invitations', run: (f: Awaited<ReturnType<typeof fixture>>) => f.organizations.invitations(f.actor, f.org.id, undefined, f.auth) },
  { name: 'organization events', table: 'organization_events', run: (f: Awaited<ReturnType<typeof fixture>>) => f.organizations.events(f.actor, f.org.id, undefined, f.auth) },
];

for (const operation of operations) {
  test(`queued ${operation.name} cannot disclose records after its browser session ends`, async () => {
    const f = await fixture();
    const blocker = await f.pool.connect();
    let locked = false;
    let pending: Promise<{ error?: unknown; value?: unknown }> | undefined;
    try {
      const blockerPid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await blocker.query('BEGIN'); locked = true;
      // Table identifiers are fixed source constants, never request input.
      await blocker.query(`LOCK TABLE ${operation.table} IN ACCESS EXCLUSIVE MODE`);
      pending = operation.run(f).then((value: unknown) => ({ value }), (error: unknown) => ({ error }));
      let waiting = false;
      for (let i = 0; i < 200; i++) {
        const result = await f.pool.query(`SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE $1
            AND $2::int=ANY(pg_blocking_pids(pid))`, [`%${operation.table}%`, blockerPid]);
        if (result.rowCount) { waiting = true; break; }
        await delay(5);
      }
      assert.equal(waiting, true, 'actual protected query must be waiting before session termination');
      await f.pool.query(`INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at)
        VALUES($1,$2,clock_timestamp()+interval '5 minutes')`, [f.auth.issuer, f.auth.sid]);
      await blocker.query('COMMIT'); locked = false;
      const result = await pending;
      assert(result.error instanceof OperatorError && result.error.status === 401 && result.error.code === 'session_ended',
        'ended authentication must return401 without the record/export');
      assert.equal('value' in result, false);
    } finally {
      if (locked) await blocker.query('ROLLBACK');
      await pending;
      blocker.release();
      await f.close();
    }
  });
}
