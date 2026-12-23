import type { AvailableApplication } from './applications';

/** DIR-003: the one order for a person's apps, on the app list, the home card
 * and the quick switch: favourites, then most recently used, then by name. */
export const recentApplicationLimit = 5;

const byName = (a: AvailableApplication, b: AvailableApplication) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
const byUse = (a: AvailableApplication, b: AvailableApplication) =>
  Date.parse(b.lastUsedAt ?? '') - Date.parse(a.lastUsedAt ?? '') || byName(a, b);

/** Each app appears once: a favourite is not repeated under recently used. */
export function groupApplications(applications: AvailableApplication[]) {
  const favourites = applications.filter(app => app.favourite).sort(byName);
  const recent = applications.filter(app => !app.favourite && app.lastUsedAt).sort(byUse).slice(0, recentApplicationLimit);
  const placed = new Set([...favourites, ...recent]);
  return { favourites, recent, others: applications.filter(app => !placed.has(app)).sort(byName) };
}

export function orderApplications(applications: AvailableApplication[]) {
  const { favourites, recent, others } = groupApplications(applications);
  return [...favourites, ...recent, ...others];
}
