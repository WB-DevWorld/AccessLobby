import { actionFailurePage } from './action-failure';
import type { CurrentIdentityResult } from './current-identity-model';
import { emailInvitationsHref } from './email-invitations';
import { emailList, emailListLimit } from './email-list';
import { readInvitationForm } from './organization-invitation-action';
import { workspacePath, workspaceUuid } from './organization-workspace';

const headers = { 'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const knownErrors = new Set(['invalid_email_invitation', 'invalid_inviter_name', 'invalid_email_invitation_list', 'email_invitation_pending', 'pending_invitation_limit', 'daily_invitation_limit',
  'cannot_invite_self', 'invitation_not_found', 'membership_permission_denied', 'organization_not_found']);
const fields: Record<string, string[]> = { create: ['intent', 'email', 'role'], 'create-many': ['intent', 'emails', 'role'], revoke: ['intent', 'invitationId'] };
type Dependencies = { getIdentity: () => Promise<CurrentIdentityResult>;
  api: (path: string, init: { method: string; body?: object }) => Promise<Response> };

/** Native same-origin form for inviting by email or withdrawing. The next page
 * shows the stored invitation; the address never appears in a URL. */
export async function handleEmailInvitationAction(request: Request, expectedOrigin: string, sourceId: unknown,
  dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  const path = workspacePath(sourceId);
  if (!path || !workspaceUuid(sourceId)) return error('Organization unavailable', 404);
  const id = sourceId.toLowerCase();
  const redirect = (href: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(href, expectedOrigin).href } });
  const login = () => redirect(`/auth/login?${new URLSearchParams({ returnTo: path })}`);
  const back = (code?: string) => redirect(emailInvitationsHref(id) + (code ? `&error=${code}` : ''));
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') return login();
  if (identity.state === 'restricted') return error('Current organization access required', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active') return error('Account unavailable', 503);
  const form = await readInvitationForm(request, 50_000), intent = form?.get('intent') ?? '';
  if (!form || !Object.hasOwn(fields, intent) || [...form.keys()].some(key => !fields[intent]!.includes(key) && !(intent !== 'revoke' && key === 'inviterName')) || form.getAll('inviterName').length > 1 ||
      fields[intent]!.some(key => form.getAll(key).length !== 1)) return error('Invalid invitation action', 400);
  const target = form.get('invitationId') ?? '', email = form.get('email')?.trim() ?? '', role = form.get('role'),
    inviterName = form.get('inviterName')?.trim();
  if (intent === 'revoke' ? !workspaceUuid(target) : role !== 'member' && role !== 'administrator') return error('Invalid invitation action', 400);
  if (intent === 'create' && (!email || email.length > 254)) return back('invalid_email_invitation');
  const list = emailList(form.get('emails') ?? '');
  if (intent === 'create-many' && (list.invalid.length || !list.emails.length || list.emails.length > emailListLimit)) return back('invalid_email_invitation_list');
  try {
    const base = `/v1/organizations/${id}/email-invitations`;
    const response = await dependencies.api(intent === 'revoke' ? `${base}/${target.toLowerCase()}` : intent === 'create-many' ? `${base}/batch` : base,
      intent === 'revoke' ? { method: 'DELETE' } : { method: 'POST', body: { ...(intent === 'create-many' ? { emails: list.emails } : { email }), role, ...(inviterName ? { inviterName } : {}) } });
    if (response.status === 401) return login();
    if (response.ok && intent === 'create-many') {
      const reply = await response.json().catch(() => null) as Record<string, unknown> | null;
      if (reply?.contract !== 'accesslobby.organization-email-invitation-batch.v0.1' || reply.organizationId !== id ||
          typeof reply.created !== 'number' || typeof reply.alreadyWaiting !== 'number') return back('action_unconfirmed');
      // Codes only: the list on the next page shows what is stored.
      return redirect(`${emailInvitationsHref(id)}&notice=${!reply.created ? 'invited_none' : reply.alreadyWaiting || reply.leftOutYourself ? 'invited_some' : 'invited_all'}`);
    }
    const value = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (response.ok && intent === 'revoke' && value?.revoked === true) return redirect(`${emailInvitationsHref(id)}&notice=email_withdrawn`);
    if (response.ok) return back(intent !== 'revoke' && workspaceUuid(value?.id) && value?.organizationId === id
      ? undefined : 'action_unconfirmed');
    if (typeof value?.error === 'string' && knownErrors.has(value.error)) return back(value.error);
    if (response.status === 403) return error('Current organization access required', 403);
    if (response.status === 429) return back('too_many_changes');
  } catch { /* The stored list is the authority after an uncertain response. */ }
  return back('action_unconfirmed');
}
