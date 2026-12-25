/**
 * RST-002, for the restore in docs/runbooks/recovery.md:
 *   node dist/restore-record-cli.js take > record.json
 *   node dist/restore-record-cli.js check --operator <AccessLobby ID> --reference <ticket> < record.json
 *   node dist/restore-record-cli.js apply --operator <AccessLobby ID> --reference <ticket> < record.json
 * `check` changes nothing and shows what `apply` would do.
 */
import { text } from 'node:stream/consumers';
import { Pool } from 'pg';
import { databaseUrl } from './database-url.js';
import { applyRestoreRecord, parseRestoreRecord, RestoreRecordError, takeRestoreRecord } from './restore-record.js';

async function main() {
  const [command, ...rest] = process.argv.slice(2), database = databaseUrl();
  const options = rest.length === 4 && rest[0] === '--operator' && rest[2] === '--reference' ? { operator: rest[1]!, reference: rest[3]! } : null;
  if (!database || !(command === 'take' ? !rest.length : (command === 'check' || command === 'apply') && options)) throw new RestoreRecordError('invalid_restore_options');
  // One connection, and more time than the API's five seconds: this may read every decision there is.
  const pool = new Pool({ connectionString: database, max: 1, connectionTimeoutMillis: 10_000, statement_timeout: 300_000, lock_timeout: 30_000 });
  try {
    const answer = command === 'take' ? await takeRestoreRecord(pool)
      : await applyRestoreRecord(pool, parseRestoreRecord(await text(process.stdin)), { ...options!, apply: command === 'apply' });
    process.stdout.write(`${JSON.stringify(answer, null, command === 'take' ? 0 : 2)}\n`);
  } finally { await pool.end(); }
}

main().catch(error => {
  // Database messages can hold row values, so only their code is shown.
  console.error(`restore_record_failed: ${error instanceof RestoreRecordError ? error.code : (error as { code?: string })?.code ?? 'unexpected'}`);
  process.exitCode = 1;
});
