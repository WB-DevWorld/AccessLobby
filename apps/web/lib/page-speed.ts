/** SPD-001: how fast pages were for visitors, without anything about who they were. Same lists as apps/api/src/page-speed.ts. */
export const pageSpeedContract = 'accesslobby.page-speed.v0.1';
export const speedPages = ['/', '/business', '/products', '/directory', '/help', '/account', '/apps', '/organizations', '/organizations/:id', '/identity', '/security', '/developers', 'other'] as const;
export type SpeedPage = typeof speedPages[number];
export const speedPageNames: Record<SpeedPage, string> = { '/': 'Home', '/business': 'For businesses', '/products': 'Products', '/directory': 'App directory', '/help': 'Help', '/account': 'Your account',
  '/apps': 'Your apps', '/organizations': 'Your organizations', '/organizations/:id': 'One organization', '/identity': 'Your identity', '/security': 'Security', '/developers': 'Developers', other: 'All other pages' };

/** The name a visit is counted under. An address with an ID or a name never leaves the browser. */
export function speedPage(pathname: string): SpeedPage {
  if (/^\/organizations\/[0-9a-f-]{36}$/i.test(pathname)) return '/organizations/:id';
  return pathname !== '/organizations/:id' && (speedPages as readonly string[]).includes(pathname) ? pathname as SpeedPage : 'other';
}

const metrics = ['load', 'reply', 'shift'] as const;
export type SpeedMetric = typeof metrics[number];
export type Visit = { page: SpeedPage; device: 'phone' | 'computer' } & Partial<Record<SpeedMetric, number>>;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const amount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 600_000;
const page = (value: unknown): value is SpeedPage => (speedPages as readonly unknown[]).includes(value);

export function parseVisit(value: unknown): Visit | null {
  if (!record(value) || !page(value.page) || (value.device !== 'phone' && value.device !== 'computer')) return null;
  const visit: Visit = { page: value.page, device: value.device };
  for (const metric of metrics) if (value[metric] !== undefined) { if (!amount(value[metric])) return null; visit[metric] = value[metric]; }
  return metrics.some(metric => visit[metric] !== undefined) ? visit : null;
}

/** `within` is null when even the slowest step was passed. A figure is null when too few visits were counted. */
export type SpeedFigure = { visits: number; within: number | null } | null;
export type SpeedRow = { page: SpeedPage; device: 'phone' | 'computer' } & Record<SpeedMetric, SpeedFigure>;
export type SpeedReport = { periodDays: number; minimum: number; pages: SpeedRow[] };

export function parseSpeedReport(value: unknown): SpeedReport | null {
  if (!record(value) || value.contract !== pageSpeedContract || !amount(value.periodDays) || !amount(value.minimum) || !Array.isArray(value.pages)) return null;
  const pages: SpeedRow[] = [];
  for (const item of value.pages) {
    if (!record(item) || !page(item.page) || (item.device !== 'phone' && item.device !== 'computer')) return null;
    const row = { page: item.page, device: item.device } as SpeedRow;
    for (const metric of metrics) {
      const figure = item[metric];
      if (figure === null) row[metric] = null;
      else if (record(figure) && Number.isSafeInteger(figure.visits) && (figure.within === null || amount(figure.within))) row[metric] = { visits: figure.visits as number, within: figure.within };
      else return null;
    }
    pages.push(row);
  }
  return { periodDays: value.periodDays, minimum: value.minimum, pages };
}

/** Google's published limits for "good" and "poor": web.dev/articles/vitals. */
const limits: Record<SpeedMetric, [good: number, poor: number]> = { load: [2500, 4000], reply: [200, 500], shift: [100, 250] };
export function speedVerdict(metric: SpeedMetric, figure: SpeedFigure): 'Good' | 'Could be better' | 'Poor' | 'Too few visits' {
  if (!figure) return 'Too few visits';
  if (figure.within !== null && figure.within <= limits[metric][0]) return 'Good';
  return figure.within !== null && figure.within <= limits[metric][1] ? 'Could be better' : 'Poor';
}
export function speedText(metric: SpeedMetric, figure: SpeedFigure): string | null {
  if (!figure) return null;
  if (figure.within === null) return { load: 'over 10 seconds', reply: 'over 2 seconds', shift: 'over 0.5' }[metric];
  return metric === 'shift' ? `up to ${(figure.within / 1000).toString()}` : figure.within >= 1000 ? `within ${figure.within / 1000} seconds` : `within ${figure.within} milliseconds`;
}
