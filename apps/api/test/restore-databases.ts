import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { migrationFiles } from '../src/migration-files.js';
import { grantRuntimeAccess } from '../src/runtime-role.js';
import { testRuntimeRole } from './isolated-database.js';

/**
 * Two real databases: one that goes on after the backup, and the backup put
 * back. PostgreSQL copies the whole database as the backup. With
 * RESTORE_REHEARSAL_TOOLS=pg_dump, pg_dump and pg_restore make and restore it.
 */
export async function restoreDatabases() {
  const source = process.env.TEST_DATABASE_URL;
  if (!source) throw new Error('TEST_DATABASE_URL is required');
  const name = `alrestore_${randomBytes(6).toString('hex')}`, copy = `${name}_backup`, admin = new Pool({ connectionString: source, max: 1 });
  const url = (database: string) => { const value = new URL(source); value.pathname = `/${database}`; if (testRuntimeRole) value.searchParams.set('options', `-c role=${testRuntimeRole}`); return value.href; };
  const pools: Pool[] = [], open = (database: string) => { const pool = new Pool({ connectionString: url(database), max: 5 }); pool.on('error', () => {}); pools.push(pool); return pool; };
  await admin.query(`CREATE DATABASE ${name}`);
  const owner = new URL(source); owner.pathname = `/${name}`;
  const migrator = new Pool({ connectionString: owner.href, max: 1 }), client = await migrator.connect();
  try {
    for (const file of migrationFiles) await client.query(readFileSync(fileURLToPath(new URL(`../migrations/${file}`, import.meta.url)), 'utf8'));
    if (testRuntimeRole) {
      await client.query(`DO $$ BEGIN CREATE ROLE ${testRuntimeRole} NOLOGIN NOINHERIT; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`);
      await grantRuntimeAccess(client, testRuntimeRole, 'public', { connect: false });
    }
  } finally { client.release(); await migrator.end(); }
  return { live: open(name),
    /** The copy needs a database without connections, as a quiet moment. */
    backup: async (live: Pool) => { await live.end(); pools.splice(pools.indexOf(live), 1);
      if (process.env.RESTORE_REHEARSAL_TOOLS === 'pg_dump') {
        // The tools of a real backup, where they match the server's version.
        await admin.query(`CREATE DATABASE ${copy}`);
        const plain = (database: string) => { const value = new URL(source); value.pathname = `/${database}`; return value.href; };
        const dump = spawnSync('pg_dump', ['-Fc', '--no-owner', '--no-acl', plain(name)], { maxBuffer: 1 << 28 });
        const restore = spawnSync('pg_restore', ['--no-owner', '--exit-on-error', '-d', plain(copy)], { input: dump.stdout });
        if (dump.status || restore.status) throw new Error(`pg_dump or pg_restore failed: ${dump.stderr}${restore.stderr}`);
      } else await admin.query(`CREATE DATABASE ${copy} TEMPLATE ${name}`);
      return { live: open(name), restored: open(copy) };
    },
    cli: (which: 'live' | 'restored', args: string[], input = '') => spawnSync(process.execPath, ['--import', 'tsx', 'src/restore-record-cli.ts', ...args], { cwd: fileURLToPath(new URL('..', import.meta.url)),
      encoding: 'utf8', input, env: { ...process.env, DATABASE_URL: url(which === 'live' ? name : copy) } }),
    close: async () => { await Promise.all(pools.map(pool => pool.end())); for (const database of [name, copy]) await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`); await admin.end(); } };
}
