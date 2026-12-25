import type { Pool, PoolClient } from 'pg';
import { insightTotal, insightsMinimum, insightsPeriodDays, type InsightTotal } from './insight-totals.js';

/** INS-003. How often a listing was shown and opened, counted without knowing who looked. */
export type DirectorySubject = 'app' | 'organization';
/** Shown while browsing the directory, shown among the results of a search, or its own page opened. */
export type DirectoryMeasure = 'browsed' | 'found' | 'opened';
const measures: DirectoryMeasure[] = ['browsed', 'found', 'opened'];
/** Two periods are reported. The rest is a margin, then the day is removed. */
export const countedDaysKept = 3 * insightsPeriodDays;
const flushEvery = 60_000;

interface DayCount { kind: DirectorySubject; subjectId: string; day: string; browsed: number; found: number; opened: number }

/**
 * Adds up views in memory and writes the day's totals about once a minute, so
 * that reading the directory never waits for a write. A crash loses at most
 * the last minute; the reports call the totals approximate.
 */
export class DirectoryVisibility {
  private waiting = new Map<string, DayCount>();
  private writing: Promise<void> | null = null;
  constructor(private readonly pool: Pool, private readonly now: () => Date = () => new Date()) {}

  count(kind: DirectorySubject, measure: DirectoryMeasure, subjectIds: string[]): void {
    const day = this.now().toISOString().slice(0, 10);
    for (const subjectId of subjectIds) this.add({ kind, subjectId, day, browsed: 0, found: 0, opened: 0, [measure]: 1 });
  }

  private add(more: DayCount): void {
    const key = `${more.kind} ${more.subjectId} ${more.day}`, row = this.waiting.get(key);
    if (!row) this.waiting.set(key, { ...more });
    else for (const measure of measures) row[measure] += more[measure];
  }

  /** Safe to call at any time: a second call waits for the first, then writes what arrived since. */
  async flush(): Promise<void> {
    while (this.writing) await this.writing;
    if (!this.waiting.size) return;
    this.writing = this.write().finally(() => { this.writing = null; });
    return this.writing;
  }

  private async write(): Promise<void> {
    // One order for every process, so that two writers cannot block each other.
    const rows = [...this.waiting.entries()].sort(([a], [b]) => a < b ? -1 : 1).map(([, row]) => row);
    this.waiting = new Map();
    const column = (name: keyof DayCount) => rows.map(row => row[name]);
    try {
      await this.pool.query(`WITH old AS (DELETE FROM directory_daily_counts WHERE day < $7::date - $8::int)
        INSERT INTO directory_daily_counts AS c (kind,subject_id,day,browsed,found,opened)
        SELECT * FROM unnest($1::text[],$2::uuid[],$3::date[],$4::bigint[],$5::bigint[],$6::bigint[])
        ON CONFLICT (kind,subject_id,day) DO UPDATE SET browsed=c.browsed+EXCLUDED.browsed,found=c.found+EXCLUDED.found,opened=c.opened+EXCLUDED.opened`,
      [column('kind'), column('subjectId'), column('day'), column('browsed'), column('found'), column('opened'),
        this.now().toISOString().slice(0, 10), countedDaysKept]);
    } catch {
      // Kept for the next attempt. Only listed subjects are counted, so this stays small.
      for (const row of rows) this.add(row);
      console.warn(JSON.stringify({ event: 'directory.counts_not_saved' }));
    }
  }

  start(): void { setInterval(() => void this.flush(), flushEvery).unref(); }
}

type VisibilityTotals = Record<DirectoryMeasure, InsightTotal>;
export interface DirectoryVisibilityReport {
  periodDays: number; minimum: number;
  /** The first day that was counted for anyone, or null when nothing has been counted yet. */
  since: string | null;
  current: VisibilityTotals;
  /** Null until the whole earlier period was counted, so that a missing count is never read as "none". */
  previous: VisibilityTotals | null;
}

/** One listing's totals for the last 28 days, today included, and the 28 days before. The caller has checked who may read them. */
export async function readDirectoryVisibility(db: PoolClient, kind: DirectorySubject, subjectId: string): Promise<DirectoryVisibilityReport> {
  const sums = measures.flatMap(measure => [
    `coalesce(sum(c.${measure}) FILTER (WHERE c.day > t.today-$3::int),0)::float8 AS ${measure}`,
    `coalesce(sum(c.${measure}) FILTER (WHERE c.day <= t.today-$3::int),0)::float8 AS ${measure}_before`]);
  const row = (await db.query<Record<string, number> & { since: string | null; complete: boolean | null }>(`
    WITH t AS (SELECT (now() AT TIME ZONE 'UTC')::date AS today), s AS (SELECT min(day) AS since FROM directory_daily_counts)
    SELECT ${sums.join(',')},(SELECT to_char(since,'YYYY-MM-DD') FROM s) AS since,
      (SELECT s.since <= t.today-2*$3::int+1 FROM s,t) AS complete
    FROM t LEFT JOIN directory_daily_counts c ON c.kind=$1 AND c.subject_id=$2 AND c.day > t.today-2*$3::int AND c.day <= t.today`,
  [kind, subjectId, insightsPeriodDays])).rows[0]!;
  const totals = (suffix: string) => Object.fromEntries(measures.map(measure => [measure, insightTotal(row[measure + suffix]!)])) as VisibilityTotals;
  return { periodDays: insightsPeriodDays, minimum: insightsMinimum, since: row.since, current: totals(''), previous: row.complete ? totals('_before') : null };
}
