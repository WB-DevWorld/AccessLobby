import { parseSecondPerson, type SecondPerson } from './operator-approvals';
import { adminUuid, validOperatorRole, type OperatorRole } from './admin-model';

export const personRolesContract = 'accesslobby.person-roles.v0.1';
export const roleEffects = ['grant', 'revoke', 'change_end', 'none'] as const;
export type RoleEffect = typeof roleEffects[number];
export type RolePreview = { operation: 'grant' | 'revoke'; role: OperatorRole; lastDay: string | null; effect: RoleEffect;
  expiresAt: string | null; otherHolders: number; refusal: string | null; state: string; secondPerson: SecondPerson | null };
export type PersonRoles = { personId: string; personStatus: 'active' | 'suspended'; self: boolean;
  roles: { role: OperatorRole; grantedAt: string; expiresAt: string | null; grantReference: string }[]; preview: RolePreview | null };

/** What people see for each role: its name, what it allows, and the job that stops when nobody holds it. */
export const roleCopy: Record<OperatorRole, { name: string; allows: string[]; job: string }> = {
  support_reader: { name: 'Support reader', job: 'look things up in this role',
    allows: ['Read every operator console page', 'Change nothing'] },
  application_reviewer: { name: 'App reviewer', job: 'approve or reject app requests',
    allows: ['Read every operator console page', 'Approve or reject app requests'] },
  identity_operator: { name: 'Identity operator', job: 'suspend people or decide account deletions',
    allows: ['Read every operator console page', 'Suspend people and turn them back on', 'End a person’s app sessions', 'Decide account deletion requests'] },
  application_operator: { name: 'App operator', job: 'activate or suspend apps',
    allows: ['Read every operator console page', 'Activate and suspend apps', 'Change app links, logos and the legal links', 'Open and close sign-up for AccessLobby and for any app'] },
  platform_admin: { name: 'Platform administrator', job: 'manage roles as an administrator',
    allows: ['Read every operator console page', 'Grant and remove the four working roles', 'Open and close sign-up for AccessLobby and for any app'] },
  platform_owner: { name: 'Platform owner', job: 'manage administrators and owners',
    allows: ['Read every operator console page', 'Grant and remove every role, including administrator and owner', 'Open and close sign-up for AccessLobby and for any app'] },
};
export const roleName = (role: OperatorRole) => roleCopy[role].name;

const date = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
export const validLastDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
export const validRoleState = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
/** A role stops at midnight UTC, so its last working day is the one before. */
export const lastDayOf = (expiresAt: string) => new Date(Date.parse(expiresAt) - 1).toISOString().slice(0, 10);

export type RoleQuery = { operation: 'grant' | 'revoke'; role: OperatorRole; lastDay: string | null };
/** The change described by the page address: null when none is, false when it is not one we can preview. */
export function parseRoleQuery(query: Record<string, string | string[] | undefined>): RoleQuery | null | false {
  const { operation, role, lastDay } = query;
  if (operation === undefined && role === undefined && lastDay === undefined) return null;
  if ((operation !== 'grant' && operation !== 'revoke') || !validOperatorRole(role)) return false;
  const day = lastDay === undefined || lastDay === '' ? null : lastDay;
  if (day !== null && (operation === 'revoke' || !validLastDay(day))) return false;
  return { operation, role, lastDay: day as string | null };
}
export function personRolesPath(personId: string, change: RoleQuery | null, web = false, notice?: string) {
  const params = new URLSearchParams();
  if (notice) params.set('notice', notice);
  if (change) {
    params.set('operation', change.operation); params.set('role', change.role);
    if (change.lastDay) params.set('lastDay', change.lastDay);
  }
  return `${web ? '' : '/v1'}/admin/people/${personId}/roles${params.size ? `?${params}` : ''}`;
}

export function parsePersonRoles(value: unknown): PersonRoles | null {
  const v = value as (PersonRoles & { contract?: unknown }) | null;
  if (!v || typeof v !== 'object' || v.contract !== personRolesContract || !adminUuid(v.personId) || !['active', 'suspended'].includes(v.personStatus) ||
      typeof v.self !== 'boolean' || !Array.isArray(v.roles) || new Set(v.roles.map(item => item?.role)).size !== v.roles.length) return null;
  for (const item of v.roles) {
    if (!item || !validOperatorRole(item.role) || !date(item.grantedAt) || !(item.expiresAt === null || date(item.expiresAt)) ||
        typeof item.grantReference !== 'string' || item.grantReference.length > 120) return null;
  }
  const p = v.preview;
  if (p !== null && (typeof p !== 'object' || (p.operation !== 'grant' && p.operation !== 'revoke') || !validOperatorRole(p.role) ||
      !(p.lastDay === null || validLastDay(p.lastDay)) || !roleEffects.includes(p.effect) || !(p.expiresAt === null || date(p.expiresAt)) ||
      !Number.isSafeInteger(p.otherHolders) || p.otherHolders < 0 || !(p.refusal === null || typeof p.refusal === 'string') || !validRoleState(p.state))) return null;
  const secondPerson = p === null ? null : parseSecondPerson(p.secondPerson);
  if (secondPerson === undefined) return null;
  return { personId: v.personId, personStatus: v.personStatus, self: v.self, roles: v.roles, preview: p && { ...p, secondPerson } };
}

/** Consequences the person confirming should know about, beyond the change itself. */
export function roleConsequences(preview: RolePreview): string[] {
  const { role, effect } = preview, stops = effect === 'revoke' || preview.expiresAt !== null, notes: string[] = [];
  if (effect === 'none') return notes;
  notes.push(effect === 'revoke' ? 'It stops working on their next request.' : effect === 'grant' ? 'It works from their next request.' :
    'They keep the role without a break; only the end date changes.');
  if (stops && preview.otherHolders === 0) notes.push(`Nobody else holds this role. Once it ends, nobody can ${roleCopy[role].job} until it is granted again.`);
  if (stops && role === 'application_reviewer') notes.push('When it ends, apps this person approved that are not active yet need a new review.');
  if (stops && role === 'application_operator') notes.push('When it ends, activations this person asked for that have not finished will not go through.');
  if (effect === 'grant' && role === 'platform_owner') notes.push('An owner role never ends by itself. This person will be able to remove other owners, including you.');
  return notes;
}
