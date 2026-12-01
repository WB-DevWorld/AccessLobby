export type AccountSessionFilters = { q: string; browser: 'all' | 'current' };
const uuid = (value: unknown): value is string => typeof value === 'string' && value.length === 36 &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);

export function accountSessionFilters(q: unknown = '', browser: unknown = 'all'): AccountSessionFilters | null {
  if (typeof q !== 'string' || q.length > 80 || /[\x00-\x1f\x7f]/.test(q) ||
      (browser !== 'all' && browser !== 'current')) return null;
  return { q: q.trim(), browser };
}

export function accountSessionQuery(filters: AccountSessionFilters, after?: unknown): string | null {
  const normalized = accountSessionFilters(filters.q, filters.browser);
  if (!normalized || (after !== undefined && !uuid(after))) return null;
  const query = new URLSearchParams();
  if (after !== undefined) query.set('after', (after as string).toLowerCase());
  if (normalized.q) query.set('q', normalized.q);
  if (normalized.browser === 'current') query.set('browser', normalized.browser);
  return query.toString();
}

/** Fixed local GET path; filter data can never choose an action or redirect URL. */
export function accountSessionViewPath(filters: AccountSessionFilters, after?: unknown, notice?: string): string | null {
  const raw = accountSessionQuery(filters, after);
  if (raw === null) return null;
  const query = new URLSearchParams(raw);
  if (notice) query.set('notice', notice);
  return `/security${query.size ? '?' + query : ''}`;
}
