import { Pool } from 'pg';
import { applyMigrations, loadMigrationManifest } from './migration-runner.js';

let pool: Pool | undefined;
try {
  if (!process.env.DATABASE_URL) throw new Error('missing_database_url');
  const milliseconds = (value: string | undefined): number | undefined => {
    if (value === undefined) return undefined;
    if (!/^[1-9][0-9]{0,6}$/.test(value)) throw new Error('invalid_migration_timeout');
    return Number(value);
  };
  const migrations = loadMigrationManifest();
  const options = { lockTimeoutMs: milliseconds(process.env.MIGRATION_LOCK_TIMEOUT_MS),
    statementTimeoutMs: milliseconds(process.env.MIGRATION_STATEMENT_TIMEOUT_MS) };
  pool = new Pool({ connectionString: process.env.DATABASE_URL });
  console.info(JSON.stringify(await applyMigrations(pool, migrations, options)));
} catch (error) {
  // Driver errors may include connection details or actual failing-row data.
  // Retain only a fixed event and SQLSTATE, never raw error/SQL/URL values.
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : null;
  console.error(JSON.stringify({ event: 'migration.failed', sqlState: code }));
  process.exitCode = 1;
} finally { await pool?.end(); }
