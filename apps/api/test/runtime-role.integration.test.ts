import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { Pool } from 'pg';
import { openIsolatedDatabase } from './isolated-database.js';
import { ensureRuntimeLogin, grantRuntimeAccess, runtimeRoleName, RuntimeRoleError } from '../src/runtime-role.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const code = (expected: string) => (error: unknown) => error instanceof RuntimeRoleError && error.code === expected;

test('runtime role names and passwords are validated before any SQL', async () => {
  for (const bad of [undefined, '', 'A', 'ab', 'x;drop', 'role name', '1role', 'r'.repeat(64)]) {
    assert.throws(() => runtimeRoleName(bad), code('invalid_runtime_role'));
  }
  assert.equal(runtimeRoleName('accesslobby_api'), 'accesslobby_api');
  const unused = { query: async () => { throw new Error('no SQL expected'); } } as never;
  await assert.rejects(ensureRuntimeLogin(unused, 'accesslobby_api', 'short'), code('invalid_runtime_password'));
  await assert.rejects(ensureRuntimeLogin(unused, 'accesslobby_api', 'x'.repeat(30) + '\n'), code('invalid_runtime_password'));
});

test('the API runtime role reads and writes rows but cannot change schema, history or the migration ledger', live, async () => {
  const f = await openIsolatedDatabase();
  const schema = (await f.pool.query<{ schema: string }>('SELECT current_schema() AS schema')).rows[0]!.schema;
  const owner = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 1, options: `-c search_path=${schema}` });
  const role = `aliso_rt_${randomBytes(6).toString('hex')}`;
  const client = await owner.connect();
  try {
    await assert.rejects(ensureRuntimeLogin(client, (await client.query('SELECT current_user')).rows[0].current_user,
      randomBytes(24).toString('base64url')), (error: unknown) => error instanceof RuntimeRoleError);
    await ensureRuntimeLogin(client, role, randomBytes(24).toString('base64url'));
    // Repeating it (every deploy) updates the same role rather than failing.
    await ensureRuntimeLogin(client, role, randomBytes(24).toString('base64url'));
    const attributes = (await client.query('SELECT rolsuper,rolcreatedb,rolcreaterole,rolcanlogin,rolinherit,rolbypassrls FROM pg_roles WHERE rolname=$1', [role])).rows[0];
    assert.deepEqual(attributes, { rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolcanlogin: true, rolinherit: false, rolbypassrls: false });
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations(version text PRIMARY KEY)");
    const granted = await grantRuntimeAccess(client, role, schema);
    assert(granted.tables > 20);
    assert.deepEqual(await grantRuntimeAccess(client, role, schema), granted);
    await client.query(`SET ROLE ${role}`);
    const denied = async (sql: string) => {
      await assert.rejects(client.query(sql), (error: { code?: string }) => error.code === '42501', sql);
    };
    await client.query('BEGIN');
    assert.equal((await client.query('SELECT count(*)::int AS n FROM persons')).rows[0].n >= 0, true);
    // Row writes are allowed (no rows match, so nothing changes).
    await client.query('UPDATE persons SET status=status WHERE false');
    await client.query('DELETE FROM persons WHERE false');
    await client.query('UPDATE operator_audit_events SET action=action WHERE false');
    await client.query('ROLLBACK');
    for (const sql of ['CREATE TABLE runtime_probe(id int)', 'ALTER TABLE persons ADD COLUMN runtime_probe int',
      'DROP TABLE persons', 'TRUNCATE persons', 'DELETE FROM operator_audit_events', 'DELETE FROM application_events',
      'DELETE FROM organization_events', 'SELECT * FROM schema_migrations', 'CREATE FUNCTION runtime_probe() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$']) {
      await client.query('BEGIN'); await denied(sql); await client.query('ROLLBACK');
    }
    await client.query('RESET ROLE');
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.query('RESET ROLE').catch(() => {});
    await client.query(`DROP OWNED BY ${role}`).catch(() => {});
    await client.query(`DROP ROLE IF EXISTS ${role}`).catch(() => {});
    client.release(); await owner.end(); await f.close();
  }
});
