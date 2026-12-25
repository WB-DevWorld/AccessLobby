import type { Pool } from 'pg';

/** CNS-007, rule 9. The database holds the period (migration 080), so no setting or caller can shorten it. */
export const sharingRecordYears = 3;
const batch = 500, everyMs = 3_600_000;

/** Removes decisions about sharing that ended 3 years ago, with the statements about them. Returns how many decisions went. */
export const removeEndedSharing = async (pool: Pool) =>
  (await pool.query<{ removed: number }>('SELECT remove_ended_sharing_records($1) AS removed', [batch])).rows[0]!.removed;

/** For a worker's loop: does the work at the first pass and then once an hour, or again at once while a full batch was due. */
export function hourlySharingRemoval(now: () => number = Date.now) {
  let next = 0;
  return async (pool: Pool): Promise<number> => {
    if (now() < next) return 0;
    next = now() + everyMs;
    const removed = await removeEndedSharing(pool);
    if (removed >= batch) next = 0;
    return removed;
  };
}
