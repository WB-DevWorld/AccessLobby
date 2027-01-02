import { lifecycleUuid } from './application-lifecycle';

export const ownedApplicationPageContract = 'accesslobby.owned-applications-page.v0.1';
export const ownerApplicationStatuses = ['requested', 'active', 'suspended', 'cancelled'] as const;
type Status = typeof ownerApplicationStatuses[number];
export type OwnedApplicationFilters = { q: string; status: Status | ''; after?: string };
export type OwnedApplication = { id: string; clientId: string; name: string; platform: 'web' | 'wordpress';
  status: Status; visibility: 'discoverable' | 'hidden'; admission: 'authenticated_open' | 'grant_required'; createdAt: string;
  organization: { id: string; name: string } | null };
/** registrationOrganizations: organizations the person may register an app for (OWN-001). */
export type OwnedApplicationPage = { applications: OwnedApplication[]; nextCursor: string | null;
  registrationOrganizations: { id: string; name: string }[];
  /** NOTE-002: requests that wait for an answer. Null when the API does not say, which is not the same as none. */
  waitingRequests: number | null };
const organization = (v: unknown): v is { id: string; name: string } => record(v) && lifecycleUuid(v.id) && text(v.name, 1, 120);
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, min: number, max: number): v is string => typeof v === 'string' && v.length >= min && v.length <= max && !/[\x00-\x1f\x7f]/.test(v);
const utc = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;

export function ownedApplicationFilters(value: Record<string, unknown>): OwnedApplicationFilters | null {
  if (Object.keys(value).some(key => !['q', 'status', 'after', 'notice', 'move'].includes(key))) return null;
  const { q, status, after } = value;
  if ((q !== undefined && !text(q, 0, 120)) ||
      (status !== undefined && (typeof status !== 'string' || (status !== '' && !ownerApplicationStatuses.includes(status as Status)))) ||
      (after !== undefined && (typeof after !== 'string' || (after !== '' && !lifecycleUuid(after))))) return null;
  return { q: typeof q === 'string' ? q.trim() : '', status: status ? status as Status : '',
    ...(typeof after === 'string' && after ? { after: after.toLowerCase() } : {}) };
}

function parameters(filters: OwnedApplicationFilters, after?: string | null) {
  const query = new URLSearchParams();
  if (filters.q) query.set('q', filters.q);
  if (filters.status) query.set('status', filters.status);
  if (after) query.set('after', after);
  return query.size ? `?${query}` : '';
}
export const ownedApplicationPagePath = (filters: OwnedApplicationFilters) => `/v1/applications/mine-page${parameters(filters, filters.after)}`;
export const ownedApplicationPageHref = (filters: OwnedApplicationFilters, after?: string | null) =>
  `/apps/manage${parameters(filters, after)}`;

export function parseOwnedApplicationPage(value: unknown, filters: OwnedApplicationFilters): OwnedApplicationPage | null {
  if (!record(value) || value.contract !== ownedApplicationPageContract || !Array.isArray(value.applications) || value.applications.length > 25 ||
      !record(value.query) || value.query.q !== filters.q || value.query.status !== (filters.status || null) ||
      !(value.nextCursor === null || lifecycleUuid(value.nextCursor))) return null;
  const applications: OwnedApplication[] = [];
  for (const row of value.applications) {
    if (!record(row) || !lifecycleUuid(row.id) || row.id !== row.id.toLowerCase() || !text(row.clientId, 1, 80) || !/^[a-z0-9_-]+$/.test(row.clientId) ||
        !text(row.name, 2, 120) || (row.platform !== 'web' && row.platform !== 'wordpress') ||
        !ownerApplicationStatuses.includes(row.status as Status) ||
        (row.visibility !== 'discoverable' && row.visibility !== 'hidden') ||
        (row.admission !== 'authenticated_open' && row.admission !== 'grant_required') || !utc(row.createdAt) ||
        (filters.status && row.status !== filters.status) || (filters.after && row.id <= filters.after) ||
        (row.organization !== null && !organization(row.organization))) return null;
    applications.push({ id: row.id, clientId: row.clientId, name: row.name, platform: row.platform as OwnedApplication['platform'],
      status: row.status as Status, visibility: row.visibility as OwnedApplication['visibility'],
      admission: row.admission as OwnedApplication['admission'], createdAt: row.createdAt,
      organization: row.organization === null ? null : { id: (row.organization as { id: string }).id.toLowerCase(), name: (row.organization as { name: string }).name } });
  }
  if (new Set(applications.map(row => row.id)).size !== applications.length ||
      (value.nextCursor !== null && (applications.length !== 25 || applications.at(-1)?.id !== value.nextCursor))) return null;
  for (let i = 1; i < applications.length; i++) {
    const previous = applications[i - 1]!, current = applications[i]!;
    if (previous.id >= current.id) return null;
  }
  const registrationOrganizations = value.registrationOrganizations;
  if (!Array.isArray(registrationOrganizations) || registrationOrganizations.length > 50 || !registrationOrganizations.every(organization)) return null;
  const waiting = value.waitingRequests;
  return { applications, nextCursor: value.nextCursor, waitingRequests: Number.isSafeInteger(waiting) && (waiting as number) >= 0 ? waiting as number : null,
    registrationOrganizations: registrationOrganizations.map(org => ({ id: org.id.toLowerCase(), name: org.name })) };
}
