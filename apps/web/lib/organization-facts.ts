import { parseOrganizationProfile, type OrganizationProfile } from './organization-workspace';

/** INV-002: what tells one organization from another with the same name. */
export type OrganizationFacts = OrganizationProfile & { createdAt: string };

const date = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
/** Null when an earlier API left the facts out or one is malformed: never a guess. */
export function parseOrganizationFacts(value: unknown): OrganizationFacts | null {
  const profile = parseOrganizationProfile(value), createdAt = (value as { createdAt?: unknown } | null)?.createdAt;
  return profile && date(createdAt) ? { ...profile, createdAt } : null;
}

const key = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
/** IDs of organizations whose name, ignoring case and spacing, another one in the list also has. */
export function sharedNames(organizations: readonly { id: string; name: string }[]): Set<string> {
  const byName = new Map<string, Set<string>>();
  for (const { id, name } of organizations) byName.set(key(name), (byName.get(key(name)) ?? new Set()).add(id));
  return new Set([...byName.values()].filter(ids => ids.size > 1).flatMap(ids => [...ids]));
}
/** For one-line lists: the name, with the start of the ID only where the name alone is ambiguous. */
export function organizationChoiceLabel(organization: { id: string; name: string }, shared: ReadonlySet<string>): string {
  return shared.has(organization.id) ? `${organization.name} (ID ${organization.id.slice(0, 8)})` : organization.name;
}
