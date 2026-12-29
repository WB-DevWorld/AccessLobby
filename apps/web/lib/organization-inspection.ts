import { adminContract, adminUuid } from './admin-model';
import { parseOrganizationDirectoryState, type OrganizationDirectoryState } from './organization-listing';

export type OrganizationSection = 'members' | 'invitations' | 'events';
export type OrganizationInspection = { id: string; name: string; status: 'active' | 'suspended'; createdByPersonId: string;
  createdAt: string; activeMemberCount: number; activeOwnerCount: number; totalMembershipCount: number; totalInvitationCount: number;
  contacts: { kind: string; name: string | null; email: string }[] | null;
  /** Null when it could not be read. */
  directory: OrganizationDirectoryState | null };
export type OrganizationMember = { personId: string; personStatus: 'active' | 'suspended'; role: 'owner' | 'administrator' | 'member';
  membershipStatus: 'active' | 'left' | 'removed'; joinedAt: string; endedAt: string | null };
export type OrganizationInvitation = { id: string; personId: string; invitedByPersonId: string; role: 'administrator' | 'member';
  status: 'pending' | 'accepted' | 'declined' | 'revoked'; expiresAt: string; createdAt: string; decidedAt: string | null; pendingExpired: boolean };
export type OrganizationEvent = { id: string; actorPersonId: string; targetPersonId: string | null; action: keyof typeof organizationEventLabels; occurredAt: string };
export type OrganizationInspectionPage<T> = { organizationId: string; items: T[]; nextCursor: string | null };
export type OrganizationMemberFilters = { membershipStatus?: 'active' | 'left' | 'removed'; role?: 'owner' | 'administrator' | 'member'; personIdPrefix?: string; name?: string };

export const organizationEventLabels = {
  'organization.created': 'Organization created', 'invitation.created': 'Invitation created', 'invitation.accepted': 'Invitation accepted',
  'invitation.declined': 'Invitation declined', 'invitation.revoked': 'Invitation revoked', 'membership.role.owner': 'Owner role assigned',
  'membership.role.administrator': 'Administrator role assigned', 'membership.role.member': 'Member role assigned',
  'staff_import.key_created': 'Staff import key created', 'staff_import.key_ended': 'Staff import key ended',
  'staff_import.invited': 'Invited by staff import', 'staff_import.removed': 'Stopped by staff import',
  'membership.left': 'Member left', 'membership.removed': 'Member removed', 'organization.type_declared': 'Organization type set',
  'membership.leaving_announced': 'Administrator said they are leaving', 'membership.leaving_withdrawn': 'Administrator stays after all',
  'organization.owner_requested': 'New owner requested', 'organization.owner_request_proven': 'New owner request proven',
  'organization.owner_request_withdrawn': 'New owner request withdrawn', 'organization.owner_request_objected': 'New owner request stopped by a colleague',
  'organization.owner_request_ended': 'New owner request ended: an owner signed in', 'organization.owner_change_undone': 'New owner undone by the earlier owner',
  'organization.type_cleared': 'Organization type cleared', 'organization.category_changed': 'Business category changed',
  'organization.contact_changed': 'Contact changed',
  'organization.member_list_changed': 'Who sees the member list changed',
  'organization.description_changed': 'Public description changed', 'organization.listed_publicly': 'Listed in the public directory',
  'organization.unlisted': 'Removed from the public directory', 'organization.event': 'Other recorded event',
} as const;
export const organizationSectionLabels = { members: 'Members', invitations: 'Invitations', events: 'Organization history' } as const;

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const nullableDate = (value: unknown): value is string | null => value === null || date(value);
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const personStatus = (value: unknown): value is 'active' | 'suspended' => value === 'active' || value === 'suspended';
const eventId = (value: unknown): value is string => typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;
const uuidLayout = 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx';
const personPrefix = (value: string): boolean => /^[0-9a-f-]{4,36}$/.test(value) && [...value].every((character, index) =>
  uuidLayout[index] === '-' ? character === '-' : character !== '-');

export function parseOrganizationMemberFilters(source: unknown): OrganizationMemberFilters | null {
  if (source === undefined) return {};
  if (!record(source) || ![Object.prototype, null].includes(Object.getPrototypeOf(source))) return null;
  const filters: OrganizationMemberFilters = {};
  for (const [key, value] of Object.entries(source)) {
    if (!['membershipStatus', 'role', 'personIdPrefix', 'name'].includes(key) || typeof value !== 'string') return null;
    if (!value) continue;
    if (key === 'membershipStatus' && (value === 'active' || value === 'left' || value === 'removed')) filters.membershipStatus = value;
    else if (key === 'role' && (value === 'owner' || value === 'administrator' || value === 'member')) filters.role = value;
    else if (key === 'personIdPrefix' && personPrefix(value.toLowerCase())) filters.personIdPrefix = value.toLowerCase();
    else if (key === 'name' && [...value.trim()].length >= 2 && [...value].length <= 80 && !/[\x00-\x1f\x7f]/.test(value)) filters.name = value.trim();
    else return null;
  }
  return filters;
}

export function parseOrganizationInspectionQuery(source: unknown): { section: OrganizationSection; after?: string; filters: OrganizationMemberFilters } | null {
  if (!record(source) || ![Object.prototype, null].includes(Object.getPrototypeOf(source)) ||
      Object.keys(source).some(key => !['section', 'after', 'membershipStatus', 'role', 'personIdPrefix', 'name'].includes(key))) return null;
  const section = organizationSection(source.section);
  if (!section || (source.after !== undefined && !(section === 'events' ? eventId(source.after) : adminUuid(source.after)))) return null;
  const memberFields = Object.fromEntries(Object.entries(source).filter(([key]) => key !== 'section' && key !== 'after'));
  if (section !== 'members' && Object.keys(memberFields).length) return null;
  const filters = parseOrganizationMemberFilters(memberFields);
  return filters ? { section, ...(typeof source.after === 'string' ? { after: source.after.toLowerCase() } : {}), filters } : null;
}

export function parseOrganizationInspection(value: unknown, organizationId: unknown): OrganizationInspection | null {
  if (!adminUuid(organizationId) || !record(value) || value.contract !== adminContract || !record(value.organization)) return null;
  const item = value.organization;
  if (!adminUuid(item.id) || item.id !== organizationId.toLowerCase() || typeof item.name !== 'string' || item.name.length < 2 || item.name.length > 120 || /[\x00-\x1f\x7f]/.test(item.name) ||
      !personStatus(item.status) || !adminUuid(item.createdByPersonId) || !date(item.createdAt) || !count(item.activeMemberCount) ||
      !count(item.activeOwnerCount) || !count(item.totalMembershipCount) || !count(item.totalInvitationCount) ||
      item.activeOwnerCount > item.activeMemberCount || item.activeMemberCount > item.totalMembershipCount) return null;
  return { id: item.id, name: item.name, status: item.status, createdByPersonId: item.createdByPersonId, createdAt: item.createdAt,
    activeMemberCount: item.activeMemberCount, activeOwnerCount: item.activeOwnerCount,
    totalMembershipCount: item.totalMembershipCount, totalInvitationCount: item.totalInvitationCount,
    contacts: Array.isArray(item.contacts) && item.contacts.every(contact => record(contact) && typeof contact.kind === 'string' &&
      typeof contact.email === 'string' && (contact.name === null || typeof contact.name === 'string'))
      ? item.contacts.map(({ kind, name, email }) => ({ kind, name, email })) : null, directory: parseOrganizationDirectoryState(item.directory) };
}

function page<T>(value: unknown, organizationId: string, key: OrganizationSection, parse: (value: unknown) => T | null): OrganizationInspectionPage<T> | null {
  if (!record(value) || value.contract !== adminContract || !adminUuid(organizationId) ||
      typeof value.organizationId !== 'string' || value.organizationId.toLowerCase() !== organizationId.toLowerCase() ||
      !Array.isArray(value[key]) || value[key].length > 25 ||
      !(value.nextCursor === null || (key === 'events' ? eventId(value.nextCursor) : adminUuid(value.nextCursor)))) return null;
  const items: T[] = [];
  for (const item of value[key]) { const result = parse(item); if (!result) return null; items.push(result); }
  // A continuation always names the final row actually rendered, never a hidden or caller-controlled row.
  if (value.nextCursor !== null && (items.length !== 25 || value.nextCursor !==
      (key === 'members' ? (items.at(-1) as OrganizationMember).personId : (items.at(-1) as OrganizationInvitation | OrganizationEvent).id))) return null;
  return { organizationId: value.organizationId, items, nextCursor: value.nextCursor };
}

export function parseOrganizationMembers(value: unknown, organizationId: string, source?: unknown, after?: unknown) {
  const filters = parseOrganizationMemberFilters(source);
  if (!filters || (after !== undefined && !adminUuid(after))) return null;
  const parsed = page<OrganizationMember>(value, organizationId, 'members', item => {
    if (!record(item) || !adminUuid(item.personId) || !personStatus(item.personStatus) ||
        !(item.role === 'owner' || item.role === 'administrator' || item.role === 'member') ||
        !(item.membershipStatus === 'active' || item.membershipStatus === 'left' || item.membershipStatus === 'removed') ||
        !date(item.joinedAt) || !nullableDate(item.endedAt)) return null;
    return { personId: item.personId, personStatus: item.personStatus, role: item.role, membershipStatus: item.membershipStatus,
      joinedAt: item.joinedAt, endedAt: item.endedAt };
  });
  if (!parsed) return null;
  // Rows come in the order of names, so only a repeated row can be checked here.
  const seen = new Set(typeof after === 'string' ? [after.toLowerCase()] : []);
  for (const item of parsed.items) {
    if (item.personId !== item.personId.toLowerCase() || seen.has(item.personId) ||
        (filters.membershipStatus !== undefined && item.membershipStatus !== filters.membershipStatus) ||
        (filters.role !== undefined && item.role !== filters.role) ||
        (filters.personIdPrefix !== undefined && !item.personId.startsWith(filters.personIdPrefix))) return null;
    seen.add(item.personId);
  }
  return parsed;
}
export function parseOrganizationInvitations(value: unknown, organizationId: string) {
  return page<OrganizationInvitation>(value, organizationId, 'invitations', item => {
    if (!record(item) || !adminUuid(item.id) || !adminUuid(item.personId) || !adminUuid(item.invitedByPersonId) ||
        !(item.role === 'administrator' || item.role === 'member') ||
        !(item.status === 'pending' || item.status === 'accepted' || item.status === 'declined' || item.status === 'revoked') ||
        !date(item.expiresAt) || !date(item.createdAt) || !nullableDate(item.decidedAt) || typeof item.pendingExpired !== 'boolean' ||
        (item.status !== 'pending' && item.pendingExpired)) return null;
    return { id: item.id, personId: item.personId, invitedByPersonId: item.invitedByPersonId, role: item.role, status: item.status,
      expiresAt: item.expiresAt, createdAt: item.createdAt, decidedAt: item.decidedAt, pendingExpired: item.pendingExpired };
  });
}
export function parseOrganizationEvents(value: unknown, organizationId: string) {
  return page<OrganizationEvent>(value, organizationId, 'events', item => {
    if (!record(item) || !eventId(item.id) || !adminUuid(item.actorPersonId) || !(item.targetPersonId === null || adminUuid(item.targetPersonId)) ||
        typeof item.action !== 'string' || !/^[a-z]+(\.[a-z_]+)+$/.test(item.action) || !date(item.occurredAt)) return null;
    return { id: item.id, actorPersonId: item.actorPersonId, targetPersonId: item.targetPersonId,
      // A newer API may record actions this page has no words for. The rest of the history still shows.
      action: Object.hasOwn(organizationEventLabels, item.action) ? item.action as OrganizationEvent['action'] : 'organization.event', occurredAt: item.occurredAt };
  });
}

export function organizationSection(value: unknown): OrganizationSection | null {
  return value === undefined ? 'members' : value === 'members' || value === 'invitations' || value === 'events' ? value : null;
}
export function organizationDetailPath(id: unknown): string | null {
  return adminUuid(id) ? `/v1/admin/organizations/${id.toLowerCase()}` : null;
}
export function organizationInspectionPath(id: unknown, section: unknown, after?: unknown, source?: unknown): string | null {
  const base = organizationDetailPath(id);
  const selected = organizationSection(section);
  const filters = parseOrganizationMemberFilters(source);
  if (!base || !selected || !filters || (selected !== 'members' && source !== undefined) ||
      (after !== undefined && !(selected === 'events' ? eventId(after) : adminUuid(after)))) return null;
  const query = new URLSearchParams(filters);
  if (typeof after === 'string') query.set('after', after.toLowerCase());
  return `${base}/${selected}${query.size ? `?${query}` : ''}`;
}
export function organizationInspectionHref(id: unknown, section: unknown, after?: unknown, filters?: unknown): string | null {
  const path = organizationInspectionPath(id, section, after, filters);
  const selected = organizationSection(section);
  if (!path || !selected || !adminUuid(id)) return null;
  const query = new URLSearchParams({ section: selected, ...Object.fromEntries(new URLSearchParams(path.split('?')[1])) });
  return `/admin/organizations/${id.toLowerCase()}?${query}`;
}
