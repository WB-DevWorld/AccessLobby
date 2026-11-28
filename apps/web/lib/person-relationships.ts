import { adminContract, adminUuid } from './admin-model';

export type PersonRelationshipSection = 'memberships' | 'applications';
export const personRelationshipLabels = { memberships: 'Organization memberships', applications: 'Applications owned' } as const;
export type PersonMembership = { organizationId: string; organizationName: string; organizationStatus: 'active' | 'suspended';
  role: 'owner' | 'administrator' | 'member'; membershipStatus: 'active' | 'left' | 'removed'; joinedAt: string; endedAt: string | null };
export type PersonApplication = { id: string; clientId: string; name: string; status: 'requested' | 'active' | 'suspended' | 'cancelled';
  trustClass: 'unreviewed' | 'first_party' | 'external'; visibility: 'discoverable' | 'hidden';
  admission: 'authenticated_open' | 'grant_required'; createdAt: string; activatedAt: string | null };
export type PersonRelationshipsPage<T> = { personId: string; items: T[]; nextCursor: string | null };
export type PersonRelationshipsResult<T> = { state: 'ready'; data: T } |
  { state: 'signed-out' | 'forbidden' | 'not-found' | 'unavailable' | 'invalid-query' };

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const uuid = (value: unknown): value is string => adminUuid(value) && value === value.toLowerCase();
const text = (value: unknown): value is string => typeof value === 'string' && value.length >= 2 && value.length <= 120 && !/[\x00-\x1f\x7f]/.test(value);
const date = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const nullableDate = (value: unknown): value is string | null => value === null || date(value);

function page<T>(value: unknown, personId: string, section: PersonRelationshipSection, after: unknown,
  parse: (value: unknown) => T | null, key: (item: T) => string): PersonRelationshipsPage<T> | null {
  if (!record(value) || value.contract !== adminContract || !adminUuid(personId) || !uuid(value.personId) ||
      value.personId !== personId.toLowerCase() || !Array.isArray(value[section]) || value[section].length > 25 ||
      !(value.nextCursor === null || uuid(value.nextCursor)) || !(after === undefined || adminUuid(after))) return null;
  const items: T[] = [];
  let previous = typeof after === 'string' ? after.toLowerCase() : '';
  for (const row of value[section]) {
    const item = parse(row);
    if (!item || key(item) <= previous) return null;
    items.push(item);
    previous = key(item);
  }
  if (value.nextCursor !== null && (items.length !== 25 || value.nextCursor !== previous)) return null;
  return { personId: value.personId, items, nextCursor: value.nextCursor };
}

export function parsePersonMemberships(value: unknown, personId: string, after?: unknown): PersonRelationshipsPage<PersonMembership> | null {
  return page(value, personId, 'memberships', after, item => {
    if (!record(item) || !uuid(item.organizationId) || !text(item.organizationName) ||
        !(item.organizationStatus === 'active' || item.organizationStatus === 'suspended') ||
        !(item.role === 'owner' || item.role === 'administrator' || item.role === 'member') ||
        !(item.membershipStatus === 'active' || item.membershipStatus === 'left' || item.membershipStatus === 'removed') ||
        !date(item.joinedAt) || !nullableDate(item.endedAt)) return null;
    return { organizationId: item.organizationId, organizationName: item.organizationName, organizationStatus: item.organizationStatus,
      role: item.role, membershipStatus: item.membershipStatus, joinedAt: item.joinedAt, endedAt: item.endedAt };
  }, item => item.organizationId);
}

export function parsePersonApplications(value: unknown, personId: string, after?: unknown): PersonRelationshipsPage<PersonApplication> | null {
  return page(value, personId, 'applications', after, item => {
    if (!record(item) || !uuid(item.id) || typeof item.clientId !== 'string' || !/^[a-z0-9_-]{1,80}$/.test(item.clientId) || !text(item.name) ||
        !(item.status === 'requested' || item.status === 'active' || item.status === 'suspended' || item.status === 'cancelled') ||
        !(item.trustClass === 'unreviewed' || item.trustClass === 'first_party' || item.trustClass === 'external') ||
        !(item.visibility === 'discoverable' || item.visibility === 'hidden') ||
        !(item.admission === 'authenticated_open' || item.admission === 'grant_required') || !date(item.createdAt) || !nullableDate(item.activatedAt) ||
        (item.status === 'active' && (item.trustClass !== 'first_party' || item.activatedAt === null))) return null;
    return { id: item.id, clientId: item.clientId, name: item.name, status: item.status, trustClass: item.trustClass,
      visibility: item.visibility, admission: item.admission, createdAt: item.createdAt, activatedAt: item.activatedAt };
  }, item => item.id);
}

export function parsePersonRelationshipQuery(source: unknown): { section: PersonRelationshipSection; after?: string } | null {
  if (!record(source) || ![Object.prototype, null].includes(Object.getPrototypeOf(source)) ||
      Object.keys(source).some(key => key !== 'section' && key !== 'after')) return null;
  const section = source.section === undefined ? 'memberships' : source.section;
  if (!(section === 'memberships' || section === 'applications') || !(source.after === undefined || adminUuid(source.after))) return null;
  return { section, ...(typeof source.after === 'string' ? { after: source.after.toLowerCase() } : {}) };
}

export function personRelationshipsPath(id: unknown, section: unknown, after?: unknown): string | null {
  if (!adminUuid(id) || !(section === 'memberships' || section === 'applications') || !(after === undefined || adminUuid(after))) return null;
  return `/v1/admin/people/${id.toLowerCase()}/relationships/${section}${typeof after === 'string' ? `?${new URLSearchParams({ after: after.toLowerCase() })}` : ''}`;
}
export function personRelationshipsHref(id: unknown, section: unknown, after?: unknown): string | null {
  if (!personRelationshipsPath(id, section, after) || !adminUuid(id) || typeof section !== 'string') return null;
  const query = new URLSearchParams({ section });
  if (typeof after === 'string') query.set('after', after.toLowerCase());
  return `/admin/people/${id.toLowerCase()}/relationships?${query}`;
}
export function personRelationshipRecordHref(section: unknown, id: unknown): string | null {
  return adminUuid(id) && (section === 'memberships' || section === 'applications')
    ? `/admin/${section === 'memberships' ? 'organizations' : 'applications'}/${id.toLowerCase()}` : null;
}
export function personRelationshipAuditHref(id: unknown): string | null {
  return adminUuid(id) ? `/admin/audit?${new URLSearchParams({ targetId: id.toLowerCase() })}` : null;
}

/** The authenticated transport supplies no-store and its timeout. */
export async function loadPersonRelationships(id: unknown, section: PersonRelationshipSection, after: unknown,
  api: (path: string) => Promise<Response>): Promise<PersonRelationshipsResult<PersonRelationshipsPage<PersonMembership | PersonApplication>>> {
  const path = personRelationshipsPath(id, section, after);
  if (!path || typeof id !== 'string') return { state: 'invalid-query' };
  try {
    const response = await api(path);
    if (response.status === 401) return { state: 'signed-out' };
    if (response.status === 403) return { state: 'forbidden' };
    if (response.status === 404) return { state: 'not-found' };
    if (response.status === 400) return { state: 'invalid-query' };
    if (!response.ok) return { state: 'unavailable' };
    const value: unknown = await response.json();
    const data = section === 'memberships' ? parsePersonMemberships(value, id, after) : parsePersonApplications(value, id, after);
    return data === null ? { state: 'unavailable' } : { state: 'ready', data };
  } catch { return { state: 'unavailable' }; }
}
