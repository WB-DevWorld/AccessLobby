import { lifecycleUuid } from './application-lifecycle';
import { hiddenTotal, parseDirectoryVisibility, type DirectoryVisibility } from './directory-visibility';

/** INS-001: private totals for the people who manage an app. */
export const applicationInsightsContract = 'accesslobby.application-insights.v0.1';
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const keys = ['connected', 'joined', 'joinedBefore', 'seen', 'returned'] as const;
export type InsightKey = typeof keys[number];
export type ApplicationInsights = { application: { id: string; name: string }; countedAt: string; periodDays: number; minimum: number;
  /** null: above zero, but too few people to show. */
  totals: Record<InsightKey, number | null>;
  /** INS-003. `listed` is the owner's choice now; an app that was listed earlier keeps its totals. */
  directory: DirectoryVisibility & { listed: boolean } };

export function parseApplicationInsights(value: unknown, applicationId: string): ApplicationInsights | null {
  if (!record(value) || value.contract !== applicationInsightsContract || !record(value.application) || !record(value.totals) ||
      !lifecycleUuid(value.application.id) || value.application.id.toLowerCase() !== applicationId.toLowerCase() ||
      typeof value.application.name !== 'string' || value.application.name.length < 2 || value.application.name.length > 120 ||
      typeof value.countedAt !== 'string' || value.countedAt.length > 40 || !Number.isFinite(Date.parse(value.countedAt)) ||
      !whole(value.periodDays) || value.periodDays < 1 || !whole(value.minimum) || value.minimum < 2) return null;
  const directory = parseDirectoryVisibility(value.directory), listed = record(value.directory) ? value.directory.listed : undefined;
  if (!directory || typeof listed !== 'boolean') return null;
  const totals = {} as ApplicationInsights['totals'];
  for (const key of keys) {
    const total = hiddenTotal(value.totals[key], value.minimum);
    if (total === undefined) return null;
    totals[key] = total;
  }
  return { application: { id: value.application.id, name: value.application.name }, countedAt: value.countedAt,
    periodDays: value.periodDays, minimum: value.minimum, totals, directory: { ...directory, listed } };
}

export function insightText(value: number | null, minimum: number): string {
  return value === null ? `Fewer than ${minimum}` : value === 0 ? 'None' : value.toLocaleString('en-GB');
}
