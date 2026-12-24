import { lifecycleUuid } from './application-lifecycle';

/** INS-002: other owners' apps together, next to the reader's own app. */
export const marketInsightsContract = 'accesslobby.market-insights.v0.1';
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export type MarketFigures = { joined: number | null; joinedBefore: number | null; seen: number | null; returnedShare: number | null };
export type MarketInsights = { application: { id: string; name: string }; countedAt: string; periodDays: number; minimum: number; minimumOwners: number; rounding: number;
  market: MarketFigures; own: MarketFigures };

export function parseMarketInsights(value: unknown, applicationId: string): MarketInsights | null {
  if (!record(value) || value.contract !== marketInsightsContract || !record(value.application) || !lifecycleUuid(value.application.id) ||
      value.application.id.toLowerCase() !== applicationId.toLowerCase() || typeof value.application.name !== 'string' || value.application.name.length < 2 || value.application.name.length > 120 ||
      typeof value.countedAt !== 'string' || value.countedAt.length > 40 || !Number.isFinite(Date.parse(value.countedAt)) || !whole(value.periodDays) || value.periodDays < 1 ||
      !whole(value.minimum) || value.minimum < 2 || !whole(value.minimumOwners) || value.minimumOwners < 5 || !whole(value.rounding) || value.rounding < 10) return null;
  const { minimum, rounding } = value;
  const figures = (item: unknown, count: (value: number) => boolean): MarketFigures | null => record(item) &&
    [item.joined, item.joinedBefore, item.seen].every(number => number === null || (whole(number) && count(number))) &&
    (item.returnedShare === null || (whole(item.returnedShare) && item.returnedShare <= 100 && item.returnedShare % 5 === 0))
    ? { joined: item.joined as number | null, joinedBefore: item.joinedBefore as number | null, seen: item.seen as number | null, returnedShare: item.returnedShare as number | null } : null;
  // An exact market number, or a small own one, would break the promise on the page.
  const market = figures(value.market, number => number > 0 && number % rounding === 0), own = figures(value.own, number => number === 0 || number >= minimum);
  return market && own && { application: { id: value.application.id, name: value.application.name }, countedAt: value.countedAt, periodDays: value.periodDays, minimum,
    minimumOwners: value.minimumOwners, rounding, market, own };
}
export const marketHasFigures = (data: MarketInsights) => Object.values(data.market).some(value => value !== null);
