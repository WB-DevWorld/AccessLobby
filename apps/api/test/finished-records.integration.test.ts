import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Pool } from 'pg';
import { AccessRequestStore } from '../src/access-requests.js';
import { countDueRecords, dailyRecordRemoval, dueRecordsSql, finishedRecordRemovalEnabled, removeFinishedRecords } from '../src/finished-records.js';
import { loadMigrationManifest } from '../src/migration-runner.js';
import { appendOnlyTables } from '../src/runtime-role.js';
import { companyAccessFixture } from './company-access-fixture.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const hour = 3_600_000;
const none = { sessions: 0, entryRequests: 0, accessRequests: 0, notices: 0, jobs: 0 };

test('RET-001: off unless switched on, at 04:30 UTC and never because a worker started', async () => {
  for (const off of [undefined, '', 'false']) assert.equal(finishedRecordRemovalEnabled(off), false);
  assert.equal(finishedRecordRemovalEnabled('true'), true);
  for (const bad of ['1', 'yes', 'TRUE']) assert.throws(() => finishedRecordRemovalEnabled(bad), /must be true or false/);

  let now = Date.parse('2027-01-03T16:05:00Z'), answer = { ...none }, calls = 0;
  const pool = { query: async () => { calls++; return { rows: [{ removed: answer }] }; } } as unknown as Pool;
  const daily = dailyRecordRemoval(true, () => now, 10), off = dailyRecordRemoval(false, () => now, 10);
  assert.equal(await daily(pool), null, 'an install removes nothing');
  now = Date.parse('2027-01-04T04:29:59Z'); assert.equal(await daily(pool), null);
  now = Date.parse('2027-01-04T04:30:00Z'); answer = { ...none, notices: 10 };
  assert.deepEqual(await daily(pool), answer);
  answer = { ...none, notices: 3 }; assert.deepEqual(await daily(pool), answer, 'a full batch goes on at the next pass');
  now += 23 * hour; assert.equal(await daily(pool), null);
  now += hour; assert.deepEqual(await daily(pool), answer);
  now += 1000 * hour; assert.equal(await off(pool), null);
  assert.equal(calls, 3);
});

test('RET-001: the runbook carries the same read-only count', () => {
  assert.ok(readFileSync(new URL('../../../docs/runbooks/finished-records.md', import.meta.url), 'utf8').includes(dueRecordsSql));
});

test('RET-001: only what is due goes, nothing in use goes, and two more installs follow cleanly', live, async () => {
  const f = await companyAccessFixture();
  const q = async <T extends Record<string, unknown>>(sql: string, values: unknown[] = []) => (await f.pool.query<T>(sql, values)).rows;
  /** Fixture only: gives rows an age that the guards would refuse. */
  const aged = async (table: string, work: () => Promise<unknown>) => {
    await f.pool.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
    try { await work(); } finally { await f.pool.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`); }
  };
  try {
    // Sessions: 30 days, whether or not the person ever comes back.
    for (const days of [40, 31, 29, 1]) {
      const age = [f.james, days];
      await q(`INSERT INTO account_security_events(person_id,action,client_id,handle,receipt_count,occurred_at) VALUES($1,'app_session_ended','app-'||$2::int,gen_random_uuid(),1,now()-make_interval(days=>$2))`, age);
      await q(`INSERT INTO account_session_endings(handle,person_id,expected_state,receipt_count,ended_at) VALUES(gen_random_uuid(),$1,repeat('a',64),1,now()-make_interval(days=>$2))`, age);
      await q(`INSERT INTO console_session_endings(handle,person_id,actor_person_id,expected_state,reference,receipt_count,ended_at) VALUES(gen_random_uuid(),$1,$1,repeat('a',64),'fixture',1,now()-make_interval(days=>$2))`, age);
    }

    // Questions to an app: [name, asked, declined, let in] and whether the row stays.
    const entry: [string | null, number, number | null, boolean, boolean][] = [['Waiting', 5, null, false, true], ['Just ran out', 45, null, false, true],
      ['Ran out', 61, null, false, false], [null, 90, 31, false, false], [null, 90, 29, false, true], ['Was let in', 500, null, true, true]];
    const kept: string[] = [];
    for (const [name, asked, declined, letIn, stays] of entry) {
      const person = randomUUID(); if (stays) kept.push(person);
      await q("INSERT INTO persons(id,status) VALUES($1,'active')", [person]);
      await q(`INSERT INTO application_entry_requests(application_id,person_id,name,requested_at,declined_at) VALUES($1,$2,$3,now()-make_interval(days=>$4),now()-make_interval(days=>$5::int))`, [f.app.id, person, name, asked, declined]);
      if (letIn) await q(`INSERT INTO application_grants(application_id,person_id,status,granted_by,granted_at) VALUES($1,$2,'active',$3,now()-make_interval(days=>$4))`, [f.app.id, person, f.publisherOwner, asked - 1]);
    }

    // Requests for access in a company: answered, cancelled, run out, and with access that lasts.
    const requests = new AccessRequestStore(f.pool), made: Record<string, string> = {}, given: Record<string, string> = {};
    const ask = async (label: string, capability: string) => { made[label] = (await requests.request(f.james, f.a.id, { capability, reason: `Reason ${label}`, days: 30 })).request.id; return made[label]!; };
    for (const [label, capability] of [['ended', 'studio.write'], ['lasting', 'project.read']] as const) {
      given[label] = (await requests.decide(f.aOwner, f.a.id, await ask(label, capability), { decision: 'approve' })).request.assignmentId!;
    }
    for (const label of ['declined', 'recently declined']) await requests.decide(f.aOwner, f.a.id, await ask(label, 'sales.read'), { decision: 'decline', note: 'Not now' });
    await ask('ran out', 'sales.read'); await ask('open', 'finance');
    await aged('organization_access_requests', async () => {
      await q(`UPDATE organization_access_requests SET requested_at=now()-interval '20 months',expires_at=now()-interval '19 months',
        decided_at=CASE WHEN decided_at IS NULL THEN NULL WHEN id=$2 THEN now()-interval '11 months' ELSE now()-interval '19 months' END WHERE id<>$1`, [made.open, made['recently declined']]);
    });
    await aged('organization_assignments', async () => {
      await q(`UPDATE organization_assignments SET starts_at=now()-interval '19 months',expires_at=now()-interval '18 months' WHERE id=$1`, [given.ended]);
      await q(`UPDATE organization_assignments SET starts_at=now()-interval '19 months',expires_at=now()-interval '2 months' WHERE id=$1`, [given.lasting]);
    });

    // Notices: a year old, of which one was not received and one proves a departure. Each stream keeps its newest.
    await q('INSERT INTO authority_event_recipients(application_id,enrolled_by) VALUES($1,$2)', [f.app.id, f.publisherOwner]);
    for (let i = 0; i < 6; i++) await q("SELECT append_authority_event('application',$1,'grant.granted',$2,'{}')", [f.app.id, f.james]);
    const notices = (await q<{ id: string }>("SELECT id FROM authority_events WHERE scope_id=$1 AND scope_kind='application' ORDER BY revision DESC LIMIT 6", [f.app.id])).map(row => row.id).reverse();
    await q("UPDATE authority_event_deliveries SET status='delivered',delivered_at=now() WHERE event_id=ANY($1)", [notices]);
    await q("UPDATE authority_event_deliveries SET status='pending',delivered_at=NULL WHERE event_id=$1", [notices[1]]);
    await q("UPDATE authority_event_deliveries SET status='escalated',delivered_at=NULL WHERE event_id=$1", [notices[2]]);
    await f.organizations.leaveOrRemove(f.bOwner, f.companyB.id, f.james);
    const departure = (await q<{ id: string }>('SELECT id FROM organization_departures WHERE person_id=$1', [f.james]))[0]!.id;
    await aged('organization_departure_apps', async () => {
      await q(`INSERT INTO organization_departure_apps(departure_id,application_id,entry_ended,access_ended,open_sessions,notice_event_id) VALUES($1,$2,true,true,0,$3)
        ON CONFLICT (departure_id,application_id) DO UPDATE SET notice_event_id=EXCLUDED.notice_event_id`, [departure, f.app.id, notices[3]]);
    });
    await aged('authority_events', () => q("UPDATE authority_events SET recorded_at=now()-interval '13 months' WHERE id<>$1", [notices[4]]));
    const newest = (await q<{ id: string }>('SELECT DISTINCT ON (scope_kind,scope_id) id FROM authority_events ORDER BY scope_kind,scope_id,revision DESC')).map(row => row.id);

    // Jobs: old and finished, but not the newest, not the one in use, not one that still waits.
    const review = (await q<{ id: string }>(`INSERT INTO application_reviews(application_id,reviewer_person_id,decision,reference,configuration_hash,reviewer_grant_version,reviewer_person_version)
      VALUES($1,$2,'approved','fixture',repeat('a',64),1,0) RETURNING id`, [f.app.id, f.publisherOwner]))[0]!.id;
    const jobs: string[] = [];
    for (const [index, [status, months]] of ([['failed', 20], ['succeeded', 19], ['queued', 18], ['failed', 11], ['succeeded', 15]] as const).entries()) {
      const id = randomUUID(); jobs.push(id);
      await q(`INSERT INTO application_activation_jobs(id,application_id,review_id,configuration_hash,review_reference,requested_by,requester_grant_version,requester_person_version,
        reviewer_grant_version,reviewer_person_version,owner_person_version,status,created_at,updated_at)
        VALUES($1,$2,$3,repeat($4::text,64),'fixture',$5,1,0,1,0,0,$6,now()-interval '21 months'+make_interval(days=>$4::int),now()-make_interval(months=>$7))`, [id, f.app.id, review, String(index), f.publisherOwner, status, months]);
    }
    await aged('applications', () => q('UPDATE applications SET activation_job_id=$2 WHERE id=$1', [f.app.id, jobs[1]]));

    const before = await countDueRecords(f.pool);
    assert.deepEqual({ ...before, notices: 0 }, { sessions: 6, entryRequests: 2, accessRequests: 3, notices: 0, jobs: 1 });
    assert.ok(before.notices >= 1);
    assert.deepEqual(await removeFinishedRecords(f.pool), before, 'the count says exactly what goes');
    assert.deepEqual(await countDueRecords(f.pool), none);
    assert.deepEqual(await removeFinishedRecords(f.pool), none);

    const check = async () => {
      for (const [table, column] of [['account_security_events', 'occurred_at'], ['account_session_endings', 'ended_at'], ['console_session_endings', 'ended_at']]) {
        assert.deepEqual((await q(`SELECT count(*)::int AS n,min(${column})>now()-interval '30 days' AS young FROM ${table}`))[0], { n: 2, young: true }, table);
      }
      assert.deepEqual((await q<{ person_id: string }>('SELECT person_id FROM application_entry_requests')).map(row => row.person_id).sort(), [...kept].sort());
      assert.deepEqual((await q<{ id: string }>('SELECT id FROM organization_access_requests')).map(row => row.id).sort(), [made.lasting, made['recently declined'], made.open].sort());
      const left = new Set((await q<{ id: string }>('SELECT id FROM authority_events')).map(row => row.id));
      assert.deepEqual(notices.map(id => left.has(id)), [false, true, true, true, true, true], 'undelivered, departure proof, young and newest stay');
      assert.ok(newest.every(id => left.has(id)));
      assert.deepEqual((await q<{ id: string }>('SELECT id FROM application_activation_jobs')).map(row => row.id).sort(), jobs.slice(1).sort());
    };
    await check();

    // The pages that read these records still work.
    assert.equal((await requests.listForInstallation(f.aOwner, f.a.id)).requests.length, 1);
    assert.equal((await q(`SELECT 1 FROM organization_departure_apps x JOIN authority_events e ON e.id=x.notice_event_id
      JOIN authority_event_deliveries v ON v.event_id=x.notice_event_id AND v.application_id=x.application_id WHERE x.departure_id=$1`, [departure])).length, 1);

    // Every install runs every file again: this release, the live one before it, and this one.
    const manifest = loadMigrationManifest(), db = await f.pool.connect();
    try {
      for (const files of [manifest, manifest, manifest.filter(row => row.name < '095'), manifest]) for (const file of files) await db.query('DO $$ BEGIN END $$;\n' + file.sql);
    } finally { db.release(); }
    await check();
    assert.deepEqual(await removeFinishedRecords(f.pool), none);

    // Nobody can take a young, newest or answered record by asking the table itself.
    for (const sql of ['DELETE FROM authority_events', 'DELETE FROM organization_access_requests', "UPDATE authority_events SET kind='a.b'", "UPDATE organization_access_requests SET reason='other'"]) {
      await assert.rejects(f.pool.query(sql), (error: { code?: string }) => ['55000', '42501', '23503'].includes(error.code!), sql);
    }
    await check();

    // A stream goes on from its own number, and then its former newest may go too.
    const revision = async () => Number((await q<{ r: string }>("SELECT max(revision)::text AS r FROM authority_events WHERE scope_id=$1", [f.app.id]))[0]!.r);
    const last = await revision(); await q("SELECT append_authority_event('application',$1,'grant.revoked',$2,'{}')", [f.app.id, f.james]);
    assert.equal(await revision(), last + 1);
    assert.deepEqual(await removeFinishedRecords(f.pool), { ...none, notices: 1 });
  } finally { await f.close(); }
});

test('RET-001: the API role starts the removal and cannot delete notices itself', live, async () => {
  assert.ok((appendOnlyTables as readonly string[]).includes('authority_events'));
  const f = await companyAccessFixture(), role = 'alret_' + randomBytes(6).toString('hex');
  const db = await f.pool.connect();
  try {
    const schema = (await db.query<{ s: string }>('SELECT current_schema() AS s')).rows[0]!.s;
    await db.query('SET ROLE NONE'); await db.query(`CREATE ROLE ${role} NOLOGIN`);
    const { grantRuntimeAccess } = await import('../src/runtime-role.js');
    await grantRuntimeAccess(db, role, schema, { connect: false });
    await db.query(`SET ROLE ${role}`);
    assert.deepEqual((await db.query('SELECT remove_finished_records(5) AS r')).rows[0].r, none);
    await assert.rejects(db.query('DELETE FROM authority_events'), /permission denied/);
  } finally {
    await db.query('RESET ROLE'); await db.query(`DROP OWNED BY ${role}`); await db.query(`DROP ROLE ${role}`); db.release(); await f.close();
  }
});
