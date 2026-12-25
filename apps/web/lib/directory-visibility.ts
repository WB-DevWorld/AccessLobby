/** INS-003: how often a listing was shown and opened in the directory. The API counts; this file checks and words it. */
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const day = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));

export const visibilityMeasures = [
  { key: 'browsed', label: 'Shown while people browsed' },
  { key: 'found', label: 'Shown in search results' },
  { key: 'opened', label: 'Page opened' },
] as const;
/** null: above zero, but too small to show. */
export type VisibilityTotals = Record<typeof visibilityMeasures[number]['key'], number | null>;
export type DirectoryVisibility = { periodDays: number; minimum: number; since: string | null; current: VisibilityTotals; previous: VisibilityTotals | null };

/** One total, or undefined when it cannot be right. A small number must arrive hidden; showing one would break the promise on the page. */
export function hiddenTotal(value: unknown, minimum: number): number | null | undefined {
  return record(value) && (value.value === null || (whole(value.value) && (value.value === 0 || value.value >= minimum))) ? value.value : undefined;
}
function totals(value: unknown, minimum: number): VisibilityTotals | null {
  if (!record(value)) return null;
  const result = {} as VisibilityTotals;
  for (const { key } of visibilityMeasures) {
    const total = hiddenTotal(value[key], minimum);
    if (total === undefined) return null;
    result[key] = total;
  }
  return result;
}
export function parseDirectoryVisibility(value: unknown): DirectoryVisibility | null {
  if (!record(value) || !whole(value.periodDays) || value.periodDays < 1 || !whole(value.minimum) || value.minimum < 2 ||
      !(value.since === null || day(value.since))) return null;
  const current = totals(value.current, value.minimum), previous = value.previous === null ? null : totals(value.previous, value.minimum);
  return !current || (value.previous !== null && !previous) ? null
    : { periodDays: value.periodDays, minimum: value.minimum, since: value.since, current, previous };
}
