import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Pool } from 'pg';
import type { AuthenticatedSubject } from '../src/auth.js';
import { historyYears, hourlyHistoryRemoval, setHistoryPeriod } from '../src/history-retention.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { applyMigrations, loadMigrationManifest } from '../src/migration-runner.js';
import { OperatorStore } from '../src/operators.js';
import { PageSpeed, parseVisit, speedMinimum } from '../src/page-speed.js';
import { grantRuntimeAccess } from '../src/runtime-role.js';

const enabled = { skip: !process.env.TEST_DATABASE_URL };

async function fixture() {
  const name = 'alhis_' + randomBytes(8).toString('hex'), admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 1 });
  await admin.query('CREATE SCHEMA ' + name);
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 3, options: '-c search_path=' + name });
  pool.on('error', () => {});
  await applyMigrations(pool, loadMigrationManifest());
  return { name, admin, pool, close: async () => { await pool.end(); await admin.query('DROP SCHEMA ' + name + ' CASCADE'); await admin.end(); } };
}

test('HIS-001: the history period is off unless set, and a wrong value stops the install', () => {
  for (const off of [undefined, '']) assert.equal(historyYears(off), null);
  assert.equal(historyYears('7'), 7);
  for (const bad of ['0', '21', '-1', '1.5', 'seven', ' 3', '07']) assert.throws(() => historyYears(bad), /invalid_history_period/);
});

test('HIS-001: only history past the period goes, oldest first, and nobody can shorten it', enabled, async () => {
  const f = await fixture();
  try {
    const add = (days: number) => f.pool.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference,occurred_at)
      VALUES(NULL,'application.suspended','application','x','history-fixture',now()-make_interval(days=>$1))`, [days]);
    for (const days of [1500, 1200, 800, 400, 10]) await add(days);
    const left = async () => Number((await f.pool.query('SELECT count(*) FROM operator_audit_events')).rows[0].count);
    await hourlyHistoryRemoval()(f.pool); assert.equal(await left(), 5, 'without a period everything stays');
    await setHistoryPeriod(f.pool, 3);
    let now = 0; const hourly = hourlyHistoryRemoval(() => now);
    assert.equal(await hourly(f.pool), 2); assert.equal(await left(), 3);
    await setHistoryPeriod(f.pool, 2);
    assert.equal(await hourly(f.pool), 0, 'once an hour'); now += 3_600_000;
    assert.equal(await hourly(f.pool), 1); assert.equal(await left(), 2);
    await assert.rejects(f.pool.query('UPDATE history_period SET years=0'), /violates check constraint/);
    await assert.rejects(f.pool.query("DELETE FROM operator_audit_events WHERE occurred_at > now() - interval '1 year'"), /append-only/);
    await assert.rejects(f.pool.query('UPDATE operator_audit_events SET action=action'), /append-only/);

    // The API's own role can read the period and start the removal, and do nothing else to either.
    const role = 'alhis_' + randomBytes(6).toString('hex'); await f.admin.query(`CREATE ROLE ${role} NOLOGIN`);
    const db = await f.pool.connect();
    try {
      await grantRuntimeAccess(db, role, f.name, { connect: false });
      await db.query(`SET ROLE ${role}`);
      assert.equal((await db.query('SELECT years FROM history_period')).rows[0].years, 2);
      assert.equal((await db.query('SELECT remove_old_history(100) AS n')).rows[0].n, 0);
      for (const sql of ['UPDATE history_period SET years=1', 'DELETE FROM history_period', "DELETE FROM operator_audit_events WHERE occurred_at < now() - interval '1 year'"]) {
        await assert.rejects(db.query(sql), /permission denied/);
      }
    } finally { await db.query('RESET ROLE'); await db.query(`DROP OWNED BY ${role}`); await db.query(`DROP ROLE ${role}`); db.release(); }
    await setHistoryPeriod(f.pool, null); now += 3_600_000;
    assert.equal(await hourly(f.pool), 0); assert.equal(await left(), 2);
  } finally { await f.close(); }
});

test('SPD-001: a visit is one known page, a device and up to three numbers', () => {
  assert.deepEqual(parseVisit({ page: '/', device: 'phone', load: 1800, shift: 0 })!.map(row => [row.metric, row.step]), [['load', 3], ['shift', 0]]);
  assert.equal(parseVisit({ page: '/', device: 'phone', load: 60_000 })![0]!.step, 9, 'slower than every step');
  for (const bad of [null, [], {}, { page: '/', device: 'phone' }, { page: '/people/ama', device: 'phone', load: 1 }, { page: '/', device: 'tablet', load: 1 }, { page: '/', device: 'phone', load: -1 },
    { page: '/', device: 'phone', load: '9' }, { page: '/', device: 'phone', load: 1, person: 'x' }, { page: '/', device: 'phone', load: 1e9 }]) assert.equal(parseVisit(bad), null);
});

test('SPD-001: totals are saved by day, and a figure needs enough visits', enabled, async () => {
  const f = await fixture();
  try {
    const id = randomUUID(), subject = randomUUID(), issuer = 'https://iam.speed.example.test/realms/private', seconds = Math.floor(Date.now() / 1000);
    await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
    await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [issuer, subject, id]);
    const auth: AuthenticatedSubject = { issuer, subject, client: 'accesslobby-web', sid: randomUUID(), issuedAt: seconds - 1, expiresAt: seconds + 300, acr: '2' };
    const speed = new PageSpeed(f.pool, new OperatorStore(f.pool));
    await assert.rejects(speed.overview(id, auth), (error: { code?: string }) => error.code === 'operator_access_denied');
    await manageOperatorRole(f.pool, id, 'grant', 'support_reader', 'speed-fixture');
    for (let visit = 0; visit < speedMinimum; visit++) speed.add(parseVisit({ page: '/', device: 'phone', load: visit < 40 ? 900 : 5000 })!);
    speed.add(parseVisit({ page: '/help', device: 'computer', reply: 40 })!);
    await speed.flush(); await speed.flush();
    speed.add(parseVisit({ page: '/', device: 'phone', load: 900 })!); await speed.flush();
    const report = await speed.overview(id, auth);
    assert.deepEqual(report.pages, [{ page: '/', device: 'phone', load: { visits: speedMinimum + 1, within: 1000 }, reply: null, shift: null },
      { page: '/help', device: 'computer', load: null, reply: null, shift: null }]);
    await f.pool.query("INSERT INTO page_speed_days VALUES(current_date-100,'/','phone','load',1,5)");
    speed.add(parseVisit({ page: '/', device: 'phone', load: 900 })!); await speed.flush();
    assert.equal((await f.pool.query('SELECT 1 FROM page_speed_days WHERE day < current_date-60')).rowCount, 0, 'old days go');
  } finally { await f.close(); }
});
