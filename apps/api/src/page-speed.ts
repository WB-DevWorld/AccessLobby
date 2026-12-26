import type { Pool } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { insightsPeriodDays } from './insight-totals.js';
import type { OperatorStore } from './operators.js';

/** SPD-001. How fast pages were for real visitors, added up without knowing who they were. */
export const pageSpeedContract = 'accesslobby.page-speed.v0.1' as const;
/** Pages worth telling apart. Every other address counts as "other", so no ID or name is ever stored. */
export const speedPages = ['/', '/business', '/products', '/directory', '/help', '/account', '/apps', '/organizations', '/organizations/:id', '/identity', '/security', '/developers', 'other'] as const;
/** The upper edge of each step; a slower visit falls in one more, open step. Milliseconds, and thousandths for the layout shift. */
export const speedSteps = {
  load: [500, 1000, 1500, 2000, 2500, 3000, 4000, 6000, 10_000],
  reply: [50, 100, 200, 300, 500, 1000, 2000],
  shift: [10, 50, 100, 150, 250, 500]
} as const;
export type SpeedMetric = keyof typeof speedSteps;
const metrics = Object.keys(speedSteps) as SpeedMetric[];
/** Below this many visits one slow phone would decide the figure. */
export const speedMinimum = 50;
const daysKept = 2 * insightsPeriodDays, flushEvery = 60_000;

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
type Count = { page: string; device: string; metric: SpeedMetric; step: number };

/** One visit: page, device and one to three numbers. Null for anything else. */
export function parseVisit(input: unknown): Count[] | null {
  if (!record(input) || Object.keys(input).some(key => !['page', 'device', ...metrics].includes(key)) ||
      !(speedPages as readonly unknown[]).includes(input.page) || (input.device !== 'phone' && input.device !== 'computer')) return null;
  const counts: Count[] = [];
  for (const metric of metrics) {
    const value = input[metric];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 600_000) return null;
    const step = speedSteps[metric].findIndex(edge => value <= edge);
    counts.push({ page: input.page as string, device: input.device, metric, step: step < 0 ? speedSteps[metric].length : step });
  }
  return counts.length ? counts : null;
}

export class PageSpeed {
  private waiting = new Map<string, Count & { day: string; visits: number }>();
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore, private readonly now: () => Date = () => new Date()) {}

  /** The fixed lists keep this map small, whatever is sent. */
  add(counts: Count[]): void {
    const day = this.now().toISOString().slice(0, 10);
    for (const count of counts) {
      const key = [day, count.page, count.device, count.metric, count.step].join(' '), row = this.waiting.get(key);
      if (row) row.visits++; else this.waiting.set(key, { ...count, day, visits: 1 });
    }
  }

  async flush(): Promise<void> {
    // One order for every process, so that two writers cannot block each other.
    const rows = [...this.waiting.entries()].sort(([a], [b]) => a < b ? -1 : 1).map(([, row]) => row);
    if (!rows.length) return;
    this.waiting = new Map();
    const column = (name: keyof typeof rows[number]) => rows.map(row => row[name]);
    try {
      await this.pool.query(`WITH old AS (DELETE FROM page_speed_days WHERE day < $7::date - $8::int)
        INSERT INTO page_speed_days AS p (day,page,device,metric,step,visits)
        SELECT * FROM unnest($1::date[],$2::text[],$3::text[],$4::text[],$5::smallint[],$6::bigint[])
        ON CONFLICT (day,page,device,metric,step) DO UPDATE SET visits=p.visits+EXCLUDED.visits`,
      [column('day'), column('page'), column('device'), column('metric'), column('step'), column('visits'), this.now().toISOString().slice(0, 10), daysKept]);
    } catch { console.warn(JSON.stringify({ event: 'page_speed.counts_not_saved' })); }
  }

  start(): void { setInterval(() => void this.flush(), flushEvery).unref(); }

  /** For each page and device: the time that three in four visits stayed within. Null `within` means slower than the last step. */
  async overview(actor: string, auth: AuthenticatedSubject) {
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      const rows = (await db.query<{ page: string; device: string; metric: SpeedMetric; step: number; visits: number }>(`SELECT page,device,metric,step,sum(visits)::float8 AS visits
        FROM page_speed_days WHERE day > (now() AT TIME ZONE 'UTC')::date-$1::int GROUP BY page,device,metric,step ORDER BY step`, [insightsPeriodDays])).rows;
      const pages = speedPages.flatMap(page => ['phone', 'computer'].flatMap(device => {
        const mine = rows.filter(row => row.page === page && row.device === device);
        if (!mine.length) return [];
        const figures = metrics.map(metric => {
          const steps = mine.filter(row => row.metric === metric), visits = steps.reduce((sum, row) => sum + row.visits, 0);
          if (visits < speedMinimum) return [metric, null] as const;
          let seen = 0;
          const step = steps.find(row => (seen += row.visits) >= visits * .75)!.step;
          return [metric, { visits, within: speedSteps[metric][step] ?? null }] as const;
        });
        return [{ page, device, ...Object.fromEntries(figures) }];
      }));
      return { contract: pageSpeedContract, periodDays: insightsPeriodDays, minimum: speedMinimum, pages };
    }, auth);
  }
}
