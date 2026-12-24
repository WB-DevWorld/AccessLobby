import { adminUuid } from './admin-model';
import { isApplicationCategory } from './application-categories';
import { directoryResponse, parseApplicationResult, parseDirectoryApplication, validDescription,
  type DirectoryApplication, type DirectoryApplicationResult, type SignedInRead } from './application-directory';
import { isOrganizationType, type OrganizationType } from './organization-workspace';

/** DIR-004: one search across listed apps and organizations. The API decides
 * what is public; this file only checks and presents its answers. */
export const directoryContract = 'accesslobby.directory.v0.1';
const routes = { open: '/v1/public/directory', own: '/v1/directory' };
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const line = (value: unknown, max: number): value is string => typeof value === 'string' && value.length >= 1 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const cursor = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,1024}$/.test(value);

export type DirectoryKind = 'apps' | 'organizations';
export type DirectoryOrganization = { id: string; name: string; description: string; organizationType: OrganizationType | null; businessCategory: string | null };
export type DirectoryGroup<T> = { items: T[]; nextCursor: string | null };
/** A group is null only when the page asked for the other one. */
export type Directory = { applications: DirectoryGroup<DirectoryApplicationResult> | null; organizations: DirectoryGroup<DirectoryOrganization> | null };

function parseOrganization(value: unknown): DirectoryOrganization | null {
  return !record(value) || !adminUuid(value.id) || !line(value.name, 240) || !validDescription(value.description) ||
    !(value.organizationType === null || isOrganizationType(value.organizationType)) || !(value.businessCategory === null || line(value.businessCategory, 160)) ? null
    : { id: value.id.toLowerCase(), name: value.name, description: value.description, organizationType: value.organizationType, businessCategory: value.businessCategory };
}
function parseGroup<T>(value: unknown, parse: (item: unknown) => T | null): DirectoryGroup<T> | null {
  if (!record(value) || !Array.isArray(value.items) || value.items.length > 25 || !(value.nextCursor === null || cursor(value.nextCursor))) return null;
  const items = value.items.map(parse);
  return items.includes(null) ? null : { items: items as T[], nextCursor: value.nextCursor };
}

export type DirectoryQuery = { q: string; kind: DirectoryKind | null; category: string | null; after: string | null };
type Parameter = string | string[] | undefined;
/** Null for a link that this page never makes. */
export function directoryQuery(value: { q?: Parameter; kind?: Parameter; category?: Parameter; after?: Parameter }): DirectoryQuery | null {
  const { q = '', kind = '', category = '', after = '' } = value;
  if (typeof q !== 'string' || q.length > 80 || /[\x00-\x1f\x7f]/.test(q) || (kind !== '' && kind !== 'apps' && kind !== 'organizations') ||
      (category !== '' && (kind === 'organizations' || !isApplicationCategory(category))) ||
      typeof after !== 'string' || (after && (!cursor(after) || !kind))) return null;
  // Only apps have a category, so choosing one shows apps.
  return { q: q.trim(), kind: category ? 'apps' : kind || null, category: category || null, after: after || null };
}
const queryString = ({ q, kind, category, after }: DirectoryQuery) => {
  const query = new URLSearchParams({ ...(q ? { q } : {}), ...(kind ? { kind } : {}), ...(category ? { category } : {}), ...(after ? { after } : {}) });
  return query.size ? `?${query}` : '';
};
export const directoryHref = (query: DirectoryQuery) => `/directory${queryString(query)}`;

export function parseDirectory(value: unknown, { q, kind, category }: Pick<DirectoryQuery, 'q' | 'kind' | 'category'>): Directory | null {
  if (!record(value) || value.contract !== directoryContract || value.query !== q || value.kind !== kind || (value.category ?? null) !== category) return null;
  const applications = kind === 'organizations' ? null : parseGroup(value.applications, parseApplicationResult);
  const organizations = kind === 'apps' ? null : parseGroup(value.organizations, parseOrganization);
  // One damaged group is an outage, never an empty group.
  return (kind !== 'organizations' && !applications) || (kind !== 'apps' && !organizations) ? null : { applications, organizations };
}

/** Null when the directory could not be checked, which is never shown as empty. */
export async function getDirectory(query: DirectoryQuery, signedIn: SignedInRead, fetcher: typeof fetch = fetch): Promise<Directory | 'sign_in' | null> {
  try {
    const response = await directoryResponse(routes, queryString(query), signedIn, fetcher);
    if (response === 'sign_in') return response;
    return response?.ok ? parseDirectory(await response.json(), query) : null;
  } catch { return null; }
}

export type DirectoryOrganizationDetail = DirectoryOrganization & { applications: DirectoryApplication[]; moreApplications: boolean };
export function parseDirectoryOrganizationDetail(value: unknown, id: string): DirectoryOrganizationDetail | null {
  if (!record(value) || value.contract !== directoryContract || !record(value.organization)) return null;
  const { applications, moreApplications } = value.organization, organization = parseOrganization(value.organization);
  if (!organization || organization.id !== id.toLowerCase() || !Array.isArray(applications) || applications.length > 50 || typeof moreApplications !== 'boolean') return null;
  const apps = applications.map(parseDirectoryApplication);
  return apps.includes(null) ? null : { ...organization, applications: apps as DirectoryApplication[], moreApplications };
}

/** 'missing' covers every organization the public may not see, real or not. */
export async function getDirectoryOrganization(id: string, signedIn: SignedInRead, fetcher: typeof fetch = fetch):
  Promise<DirectoryOrganizationDetail | 'missing' | 'sign_in' | 'unavailable'> {
  if (!adminUuid(id)) return 'missing';
  try {
    const response = await directoryResponse(routes, `/organizations/${id.toLowerCase()}`, signedIn, fetcher);
    if (response === 'sign_in') return response;
    if (response?.status === 404) return 'missing';
    return response?.ok ? parseDirectoryOrganizationDetail(await response.json(), id) ?? 'unavailable' : 'unavailable';
  } catch { return 'unavailable'; }
}
