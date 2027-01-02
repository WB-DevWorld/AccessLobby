import type { Pool } from 'pg';
import { createWorkerPool } from './database.js';
import { databaseUrl } from './database-url.js';

/**
 * RET-001: records that have done their work go by themselves. The database
 * holds the periods (migration 105), so no setting or caller can shorten them.
 *
 * By hand, in the mail worker's container:
 *   node dist/finished-records.js --count   what is due now; changes nothing
 *   node dist/finished-records.js --remove  one run now, with the counts before and after
 */
const batch = 1_000, dayMs = 86_400_000;
/** 04:30 UTC, after the night's backups, and never because a worker started. */
export const removalMinute = 4 * 60 + 30;
export type FinishedRecords = { sessions: number; entryRequests: number; accessRequests: number; notices: number; jobs: number };

export function finishedRecordRemovalEnabled(value = process.env.FINISHED_RECORD_REMOVAL_ENABLED): boolean {
  if (value === undefined || value === '' || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error('FINISHED_RECORD_REMOVAL_ENABLED must be true or false');
}

/** Reads only, and needs nothing from migration 105, so it also runs on a release before it. A copy for psql is in docs/runbooks/finished-records.md. */
export const dueRecordsSql = `SELECT
  (SELECT count(*) FROM account_security_events WHERE occurred_at < now() - interval '30 days')
  + (SELECT count(*) FROM account_session_endings WHERE ended_at < now() - interval '30 days')
  + (SELECT count(*) FROM console_session_endings WHERE ended_at < now() - interval '30 days') AS sessions,
  (SELECT count(*) FROM application_entry_requests r
    WHERE (r.declined_at < now() - interval '30 days' OR (r.declined_at IS NULL AND r.requested_at < now() - interval '60 days'))
      AND NOT EXISTS (SELECT 1 FROM application_grants g WHERE g.application_id = r.application_id
        AND g.person_id = r.person_id AND g.granted_at >= r.requested_at)) AS entry_requests,
  (SELECT count(*) FROM organization_access_requests r LEFT JOIN organization_assignments a ON a.id = r.assignment_id
    WHERE CASE WHEN r.state = 'requested' THEN r.expires_at
      ELSE greatest(r.decided_at, least(a.ended_at, a.expires_at)) END < now() - interval '12 months') AS access_requests,
  (SELECT count(*) FROM authority_events e
    JOIN authority_streams s ON s.scope_kind = e.scope_kind AND s.scope_id = e.scope_id AND s.revision > e.revision
    WHERE e.recorded_at < now() - interval '12 months'
      AND NOT EXISTS (SELECT 1 FROM authority_event_deliveries d WHERE d.event_id = e.id AND d.status <> 'delivered')
      AND NOT EXISTS (SELECT 1 FROM organization_departure_apps x WHERE x.notice_event_id = e.id)) AS notices,
  (SELECT count(*) FROM application_activation_jobs j
    WHERE j.status IN ('succeeded', 'failed') AND j.updated_at < now() - interval '12 months'
      AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.activation_job_id = j.id)
      AND EXISTS (SELECT 1 FROM application_activation_jobs n WHERE n.application_id = j.application_id
        AND (n.created_at, n.id) > (j.created_at, j.id))) AS jobs;`;

export async function countDueRecords(pool: Pool): Promise<FinishedRecords> {
  const row = (await pool.query<Record<string, string>>(dueRecordsSql)).rows[0]!;
  return { sessions: Number(row.sessions), entryRequests: Number(row.entry_requests), accessRequests: Number(row.access_requests),
    notices: Number(row.notices), jobs: Number(row.jobs) };
}

/** One batch of each kind. */
export const removeFinishedRecords = async (pool: Pool, limit = batch) =>
  (await pool.query<{ removed: FinishedRecords }>('SELECT remove_finished_records($1) AS removed', [limit])).rows[0]!.removed;
/** A kind that filled its batch may have more. */
const more = (removed: FinishedRecords, limit: number) => Object.values(removed).some(count => count >= limit);

/** For a worker's loop: once a day at 04:30 UTC, and again at the next pass while a full batch was due. Null when it is not time. */
export function dailyRecordRemoval(enabled: boolean, now: () => number = Date.now, limit = batch) {
  const following = (time: number) => {
    const today = Math.floor(time / dayMs) * dayMs + removalMinute * 60_000;
    return today > time ? today : today + dayMs;
  };
  let next = enabled ? following(now()) : Infinity;
  return async (pool: Pool): Promise<FinishedRecords | null> => {
    if (now() < next) return null;
    next = following(now());
    const removed = await removeFinishedRecords(pool, limit);
    if (more(removed, limit)) next = 0;
    return removed;
  };
}

async function main(action: string | undefined) {
  if (action !== '--count' && action !== '--remove') throw new Error('Use --count or --remove');
  if (action === '--remove' && !finishedRecordRemovalEnabled()) throw new Error('Switched off: FINISHED_RECORD_REMOVAL_ENABLED is not true');
  const connection = databaseUrl();
  if (!connection) throw new Error('DATABASE_URL (or DATABASE_URL_FILE) is required');
  const pool = createWorkerPool(connection, 1);
  try {
    console.info(JSON.stringify({ due: await countDueRecords(pool) }));
    if (action === '--count') return;
    let removed: FinishedRecords;
    do { removed = await removeFinishedRecords(pool); console.info(JSON.stringify({ finishedRecordsRemoved: removed })); } while (more(removed, batch));
    console.info(JSON.stringify({ dueAfter: await countDueRecords(pool) }));
  } finally { await pool.end(); }
}

if (process.argv[1]?.endsWith('/finished-records.js') || process.argv[1]?.endsWith('/finished-records.ts')) {
  // Never the driver's own text: it can hold connection details.
  main(process.argv[2]).catch(error => {
    console.error(error instanceof Error && !('code' in error) ? error.message : 'The database refused the clean-up'); process.exitCode = 1;
  });
}
