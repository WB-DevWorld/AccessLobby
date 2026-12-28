import { actionFailurePage } from './action-failure';
import { parseAccountContexts } from './account-landing';
import { actionNotSavedRedirect } from './auth-return';
import type { CurrentIdentityResult } from './current-identity-model';

const uuid = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const headers = { 'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const redirect = (path: string, origin: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(path, origin).href } });
const knownErrors = new Set(['invalid_organization_name', 'invalid_inviter_name', 'invalid_invitation', 'person_not_found', 'already_a_member',
  'invitation_pending', 'invitation_not_found', 'membership_permission_denied', 'member_not_found', 'last_owner', 'managers_required', 'earlier_owner_protected',
  'organization_not_found', 'invalid_role', 'stale_member_role', 'cannot_invite_self']);
type Dependencies = { getIdentity: () => Promise<CurrentIdentityResult>;
  api: (path: string, init?: { method?: string; body?: object }) => Promise<Response>;
  select: (personId: string, organizationId: string) => Promise<Response> };

async function formBody(request: Request): Promise<URLSearchParams | null> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' || !request.body) return null;
  const reader = request.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) { const part = await reader.read(); if (part.done) break; size += part.value.byteLength;
      if (size > 4096) { await reader.cancel(); return null; } chunks.push(part.value); }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { return null; } finally { reader.releaseLock(); }
}

/** Native forms use exact fields and fixed destinations. An uncertain reply is
 * followed by a current read; it never becomes proof that membership changed. */
export async function handleContextAction(request: Request, expectedOrigin: string, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') {
    // Read only the bounded form to name the originating page; nothing is applied.
    const ended = await formBody(request), organization = ended?.getAll('organizationId');
    return actionNotSavedRedirect(organization?.length === 1 && uuid(organization[0]) ? `/organizations/${organization[0]!.toLowerCase()}` : '/contexts', expectedOrigin);
  }
  if (identity.state === 'restricted') return error('Current account access required', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active' || !uuid(identity.person.id)) return error('Account unavailable', 503);
  const form = await formBody(request);
  if (!form || [...new Set(form.keys())].some(key => form.getAll(key).length !== 1)) return error('Invalid account action', 400);
  const field = (key: string) => form.get(key)?.trim() ?? '';
  const intent = field('intent'), orgId = field('organizationId').toLowerCase(), personId = field('personId').toLowerCase(),
    invitationId = field('invitationId').toLowerCase(), role = field('role'), expectedRole = field('expectedRole');
  const fields: Record<string, string[]> = { select: ['intent', 'organizationId'], create: ['intent', 'name'],
    invite: ['intent', 'organizationId', 'personId', 'role'], accept: ['intent', 'invitationId'], decline: ['intent', 'invitationId'],
    revoke: ['intent', 'organizationId', 'invitationId'], role: ['intent', 'organizationId', 'personId', 'role'],
    remove: ['intent', 'organizationId', 'personId'], leave: ['intent', 'organizationId', 'personId'] };
  // The role the page showed. Optional, so a page opened before this field existed still works.
  if (!Object.hasOwn(fields, intent) || [...form.keys()].some(key => !fields[intent]!.includes(key) && !(intent === 'role' && key === 'expectedRole') && !(intent === 'invite' && key === 'inviterName')) ||
      fields[intent]!.some(key => (intent !== 'select' || key !== 'organizationId') && !form.has(key))) return error('Invalid account action', 400);
  const detail = uuid(orgId) ? `/organizations/${orgId}` : '/contexts';
  const failure = (code: string) => redirect(`${detail}?error=${encodeURIComponent(code)}`, expectedOrigin);
  if (intent === 'select') {
    if (orgId && !uuid(orgId)) return error('Invalid account action', 400);
    try {
      const result = await dependencies.api('/v1/contexts');
      if (result.status === 401) return actionNotSavedRedirect('/contexts', expectedOrigin);
      if (result.status === 403) return error('Current account access required', 403);
      const contexts = result.status === 200 ? parseAccountContexts(await result.json(), identity.person.id) : null;
      if (!contexts) return redirect('/contexts?error=identity_unavailable', expectedOrigin);
      if (orgId && !contexts.contexts.some(context => context.type === 'organization' && context.id === orgId)) return error('Invalid account action', 400);
      return await dependencies.select(identity.person.id, orgId);
    } catch { return redirect('/contexts?error=identity_unavailable', expectedOrigin); }
  }
  let path: string, method = 'POST', body: object | undefined;
  const name = field('name');
  switch (intent) {
    case 'create':
      if (name.length < 2 || name.length > 120 || /[\x00-\x1f\x7f]/.test(name)) return error('Invalid organization name', 400);
      path = '/v1/organizations'; body = { name }; break;
    case 'invite':
      if (!uuid(orgId) || !uuid(personId) || !['member', 'administrator'].includes(role)) return error('Invalid account action', 400);
      path = `/v1/organizations/${orgId}/invitations`; body = { personId, role, ...(field('inviterName') ? { inviterName: field('inviterName') } : {}) }; break;
    case 'accept': case 'decline':
      if (!uuid(invitationId)) return error('Invalid account action', 400);
      path = `/v1/invitations/${invitationId}/respond`; body = { decision: intent }; break;
    case 'revoke':
      if (!uuid(orgId) || !uuid(invitationId)) return error('Invalid account action', 400);
      path = `/v1/organizations/${orgId}/invitations/${invitationId}`; method = 'DELETE'; break;
    case 'role':
      if (!uuid(orgId) || !uuid(personId) || !['owner', 'administrator', 'member'].includes(role) ||
          form.has('expectedRole') && !['owner', 'administrator', 'member'].includes(expectedRole)) return error('Invalid account action', 400);
      path = `/v1/organizations/${orgId}/members/${personId}`; method = 'PATCH'; body = { role, ...(expectedRole ? { expectedRole } : {}) }; break;
    case 'remove': case 'leave':
      if (!uuid(orgId) || !uuid(personId) || (intent === 'leave') !== (personId === identity.person.id.toLowerCase())) return error('Invalid account action', 400);
      path = `/v1/organizations/${orgId}/members/${personId}`; method = 'DELETE'; break;
    default: return error('Invalid account action', 400);
  }
  try {
    const result = await dependencies.api(path, { method, ...(body ? { body } : {}) });
    if (result.status === 401) return actionNotSavedRedirect(detail, expectedOrigin);
    const value: unknown = await result.json().catch(() => null);
    if (!result.ok) {
      if (record(value) && typeof value.error === 'string' && knownErrors.has(value.error)) return failure(value.error);
      if (result.status === 403) return error('Current account access required', 403);
      return failure('action_unconfirmed');
    }
    // A queued/partial reply is not a completed membership action. Native
    // POST routes can complete with201; existing adapters also return200.
    if (!(result.status === 200 || method === 'POST' && result.status === 201) || !record(value)) return failure('action_unconfirmed');
    const confirmed = intent === 'create' ? uuid(value.id) && value.name === name && value.role === 'owner' :
      intent === 'invite' ? uuid(value.id) && value.organizationId === orgId && value.personId === personId && value.role === role :
      intent === 'accept' || intent === 'decline' ? uuid(value.organizationId) && value.accepted === (intent === 'accept') :
      intent === 'revoke' ? value.revoked === true : intent === 'role' ? value.personId === personId && value.role === role :
      value.personId === personId && value.status === (intent === 'leave' ? 'left' : 'removed');
    if (!confirmed) return failure('action_unconfirmed');
    const destination = intent === 'create' ? `/organizations/${String(value.id).toLowerCase()}` :
      ['accept', 'decline', 'leave'].includes(intent) ? '/contexts' : detail;
    return redirect(`${destination}?notice=${encodeURIComponent(intent === 'create' ? 'created' : intent)}`, expectedOrigin);
  } catch { return failure('action_unconfirmed'); }
}
