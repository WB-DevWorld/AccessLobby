import { actionFailurePage } from './action-failure';
import { actionNotSavedRedirect } from './auth-return';
import type { CurrentIdentityResult } from './current-identity-model';
import { readInvitationForm } from './organization-invitation-action';
import { workspacePath, workspaceUuid, type MemberListVisibility } from './organization-workspace';

/** NAM-001: names people chose to show to an organization. */
export const memberNamesContract = 'accesslobby.organization-member-names.v0.1' as const;
export type MemberNameOption = { personId: string; name: string };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Enough of the ID to tell apart two people who typed the same name. */
export const shortPersonId = (personId: string) => personId.slice(0, 8);
export const memberLabel = (personId: string, name?: string | null) => name ? `${name}, ID ${shortPersonId(personId)}` : `member with ID ${shortPersonId(personId)}`;
/** "Ama Mensah" gives AM; one word gives its first letter. */
export function initials(name: string): string {
  const words = name.split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word));
  const first = (word?: string) => word?.match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? '';
  return first(words[0]) + (words.length > 1 ? first(words.at(-1)) : '');
}

export function parseMemberNames(value: unknown, organizationId: string): MemberNameOption[] | null {
  if (!record(value) || value.contract !== memberNamesContract || value.organizationId !== organizationId.toLowerCase() || !Array.isArray(value.names) || value.names.length > 500) return null;
  const names: MemberNameOption[] = [];
  for (const item of value.names) {
    if (!record(item) || !workspaceUuid(item.personId) || typeof item.name !== 'string' || !item.name || [...item.name].length > 80) return null;
    names.push({ personId: item.personId.toLowerCase(), name: item.name });
  }
  return names;
}

type Read = (path: string) => Promise<Response>;
/** Names that could not be read are simply missing: the page then shows part of the ID. */
export async function loadMemberNames(organizationId: string, ids: string[] | null, api: Read): Promise<MemberNameOption[]> {
  if (ids && !ids.length) return [];
  const calls = ids ? Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => `?ids=${ids.slice(i * 100, i * 100 + 100).join(',')}`) : [''];
  const answers = await Promise.all(calls.map(async query => {
    try {
      const response = await api(`/v1/organizations/${organizationId}/member-names${query}`);
      return response.ok ? parseMemberNames(await response.json(), organizationId) ?? [] : [];
    } catch { return []; }
  }));
  return answers.flat();
}

/** Collects the IDs one page asks for while it renders, so they are read in one call. */
export function memberNameBatch(organizationId: string, api: Read) {
  const known = new Map<string, Promise<string | null>>();
  let waiting: string[] = [], pending: Promise<Map<string, string>> | null = null;
  return (personId: string) => {
    const found = known.get(personId);
    if (found) return found;
    waiting.push(personId);
    pending ??= new Promise<void>(resolve => setTimeout(resolve, 0)).then(async () => {
      const ids = waiting; waiting = []; pending = null;
      return new Map((await loadMemberNames(organizationId, ids, api)).map(item => [item.personId, item.name]));
    });
    const name = pending.then(names => names.get(personId) ?? null);
    known.set(personId, name);
    return name;
  };
}

const headers = { 'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
type Dependencies = { getIdentity: () => Promise<CurrentIdentityResult>;
  api: (path: string, init: { method: string; body: object }) => Promise<Response> };
const knownErrors = new Set(['invalid_member_name', 'membership_permission_denied', 'organization_not_found']);

/** One same-origin form: the person's own name here, or (owners) who sees the member list. */
export async function handleMemberNameAction(request: Request, expectedOrigin: string, sourceId: unknown, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  const path = workspacePath(sourceId);
  if (!path || !workspaceUuid(sourceId)) return error('Organization unavailable', 404);
  const id = sourceId.toLowerCase();
  // Who sees the list is set on the Settings tab; a person's own name is asked for on People.
  const back = (query: string) => new Response(null, { status: 303, headers: { ...headers,
    location: new URL(`${path}?${intent === 'visibility' ? 'section=settings&' : ''}${query}`, expectedOrigin).href } });
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') return actionNotSavedRedirect(path, expectedOrigin);
  if (identity.state === 'restricted') return error('Current organization access required', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active') return error('Account unavailable', 503);
  const form = await readInvitationForm(request), intent = form?.get('intent');
  const extra = intent === 'save' ? ['name'] : intent === 'visibility' ? ['visibleTo'] : [];
  if (!form || intent !== 'save' && intent !== 'remove' && intent !== 'visibility' || extra.some(key => form.getAll(key).length !== 1) ||
      form.getAll('intent').length !== 1 || [...form.keys()].some(key => !['intent', 'name', 'visibleTo'].includes(key))) return error('Invalid name form', 400);
  const name = intent === 'save' ? form.get('name')!.trim() : null, visibleTo = form.get('visibleTo');
  if (intent === 'save' && !name) return back('error=invalid_member_name');
  if (intent === 'visibility' && visibleTo !== 'everyone' && visibleTo !== 'managers') return error('Invalid name form', 400);
  try {
    const response = await dependencies.api(`/v1/organizations/${id}/${intent === 'visibility' ? 'member-list' : 'my-name'}`,
      { method: 'PUT', body: intent === 'visibility' ? { visibleTo: visibleTo as MemberListVisibility } : { name } });
    if (response.status === 401) return actionNotSavedRedirect(path, expectedOrigin);
    const reply = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (response.ok && reply?.contract === memberNamesContract && reply.organizationId === id) {
      if (intent === 'visibility' && reply.visibleTo === visibleTo) return back('notice=member_list');
      if (intent !== 'visibility' && reply.name === name) return back(`notice=${name ? 'member_name' : 'member_name_removed'}`);
    }
    if (typeof reply?.error === 'string' && knownErrors.has(reply.error)) return back(`error=${reply.error}`);
    if (response.status === 403) return error('Current organization access required', 403);
  } catch { /* The stored name is the authority after an uncertain response. */ }
  return back('error=action_unconfirmed');
}
