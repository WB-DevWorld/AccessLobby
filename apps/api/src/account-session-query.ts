import { OperatorError } from './operators.js';
import { validId } from './organizations.js';

export type AccountSessionFilters = { q: string; browser: 'all' | 'current' };
const invalid = (): never => { throw new OperatorError(400, 'invalid_account_session_query'); };
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' &&
  !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));

export function accountSessionFilters(value: unknown = {}): AccountSessionFilters {
  if (!record(value) || Object.keys(value).some(key => key !== 'q' && key !== 'browser')) return invalid();
  const q = value.q === undefined ? '' : value.q;
  const browser = value.browser === undefined ? 'all' : value.browser;
  if (typeof q !== 'string' || q.length > 80 || /[\x00-\x1f\x7f]/.test(q) ||
      (browser !== 'all' && browser !== 'current')) return invalid();
  return { q: q.trim(), browser };
}

export function accountSessionQuery(value: unknown) {
  if (!record(value) || Object.keys(value).some(key => !['after', 'q', 'browser'].includes(key))) return invalid();
  const after = value.after;
  if (after !== undefined && (typeof after !== 'string' || after.length !== 36 || !validId(after))) {
    throw new OperatorError(400, 'invalid_account_session_cursor');
  }
  return { after: typeof after === 'string' ? after.toLowerCase() : undefined,
    filters: accountSessionFilters({ q: value.q, browser: value.browser }) };
}

/** Search text is literal, including SQL LIKE metacharacters. */
export function accountSessionSearch(q: string): string | null {
  return q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : null;
}
