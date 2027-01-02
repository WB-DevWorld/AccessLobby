import { actionFailurePage } from './action-failure';
import { actionNotSavedRedirect } from './auth-return';
import type { CurrentIdentityResult } from './current-identity-model';
import { readInvitationForm } from './organization-invitation-action';
import { departuresPath } from './organization-departures';
import { workspaceHref, workspacePath, workspaceUuid, type OrganizationRole } from './organization-workspace';

/** MBR-001: see what removing people or changing their role does, then confirm. */
export const memberChangeLimit = 25;
export type MemberChange = 'remove' | OrganizationRole;
export type MemberChangeBlock = 'not_a_member' | 'permission' | 'last_owner' | 'no_change' | 'person_unavailable' | 'yourself' |
  'managers_required' | 'earlier_owner';
export type MemberChangePerson = { personId: string; role: OrganizationRole | null; joinedAt: string | null; blocked: MemberChangeBlock | null;
  invitationsWithdrawn: number; stopsManagingApps: boolean; unitsLeft: string[]; entryEnds: string[]; companyAccess: { application: string; permission: string }[] };
export type MemberChangePreview = { viewerRole: OrganizationRole; change: MemberChange; people: MemberChangePerson[];
  organizationApps: { total: number; names: string[] };
  /** OWN-004: when you may leave without a replacement, because you announced it. */
  leavesFrom: string | null;
  /** OWN-006: after this change one owner is left, and the organization gets a date for naming another. */
  oneOwnerLeft: boolean };

export const memberChangeLabels: Record<MemberChange, string> = { remove: 'Remove from the organization', member: 'Make member',
  administrator: 'Make administrator', owner: 'Make owner' };
export const memberChangeBlocks: Record<MemberChangeBlock, string> = {
  not_a_member: 'Not a member now.', permission: 'Your role cannot make this change.', yourself: 'You cannot include yourself in a group change.',
  last_owner: 'The organization would have no owner. Make someone else an owner first.', no_change: 'Already has this role.',
  person_unavailable: 'This account is suspended, so its role cannot change. You can remove it.',
  managers_required: 'Your organization would have too few people who can manage it. From three people on, it needs an owner and at least two administrators.',
  earlier_owner: 'This owner came back after a request for a new owner and can still undo it, so nobody else can change their role yet.',
};
/** ASSIGN-001 capabilities in words. A code this release does not know is shown as it is. */
export const capabilityLabels: Record<string, string> = { finance: 'Finance', 'sales.read': 'See sales', 'project.read': 'See projects',
  'studio.read': 'View the studio', 'studio.write': 'Edit in the studio', 'studio.publish': 'Publish from the studio' };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const role = (v: unknown): v is OrganizationRole => v === 'owner' || v === 'administrator' || v === 'member';
const change = (v: unknown): v is MemberChange => v === 'remove' || role(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
const contract = 'accesslobby.organization-member-changes.v0.1';

/** Page query `?change=remove&person=<id>&person=<id>`. `none` when nobody was ticked. */
export function memberChangeQuery(value: Record<string, string | string[] | undefined>): { change: MemberChange; people: string[] } | 'none' | null {
  if (Object.keys(value).some(key => key !== 'change' && key !== 'person') || !change(value.change)) return null;
  const people = [value.person ?? []].flat().map(id => id.toLowerCase());
  if (!people.length) return 'none';
  return people.length <= memberChangeLimit && people.every(workspaceUuid) && new Set(people).size === people.length ? { change: value.change, people } : null;
}
export function memberChangeHref(organizationId: string, value: { change: MemberChange; people: string[] }): string {
  return `${workspacePath(organizationId)}/members/change?${new URLSearchParams([['change', value.change], ...value.people.map(id => ['person', id])])}`;
}

/** Only a complete answer about exactly the people asked for is shown. */
export function parseMemberChangePreview(value: unknown, organizationId: string, asked: { change: MemberChange; people: string[] }): MemberChangePreview | null {
  if (!record(value) || value.contract !== contract || value.organizationId !== organizationId || !role(value.viewerRole) || value.change !== asked.change ||
      !Array.isArray(value.people) || value.people.length !== asked.people.length || !record(value.organizationApps) ||
      !count(value.organizationApps.total) || !Array.isArray(value.organizationApps.names) || !value.organizationApps.names.every(text) ||
      !(value.leavesFrom === undefined || typeof value.leavesFrom === 'string' && Number.isFinite(Date.parse(value.leavesFrom))) ||
      !(value.oneOwnerLeft === undefined || value.oneOwnerLeft === true)) return null;
  const people: MemberChangePerson[] = [];
  for (const [index, item] of value.people.entries()) {
    if (!record(item) || item.personId !== asked.people[index] || !(item.role === null || role(item.role)) ||
        !(item.joinedAt === null || typeof item.joinedAt === 'string' && Number.isFinite(Date.parse(item.joinedAt))) ||
        !(item.blocked === null || typeof item.blocked === 'string' && Object.hasOwn(memberChangeBlocks, item.blocked)) ||
        item.blocked === null && item.role === null || !count(item.invitationsWithdrawn) || typeof item.stopsManagingApps !== 'boolean' ||
        !Array.isArray(item.unitsLeft) || !item.unitsLeft.every(text) || !Array.isArray(item.entryEnds) || !item.entryEnds.every(text) || !Array.isArray(item.companyAccess) || !item.companyAccess.every(entry => record(entry) && text(entry.application) && text(entry.permission))) return null;
    people.push({ personId: asked.people[index]!, role: item.role, joinedAt: item.joinedAt, blocked: item.blocked as MemberChangeBlock | null,
      invitationsWithdrawn: item.invitationsWithdrawn, stopsManagingApps: item.stopsManagingApps, unitsLeft: item.unitsLeft, entryEnds: item.entryEnds,
      companyAccess: item.companyAccess.map(entry => ({ application: entry.application as string, permission: entry.permission as string })) });
  }
  return { viewerRole: value.viewerRole, change: asked.change, people, organizationApps: { total: value.organizationApps.total, names: value.organizationApps.names },
    leavesFrom: value.leavesFrom as string | undefined ?? null, oneOwnerLeft: value.oneOwnerLeft === true };
}

export async function loadMemberChangePreview(organizationId: string, asked: { change: MemberChange; people: string[] },
  api: (path: string) => Promise<Response>): Promise<{ state: 'ready'; data: MemberChangePreview } | { state: 'signed-out' | 'unavailable' | 'not-allowed' }> {
  try {
    const query = new URLSearchParams([['change', asked.change], ...asked.people.map(id => ['person', id])]);
    const response = await api(`/v1/organizations/${organizationId}/member-changes?${query}`);
    if (response.status === 401) return { state: 'signed-out' };
    if (response.status === 403 || response.status === 404) return { state: 'not-allowed' };
    const data = response.status === 200 ? parseMemberChangePreview(await response.json(), organizationId, asked) : null;
    return data ? { state: 'ready', data } : { state: 'unavailable' };
  } catch { return { state: 'unavailable' }; }
}

const headers = { 'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' };
const error = (message: string, status: number) => actionFailurePage(message, status, headers);
const knownErrors = new Set(['last_owner', 'managers_required', 'earlier_owner_protected', 'stale_member_role', 'member_change_blocked', 'membership_permission_denied', 'member_not_found', 'organization_not_found']);
type Dependencies = { getIdentity: () => Promise<CurrentIdentityResult>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };

/** Native confirm form. Each `person` value is `<id>:<role the page showed>`. */
export async function handleMemberChangeAction(request: Request, expectedOrigin: string, sourceId: unknown, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  const path = workspacePath(sourceId);
  if (!path || !workspaceUuid(sourceId)) return error('Organization unavailable', 404);
  const id = sourceId.toLowerCase();
  const redirect = (href: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(href, expectedOrigin).href } });
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') return actionNotSavedRedirect(path, expectedOrigin);
  if (identity.state === 'restricted') return error('Current organization access required', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active') return error('Account unavailable', 503);
  const form = await readInvitationForm(request), wanted = form?.get('change');
  if (!form || [...form.keys()].some(key => key !== 'change' && key !== 'person') || form.getAll('change').length !== 1 || !change(wanted)) return error('Invalid member change', 400);
  const people = form.getAll('person').map(value => { const [personId, expectedRole] = value.split(':'); return { personId: personId!.toLowerCase(), expectedRole }; });
  if (!people.length || people.length > memberChangeLimit || !people.every(item => workspaceUuid(item.personId) && role(item.expectedRole))) return error('Invalid member change', 400);
  const members = workspaceHref(id, 'members')!, leaving = wanted === 'remove' && people.length === 1 && people[0]!.personId === identity.person.id.toLowerCase();
  const failure = (code: string) => redirect(`${leaving ? `${path}?` : `${members}&`}error=${code}`);
  try {
    const response = await dependencies.api(`/v1/organizations/${id}/member-changes`, { method: 'POST', body: { change: wanted, people } });
    if (response.status === 401) return actionNotSavedRedirect(path, expectedOrigin);
    const value: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      if (record(value) && typeof value.error === 'string' && knownErrors.has(value.error)) return failure(value.error);
      return response.status === 403 ? error('Current organization access required', 403) : failure('action_unconfirmed');
    }
    if (!record(value) || value.contract !== contract || value.organizationId !== id || value.change !== wanted || !Array.isArray(value.results) ||
        value.results.length !== people.length || !value.results.every((item, index) => record(item) && item.personId === people[index]!.personId &&
          (item.status === 'changed' || item.status === 'not_changed'))) return failure('action_unconfirmed');
    const changed = value.results.filter(item => (item as { status: string }).status === 'changed').length;
    if (leaving) return changed ? redirect('/contexts?notice=leave') : failure('action_unconfirmed');
    if (changed < people.length) return redirect(`${members}&error=${changed ? 'members_partly_changed' : 'action_unconfirmed'}`);
    // LEAVE-001: a removal ends on the page that says, for each app, whether it is closed.
    if (wanted === 'remove') return redirect(departuresPath(id, { ...(people.length === 1 ? { person: people[0]!.personId } : {}), notice: 'removed' }));
    return redirect(`${members}&notice=${people.length > 1 ? 'members_role' : 'role'}`);
  } catch { return failure('action_unconfirmed'); }
}
