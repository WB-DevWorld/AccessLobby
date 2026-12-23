import { actionFailurePage } from './action-failure';
import type { CurrentIdentityResult } from './current-identity-model';
import { loadOrganizationInvitations, workspaceHref, workspacePath, workspaceUuid } from './organization-workspace';

const headers = { 'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const knownErrors = new Set(['invalid_invitation', 'invalid_inviter_name', 'person_not_found', 'already_a_member', 'invitation_pending',
  'invitation_not_found', 'membership_permission_denied', 'organization_not_found', 'cannot_invite_self']);
type Dependencies = { getIdentity: () => Promise<CurrentIdentityResult>;
  api: (path: string, init?: { method?: string; body?: object }) => Promise<Response> };

export async function readInvitationForm(request: Request, limit = 4096): Promise<URLSearchParams | null> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' || !request.body) return null;
  const reader = request.body.getReader(), parts: Uint8Array[] = []; let size = 0;
  try {
    while (true) { const next = await reader.read(); if (next.done) break; size += next.value.byteLength;
      if (size > limit) { await reader.cancel(); return null; } parts.push(next.value); }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
    return new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { return null; } finally { reader.releaseLock(); }
}

/** Replacement is a deliberate manager action over an exact current outbox
 * record. Existing invitation creation still decides authority and duplicates. */
export async function handleOrganizationInvitationAction(request: Request, expectedOrigin: string,
  sourceId: unknown, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  const path = workspacePath(sourceId);
  if (!path || !workspaceUuid(sourceId)) return error('Organization unavailable', 404);
  const id = sourceId.toLowerCase();
  const redirect = (href: string) => new Response(null, { status: 303,
    headers: { ...headers, location: new URL(href, expectedOrigin).href } });
  const login = () => redirect(`/auth/login?${new URLSearchParams({ returnTo: path })}`);
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') return login();
  if (identity.state === 'restricted') return error('Current organization access required', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active' || !workspaceUuid(identity.person.id)) return error('Account unavailable', 503);
  const form = await readInvitationForm(request), intent = form?.get('intent');
  const fields: Record<string, string[]> = { create: ['intent', 'personId', 'role'],
    replace: ['intent', 'invitationId', 'personId', 'role', 'confirmReplacement'], revoke: ['intent', 'invitationId'] };
  if (!form || !intent || !Object.hasOwn(fields, intent) || [...form.keys()].some(key => !fields[intent]!.includes(key) && !(intent === 'create' && key === 'inviterName')) || form.getAll('inviterName').length > 1 ||
      fields[intent]!.some(key => form.getAll(key).length !== 1)) return error('Invalid invitation action', 400);
  const target = form.get('personId')?.trim().toLowerCase() ?? '', role = form.get('role'),
    invitationId = form.get('invitationId')?.trim().toLowerCase() ?? '';
  if (intent !== 'revoke' && (!workspaceUuid(target) || role !== 'member' && role !== 'administrator') ||
      intent !== 'create' && !workspaceUuid(invitationId) || intent === 'replace' && form.get('confirmReplacement') !== 'yes') {
    return error('Confirm the invitation action', 400);
  }
  const inviterName = form.get('inviterName')?.trim();
  const destination = (code?: string, recordId?: string) => {
    const href = workspaceHref(id, 'invitations', recordId ? { invitationId: recordId } :
      target ? { personIdPrefix: target, status: 'pending' } : {})!;
    return redirect(href + (code ? `&error=${encodeURIComponent(code)}` : ''));
  };
  if (intent === 'replace') {
    const source = await loadOrganizationInvitations(id, identity.person.id, { invitationId }, path => dependencies.api(path));
    if (source.state === 'signed-out') return login();
    if (source.state === 'forbidden') return error('Current organization access required', 403);
    if (source.state !== 'ready') return destination('action_unconfirmed', invitationId);
    const item = source.data.invitations[0];
    if (!item || !item.canReplace || item.personId !== target || item.role !== role) return destination('replacement_unavailable', invitationId);
  }
  try {
    const response = await dependencies.api(`/v1/organizations/${id}/invitations${intent === 'revoke' ? '/' + invitationId : ''}`,
      intent === 'revoke' ? { method: 'DELETE' } : { method: 'POST', body: { personId: target, role, ...(inviterName ? { inviterName } : {}) } });
    if (response.status === 401) return login();
    const value: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      if (record(value) && typeof value.error === 'string' && knownErrors.has(value.error)) return destination(value.error,
        intent === 'revoke' ? invitationId : undefined);
      if (response.status === 403) return error('Current organization access required', 403);
      return destination('action_unconfirmed', intent === 'revoke' ? invitationId : undefined);
    }
    if (intent === 'revoke') return response.status === 200 && record(value) && value.revoked === true
      ? destination(undefined, invitationId) : destination('action_unconfirmed', invitationId);
    if (![200, 201].includes(response.status) || !record(value) || !workspaceUuid(value.id) || value.organizationId !== id ||
        value.personId !== target || value.role !== role) return destination('action_unconfirmed');
    // The next GET displays the stored invitation. Query text never claims a mutation succeeded.
    return destination(undefined, value.id.toLowerCase());
  } catch { return destination('action_unconfirmed', intent === 'revoke' ? invitationId : undefined); }
}
