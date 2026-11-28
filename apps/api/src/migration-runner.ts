import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { migrationFiles } from './migration-files.js';

export interface MigrationSource { readonly name: string; readonly version: string; readonly sha256: string; readonly sql: string }
export interface MigrationOptions { lockTimeoutMs?: number; statementTimeoutMs?: number }
export const migrationLockNamespace = 'accesslobby.first-party.migrations.v1';
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const allowedNames = new Set<string>(migrationFiles);

export function migrationSource(name: string, sql: string): MigrationSource {
  if (!allowedNames.has(name) || typeof sql !== 'string' || !sql.trim()) throw new Error('invalid_migration_source');
  return Object.freeze({ name, version: name.slice(0, -4), sha256: sha256(sql), sql });
}

/** Read the complete reviewed source before opening a database transaction. */
export function loadMigrationManifest(directory = fileURLToPath(new URL('../migrations/', import.meta.url))): readonly MigrationSource[] {
  return migrationFiles.map(name => {
    const bytes = readFileSync(resolve(directory, name));
    return migrationSource(name, new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  });
}

export function migrationManifestDigest(migrations: readonly MigrationSource[]): string {
  return sha256(JSON.stringify(migrations.map(({ name, version, sha256 }) => ({ name, version, sha256 }))));
}

function timeout(value: number | undefined, fallback: number): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1 || result > 3_600_000) throw new Error('invalid_migration_timeout');
  return result;
}

/** Full-batch atomicity is retained. A transaction-scoped lock serializes all
 * first-party runners in the same database, including first table creation.
 * It cannot survive COMMIT, rollback, connection loss or a killed migrator.
 * SQL files intentionally rerun: their existing guarded repair semantics and
 * original ledger timestamps are preserved rather than silently skipped. */
export async function applyMigrations(pool: Pool, migrations: readonly MigrationSource[], options: MigrationOptions = {}) {
  const names = migrations.map(row => row.name);
  if (!names.length || new Set(names).size !== names.length || migrations.some(row => {
    const checked = migrationSource(row.name, row.sql);
    return row.version !== checked.version || row.sha256 !== checked.sha256;
  })) throw new Error('invalid_migration_manifest');
  const lockMs = timeout(options.lockTimeoutMs, 30_000), statementMs = timeout(options.statementTimeoutMs, 120_000);
  const client = await pool.connect();
  let destroy = false;
  const connectionFailed = () => { destroy = true; };
  client.on('error', connectionFailed);
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('lock_timeout',$1,true),set_config('statement_timeout',$2,true)", [lockMs + 'ms', statementMs + 'ms']);
    const scope = await client.query<{ schema: string | null }>('SELECT current_schema() AS schema');
    if (!scope.rows[0]?.schema) throw new Error('migration_schema_unavailable');
    // PostgreSQL advisory locks are database-local. Do not key by search_path
    // or current_schema: different paths can resolve the same unqualified
    // existing tables, and must not bypass first-party serialization.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [migrationLockNamespace]);
    for (const migration of migrations) await client.query(migration.sql);
    await client.query('COMMIT');
    return { contract: 'accesslobby.migration-run.v0.1' as const, applied: migrations.length,
      manifestSha256: migrationManifestDigest(migrations), files: names };
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { destroy = true; }
    throw error;
  } finally { client.release(destroy); client.off('error', connectionFailed); }
}
