import { Pool } from 'pg';
import { applyMigrations, loadMigrationManifest } from './migration-runner.js';
import { newRuntimePassword, storedRuntimePassword, storeRuntimeUrl } from './database-url.js';
import { historyYears, setHistoryPeriod } from './history-retention.js';
import { ensureWorkerSecret } from './worker-secret.js';
import { ensureRuntimeLogin, grantRuntimeAccess, runtimeRoleName } from './runtime-role.js';

let pool: Pool | undefined;
try {
  if (!process.env.DATABASE_URL) throw new Error('missing_database_url');
  const milliseconds = (value: string | undefined): number | undefined => {
    if (value === undefined) return undefined;
    if (!/^[1-9][0-9]{0,6}$/.test(value)) throw new Error('invalid_migration_timeout');
    return Number(value);
  };
  // Refuse a bad role setting before any migration runs.
  const runtimeRole = process.env.RUNTIME_DATABASE_USER ? runtimeRoleName(process.env.RUNTIME_DATABASE_USER) : null;
  // With a URL file, the job makes the password itself and keeps it across deploys (SEC-004).
  const urlFile = process.env.RUNTIME_DATABASE_URL_FILE || null;
  const runtimePassword = process.env.RUNTIME_DATABASE_PASSWORD
    || (runtimeRole && urlFile ? storedRuntimePassword(urlFile, runtimeRole) ?? newRuntimePassword() : '');
  if (runtimeRole && runtimePassword.length < 24) throw new Error('invalid_runtime_password');
  const years = historyYears();
  const migrations = loadMigrationManifest();
  const options = { lockTimeoutMs: milliseconds(process.env.MIGRATION_LOCK_TIMEOUT_MS),
    statementTimeoutMs: milliseconds(process.env.MIGRATION_STATEMENT_TIMEOUT_MS) };
  pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const result: Record<string, unknown> = { ...await applyMigrations(pool, migrations, options) };
  await setHistoryPeriod(pool, years);
  // Optional least-privilege role for the API (SEC-002). Unset keeps the
  // single owner role; once set, the API's DATABASE_URL should use this role.
  if (runtimeRole) {
    const role = runtimeRole;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await ensureRuntimeLogin(client, role, runtimePassword);
      const schema = (await client.query<{ schema: string }>('SELECT current_schema() AS schema')).rows[0]!.schema;
      const granted = await grantRuntimeAccess(client, role, schema);
      await client.query('COMMIT');
      if (urlFile) storeRuntimeUrl(urlFile, process.env.DATABASE_URL, role, runtimePassword);
      result.runtimeRole = { role, tables: granted.tables };
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }
  // iam-config and the worker start after this job and read the same file (ACT-002).
  if (process.env.ACTIVATION_WORKER_SECRET_FILE) {
    result.activationWorkerCredential = ensureWorkerSecret(process.env.ACTIVATION_WORKER_SECRET_FILE, process.env.ACTIVATION_WORKER_ENABLED,
      process.env.ACTIVATION_WORKER_SECRET);
  }
  console.info(JSON.stringify(result));
} catch (error) {
  // Driver errors may include connection details or actual failing-row data.
  // Retain only a fixed event and SQLSTATE, never raw error/SQL/URL values.
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : null;
  const reason = error instanceof Error && /^(invalid_runtime_role|invalid_runtime_password|runtime_role_is_owner|invalid_worker_switch|invalid_worker_secret|invalid_history_period)$/.test(error.message) ? error.message : undefined;
  console.error(JSON.stringify({ event: 'migration.failed', sqlState: code, ...(reason ? { reason } : {}) }));
  process.exitCode = 1;
} finally { await pool?.end(); }
