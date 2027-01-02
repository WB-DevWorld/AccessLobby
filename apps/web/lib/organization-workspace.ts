export type OrganizationRole = 'owner' | 'administrator' | 'member';
export type InvitationRole = 'administrator' | 'member';
export type InvitationState = 'pending' | 'expired' | 'accepted' | 'declined' | 'revoked';
export type MemberFilters = { role?: OrganizationRole; personIdPrefix?: string; name?: string; after?: string };
export type InvitationFilters = { role?: InvitationRole; personIdPrefix?: string; status?: InvitationState; after?: string; invitationId?: string };
export type WorkspaceQuery = { section: 'overview' | 'members' | 'invitations' | 'email-invitations' | 'settings';
  members: MemberFilters; invitations: InvitationFilters; emailInvitations?: { after?: string; status?: InvitationState }; error?: string; notice?: string; transfer?: string; move?: string; accountMerge?: string };
/** ADR 023 version-1 organisation type codes. Labels live in organization-profile.ts.
 * Kept here, dependency-free, because smoke scripts import this module directly. */
export const organizationTypeCodes = ['business', 'sole_proprietor', 'nonprofit', 'educational_institution', 'association',
  'cooperative', 'community_organization', 'government_institution', 'project_organization', 'informal_group'] as const;
export type OrganizationType = typeof organizationTypeCodes[number];
export type OrganizationTypeStatus = 'self_described' | 'pending' | 'verified' | 'rejected';
export type OrganizationProfile = { organizationType: OrganizationType | null; typeStatus: OrganizationTypeStatus; businessCategory: string | null };
export const isOrganizationType = (value: unknown): value is OrganizationType =>
  typeof value === 'string' && (organizationTypeCodes as readonly string[]).includes(value);
const typeStatuses = ['self_described', 'pending', 'verified', 'rejected'];
// C0/C1 controls, line/paragraph separators and bidirectional overrides can hide or reorder text.
const unsafeCodePoint = (n: number) => n < 0x20 || n >= 0x7f && n <= 0x9f || n === 0x2028 || n === 0x2029 ||
  n === 0x200e || n === 0x200f || n >= 0x202a && n <= 0x202e || n >= 0x2066 && n <= 0x2069;
/** Returns the trimmed category, null for blank, or undefined when invalid (2–80 characters). */
export function businessCategoryInput(value: string): string | null | undefined {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const points = [...trimmed];
  return points.length < 2 || points.length > 80 || points.some(c => unsafeCodePoint(c.codePointAt(0)!)) ? undefined : trimmed;
}
/** Reads the additive profile fields of a first-party organization record. A
 * missing or malformed profile is unavailable, never a guessed default. */
export function parseOrganizationProfile(value: unknown): OrganizationProfile | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (!(item.organizationType === null || isOrganizationType(item.organizationType)) || typeof item.typeStatus !== 'string' ||
      !typeStatuses.includes(item.typeStatus) || item.organizationType === null && item.typeStatus !== 'self_described' ||
      !(item.businessCategory === null || typeof item.businessCategory === 'string' && businessCategoryInput(item.businessCategory) === item.businessCategory)) return null;
  return { organizationType: item.organizationType, typeStatus: item.typeStatus as OrganizationTypeStatus, businessCategory: item.businessCategory };
}
/** profile is null when the API omitted or malformed the ADR 023 fields. */
export type OrganizationOverview = { organization: { id: string; name: string }; viewerRole: OrganizationRole; profile: OrganizationProfile | null;
  /** SCIM-001: this owner can open the staff import page. */
  staffImport: boolean;
  /** ORG-002. Null for a member, and when the API left them out or one is malformed. */
  contacts: OrganizationContact[] | null;
  /** NAM-001: the viewer's own name here, and who sees the member list. */
  ownName: string | null; memberListVisibleTo: MemberListVisibility };
export type OrganizationContactKind = 'billing' | 'technical' | 'security';
export type OrganizationContact = { kind: OrganizationContactKind; name: string | null; email: string; updatedAt: string };
/** NAM-001: a name is null until that person shares one here. */
export type OrganizationMember = { personId: string; role: OrganizationRole; name: string | null };
export type MemberListVisibility = 'everyone' | 'managers';
export type OrganizationMembers = { viewerRole: OrganizationRole; members: OrganizationMember[]; nextCursor: string | null };
export type OrganizationInvitation = { id: string; personId: string; role: InvitationRole;
  status: 'pending' | 'accepted' | 'declined' | 'revoked'; pendingExpired: boolean;
  expiresAt: string; createdAt: string; decidedAt: string | null; canRevoke: boolean; canReplace: boolean };
export type OrganizationInvitations = { viewerRole: 'owner' | 'administrator'; asOf: string;
  invitations: OrganizationInvitation[]; nextCursor: string | null };
export type WorkspaceLoad<T> = { state: 'ready'; data: T } | { state: 'signed-out' | 'forbidden' | 'not-found' | 'invalid-query' | 'unavailable' };
type Fetcher = (path: string) => Promise<Response>;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const workspaceUuid = (v: unknown): v is string => typeof v === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const canonicalId = (v: unknown): v is string => workspaceUuid(v) && v === v.toLowerCase();
const role = (v: unknown): v is OrganizationRole => v === 'owner' || v === 'administrator' || v === 'member';
const invitationRole = (v: unknown): v is InvitationRole => v === 'administrator' || v === 'member';
const date = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const layout = 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx';
const prefix = (v: string) => /^[0-9a-f-]{4,36}$/.test(v) && [...v].every((c, i) => layout[i] === '-' ? c === '-' : c !== '-');
const plain = (v: unknown): v is Record<string, unknown> => record(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));

function filters(value: unknown, invitations: false): MemberFilters | null;
function filters(value: unknown, invitations: true): InvitationFilters | null;
function filters(value: unknown, invitations: boolean): MemberFilters | InvitationFilters | null {
  if (value === undefined) return {};
  if (!plain(value)) return null;
  const parsed: Record<string, string> = {};
  for (const [key, v] of Object.entries(value)) {
    if (!['role', 'personIdPrefix', 'after', ...(invitations ? ['status', 'invitationId'] : ['name'])].includes(key) || typeof v !== 'string') return null;
    if (key === 'after' || key === 'invitationId') { if (!workspaceUuid(v)) return null; parsed[key] = v.toLowerCase(); }
    else if (v) {
      if (key === 'personIdPrefix' && prefix(v.toLowerCase())) parsed[key] = v.toLowerCase();
      else if (key === 'name') { if ([...v.trim()].length > 80 || /[\x00-\x1f\x7f]/.test(v)) return null; if (v.trim()) parsed[key] = v.trim(); }
      else if (key === 'role' && (invitations ? invitationRole(v) : role(v))) parsed[key] = v;
      else if (key === 'status' && ['pending', 'expired', 'accepted', 'declined', 'revoked'].includes(v)) parsed[key] = v;
      else return null;
    }
  }
  return parsed;
}
export const parseMemberFilters = (v?: unknown) => filters(v, false);
export const parseInvitationFilters = (v?: unknown) => filters(v, true);

export function parseWorkspaceQuery(value: unknown): WorkspaceQuery | null {
  if (!plain(value)) return null;
  const section = value.section ?? 'overview';
  if (!['overview', 'members', 'invitations', 'email-invitations', 'settings'].includes(String(section)) || typeof section !== 'string' ||
      Object.keys(value).some(key => !['section', 'role', 'personIdPrefix', 'name', 'after', 'status', 'invitationId', 'error', 'notice', 'transfer', 'move', 'accountMerge'].includes(key)) ||
      ['error', 'notice', 'transfer', 'move', 'accountMerge'].some(key => value[key] !== undefined && typeof value[key] !== 'string')) return null;
  const source = Object.fromEntries(Object.entries(value).filter(([key]) => !['section', 'error', 'notice', 'transfer', 'move', 'accountMerge'].includes(key)));
  if ((section === 'overview' || section === 'settings') && Object.keys(source).length) return null;
  const members = section === 'members' ? filters(source, false) : {};
  const invitations = section === 'invitations' ? filters(source, true) : {};
  if (!members || !invitations) return null;
  // Newest first, with fewer filters than the two ID-based lists.
  const byEmail = section === 'email-invitations' ? filters(source, true) : null;
  if (section === 'email-invitations' && (!byEmail || Object.keys(source).some(key => key !== 'after' && key !== 'status'))) return null;
  return { section: section as WorkspaceQuery['section'], members, invitations, ...(byEmail ? { emailInvitations: byEmail } : {}),
    ...(typeof value.error === 'string' ? { error: value.error } : {}), ...(typeof value.notice === 'string' ? { notice: value.notice } : {}),
    ...(typeof value.transfer === 'string' ? { transfer: value.transfer } : {}), ...(typeof value.move === 'string' ? { move: value.move } : {}), ...(typeof value.accountMerge === 'string' ? { accountMerge: value.accountMerge } : {}) };
}

export function workspacePath(id: unknown): string | null { return workspaceUuid(id) ? `/organizations/${id.toLowerCase()}` : null; }
export function workspaceHref(id: unknown, section: WorkspaceQuery['section'], source?: unknown): string | null {
  const path = workspacePath(id);
  if (!path || !['overview', 'members', 'invitations'].includes(section)) return null;
  if (section === 'overview') return source === undefined || plain(source) && Object.keys(source).length === 0 ? path : null;
  const query = section === 'members' ? filters(source, false) : filters(source, true);
  if (!query) return null;
  const params = new URLSearchParams({ section });
  for (const key of ['role', 'personIdPrefix', 'name', 'status', 'invitationId', 'after']) {
    const value = (query as Record<string, string>)[key]; if (value) params.set(key, value);
  }
  return `${path}?${params}`;
}

function base(value: unknown, contract: string, orgId: string, personId: string): value is Record<string, unknown> & { viewerRole: OrganizationRole } {
  return workspaceUuid(orgId) && workspaceUuid(personId) && record(value) && value.contract === contract &&
    record(value.person) && value.person.id === personId.toLowerCase() && role(value.viewerRole);
}
const memberName = (value: unknown) => typeof value === 'string' && value && [...value].length <= 80 ? value : null;
function contacts(value: unknown): OrganizationContact[] | null {
  if (!Array.isArray(value) || value.length > 3 || new Set(value.map(item => record(item) ? item.kind : null)).size !== value.length) return null;
  const parsed: OrganizationContact[] = [];
  for (const item of value) {
    if (!record(item) || !['billing', 'technical', 'security'].includes(String(item.kind)) || !(item.name === null || typeof item.name === 'string') ||
        typeof item.email !== 'string' || !item.email.includes('@') || !date(item.updatedAt)) return null;
    parsed.push({ kind: item.kind as OrganizationContactKind, name: item.name, email: item.email, updatedAt: item.updatedAt });
  }
  return parsed;
}
export function parseOrganizationOverview(value: unknown, orgId: string, personId: string): OrganizationOverview | null {
  if (!base(value, 'accesslobby.organization-overview.v0.1', orgId, personId) || !record(value.organization) ||
      value.organization.id !== orgId.toLowerCase() || typeof value.organization.name !== 'string' ||
      value.organization.name.length < 2 || value.organization.name.length > 120 || /[\x00-\x1f\x7f]/.test(value.organization.name)) return null;
  return { organization: { id: value.organization.id, name: value.organization.name }, viewerRole: value.viewerRole,
    profile: parseOrganizationProfile(value.organization), staffImport: value.viewerRole === 'owner' && value.staffImport === true,
    contacts: value.viewerRole === 'member' ? null : contacts(value.contacts),
    ownName: memberName(value.ownName), memberListVisibleTo: value.memberListVisibleTo === 'managers' ? 'managers' : 'everyone' };
}
function cursor(value: unknown, ids: string[]): value is string | null {
  return value === null || canonicalId(value) && ids.length === 25 && value === ids.at(-1);
}
function ordered(ids: string[], after?: string) { return new Set(ids).size === ids.length && ids.every((id, i) =>
  canonicalId(id) && (!after || id > after) && (!i || id > ids[i - 1]!)); }
export function parseOrganizationMembers(value: unknown, orgId: string, personId: string, source?: unknown): OrganizationMembers | null {
  const query = filters(source, false);
  if (!query || !base(value, 'accesslobby.organization-members.v0.1', orgId, personId) || value.organizationId !== orgId.toLowerCase() ||
      !Array.isArray(value.members) || value.members.length > 25) return null;
  const members: OrganizationMember[] = [];
  for (const item of value.members) {
    if (!record(item) || !canonicalId(item.personId) || !role(item.role) || query.role && item.role !== query.role ||
        query.personIdPrefix && !item.personId.startsWith(query.personIdPrefix)) return null;
    members.push({ personId: item.personId, role: item.role, name: memberName(item.name) });
  }
  const ids = members.map(item => item.personId);
  return ordered(ids, query.after) && cursor(value.nextCursor, ids)
    ? { viewerRole: value.viewerRole, members, nextCursor: value.nextCursor } : null;
}
export function invitationState(item: Pick<OrganizationInvitation, 'status' | 'pendingExpired'>): InvitationState {
  return item.status === 'pending' && item.pendingExpired ? 'expired' : item.status;
}
export function parseOrganizationInvitations(value: unknown, orgId: string, personId: string, source?: unknown): OrganizationInvitations | null {
  const query = filters(source, true);
  if (!query || !base(value, 'accesslobby.organization-invitations.v0.1', orgId, personId) || value.viewerRole === 'member' ||
      value.organizationId !== orgId.toLowerCase() || !date(value.asOf) || !Array.isArray(value.invitations) || value.invitations.length > 25) return null;
  const invitations: OrganizationInvitation[] = [];
  for (const item of value.invitations) {
    if (!record(item) || !canonicalId(item.id) || !canonicalId(item.personId) || !invitationRole(item.role) ||
        !['pending', 'accepted', 'declined', 'revoked'].includes(String(item.status)) || typeof item.status !== 'string' ||
        !date(item.expiresAt) || !date(item.createdAt) || !(item.decidedAt === null || date(item.decidedAt)) ||
        typeof item.pendingExpired !== 'boolean' || typeof item.canRevoke !== 'boolean' || typeof item.canReplace !== 'boolean') return null;
    const pendingExpired = item.status === 'pending' && Date.parse(item.expiresAt) <= Date.parse(value.asOf);
    const state = pendingExpired ? 'expired' : item.status, canManage = value.viewerRole === 'owner' || item.role === 'member';
    if (item.pendingExpired !== pendingExpired || query.role && item.role !== query.role ||
        query.personIdPrefix && !item.personId.startsWith(query.personIdPrefix) || query.status && state !== query.status ||
        query.invitationId && item.id !== query.invitationId || item.canRevoke && (!canManage || state !== 'pending') ||
        item.canReplace && (!canManage || !['expired', 'declined', 'revoked'].includes(state))) return null;
    invitations.push({ id: item.id, personId: item.personId, role: item.role, status: item.status as OrganizationInvitation['status'],
      pendingExpired, expiresAt: item.expiresAt, createdAt: item.createdAt, decidedAt: item.decidedAt,
      canRevoke: item.canRevoke, canReplace: item.canReplace });
  }
  const ids = invitations.map(item => item.id);
  return ordered(ids, query.after) && cursor(value.nextCursor, ids)
    ? { viewerRole: value.viewerRole, asOf: value.asOf, invitations, nextCursor: value.nextCursor } : null;
}

async function read<T>(path: string | null, parse: (v: unknown) => T | null, fetcher: Fetcher): Promise<WorkspaceLoad<T>> {
  if (!path) return { state: 'invalid-query' };
  try {
    const response = await fetcher(path);
    const failures = { 400: 'invalid-query', 401: 'signed-out', 403: 'forbidden', 404: 'not-found' } as const;
    const state = failures[response.status as keyof typeof failures];
    if (state) return { state };
    if (response.status !== 200) return { state: 'unavailable' };
    const data = parse(await response.json());
    return data ? { state: 'ready', data } : { state: 'unavailable' };
  } catch { return { state: 'unavailable' }; }
}
export function loadOrganizationOverview(id: string, personId: string, fetcher: Fetcher) {
  return read(workspacePath(id) ? `/v1/organizations/${id.toLowerCase()}/overview` : null,
    v => parseOrganizationOverview(v, id, personId), fetcher);
}
export function loadOrganizationMembers(id: string, personId: string, source: unknown, fetcher: Fetcher) {
  const href = workspaceHref(id, 'members', source);
  const query = href ? new URL(href, 'https://workspace.invalid').searchParams : null; query?.delete('section');
  return read(href ? `/v1/organizations/${id.toLowerCase()}/members${query!.size ? '?' + query : ''}` : null,
    v => parseOrganizationMembers(v, id, personId, source), fetcher);
}
export function loadOrganizationInvitations(id: string, personId: string, source: unknown, fetcher: Fetcher) {
  const href = workspaceHref(id, 'invitations', source);
  const query = href ? new URL(href, 'https://workspace.invalid').searchParams : null; query?.delete('section');
  return read(href ? `/v1/organizations/${id.toLowerCase()}/invitations${query!.size ? '?' + query : ''}` : null,
    v => parseOrganizationInvitations(v, id, personId, source), fetcher);
}
