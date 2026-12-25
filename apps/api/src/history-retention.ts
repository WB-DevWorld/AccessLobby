import type { Pool } from 'pg';

const batch = 5_000, everyMs = 3_600_000;

/** HIS-001. HISTORY_KEEP_YEARS: empty keeps the history for ever, as before. A wrong value stops the install, so it is never guessed. */
export function historyYears(value = process.env.HISTORY_KEEP_YEARS): number | null {
  if (value === undefined || value === '') return null;
  if (!/^[1-9]\d?$/.test(value) || Number(value) > 20) throw new Error('invalid_history_period');
  return Number(value);
}

/** The migration job writes the period. The API's own database role may only read it. */
export async function setHistoryPeriod(pool: Pool, years: number | null): Promise<void> {
  if (years === null) await pool.query('DELETE FROM history_period');
  else await pool.query('INSERT INTO history_period(years) VALUES($1) ON CONFLICT(only_one) DO UPDATE SET years=EXCLUDED.years', [years]);
}

/** For a worker's loop: once an hour, or again at once while many rows were due. */
export function hourlyHistoryRemoval(now: () => number = Date.now) {
  let next = 0;
  return async (pool: Pool): Promise<number> => {
    if (now() < next) return 0;
    next = now() + everyMs;
    const removed = (await pool.query<{ removed: number }>('SELECT remove_old_history($1) AS removed', [batch])).rows[0]!.removed;
    if (removed >= batch) next = 0;
    return removed;
  };
}
