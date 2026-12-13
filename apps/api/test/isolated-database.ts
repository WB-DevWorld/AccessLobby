import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { migrationFiles } from '../src/migration-files.js';
import { grantRuntimeAccess } from '../src/runtime-role.js';

/** With TEST_RUNTIME_ROLE=1 the store code runs as the API's least-privilege role (SEC-002). */
export const testRuntimeRole = process.env.TEST_RUNTIME_ROLE === '1' ? 'aliso_runtime' : null;

export async function openIsolatedDatabase() {
  const source = process.env.TEST_DATABASE_URL;
  if (!source) throw new Error('TEST_DATABASE_URL is required');
  const schema = `aliso_${randomBytes(8).toString('hex')}`;
  if (!/^aliso_[0-9a-f]{16}$/.test(schema)) throw new Error('Refusing an unexpected schema name');
  // The owner applies migrations; the returned pool then acts as the runtime role.
  const migrator = new Pool({ connectionString: source, max: 1, options: `-c search_path=${schema}` });
  const pool = new Pool({ connectionString: source, max: 10,
    options: `-c search_path=${schema}` + (testRuntimeRole ? ` -c role=${testRuntimeRole}` : '') });
  if (testRuntimeRole) pool.on('connect', client => ownerForFixtures(client, testRuntimeRole));
  pool.on('error', () => { /* A connection can close while its schema is dropped. */ });
  const admin = new Pool({ connectionString: source, max: 1 });
  const drop = async () => {
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  };
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    const client = await migrator.connect();
    try {
      const current = await client.query<{ schema: string }>('SELECT current_schema() AS schema');
      if (current.rows[0]?.schema !== schema) throw new Error(`Expected schema ${schema}`);
      await client.query('BEGIN');
      try {
        for (const migration of migrationFiles) {
          const sql = readFileSync(fileURLToPath(new URL(`../migrations/${migration}`, import.meta.url)), 'utf8');
          await client.query(sql);
        }
        if (testRuntimeRole) {
          // Roles are cluster-wide and test files run in parallel.
          await client.query(`DO $$ BEGIN CREATE ROLE ${testRuntimeRole} NOLOGIN NOINHERIT;
            EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`);
          await grantRuntimeAccess(client, testRuntimeRole, schema, { connect: false });
          // Tables a fixture creates later stay usable by the role under test.
          await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA ${schema}
            GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${testRuntimeRole}`);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    } finally { client.release(); await migrator.end(); }
  } catch (error) {
    await pool.end();
    await drop();
    throw error;
  }
  return {
    pool,
    close: async () => {
      await pool.end();
      await drop();
    },
  };
}

/**
 * Test fixtures inject faults and observe lock waits with statements no store
 * ever sends (DDL, DO blocks, TRUNCATE, the migration ledger and the server
 * activity views). In
 * runtime-role mode only those run as the owner; every store query keeps the
 * runtime role, so a missing grant still fails its test.
 */
const fixtureStatement = /^(\s*--[^\n]*\n|\s*\/\*[\s\S]*?\*\/)*\s*(CREATE|ALTER|DROP|DO\b|TRUNCATE|COMMENT|GRANT|REVOKE)\b|pg_stat_activity|pg_locks|pg_terminate_backend|pg_cancel_backend|pg_blocking_pids|schema_migrations/i;
function ownerForFixtures(client: any, role: string) {
  const original = client.query.bind(client);
  client.query = (config: any, values?: any, callback?: any) => {
    const text = typeof config === 'string' ? config : config?.text;
    if (typeof values === 'function') { callback = values; values = undefined; }
    if (typeof text !== 'string' || !fixtureStatement.test(text)) return original(config, values, callback);
    const run = (async () => {
      await original('SET ROLE NONE');
      try { return await original(config, values); }
      finally { await original(`SET ROLE ${role}`).catch(() => {}); }
    })();
    if (!callback) return run;
    run.then(result => callback(null, result), error => callback(error));
    return undefined;
  };
}
