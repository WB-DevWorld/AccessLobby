import { actionFailurePage } from './action-failure';
import { actionNotSavedRedirect } from './auth-return';
import type { CurrentIdentityResult } from './current-identity-model';
import { readInvitationForm } from './organization-invitation-action';
import { workspacePath, workspaceUuid, type OrganizationContact, type OrganizationContactKind } from './organization-workspace';

/** ORG-002: what each contact is for, in the order shown. */
export const organizationContactKinds: { kind: OrganizationContactKind; label: string; hint: string }[] = [
  { kind: 'billing', label: 'Billing', hint: 'Questions about payments and invoices.' },
  { kind: 'technical', label: 'Technical', hint: 'Problems with apps this organization connected.' },
  { kind: 'security', label: 'Security', hint: 'Urgent safety problems, such as a misused account.' },
];
export const contactLabel = (contact: Pick<OrganizationContact, 'name' | 'email'>) => contact.name ? `${contact.name}, ${contact.email}` : contact.email;

const headers = { 'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' };
const error = (text: string, status: number) => actionFailurePage(text, status, headers);
const knownErrors = new Set(['invalid_organization_contact', 'stale_organization_contact', 'membership_permission_denied', 'organization_not_found']);
type Dependencies = { getIdentity: () => Promise<CurrentIdentityResult>;
  api: (path: string, init: { method: string; body: object }) => Promise<Response> };

/** Native same-origin form for one contact. The next page shows the stored
 * contacts; a name or address never appears in a page address. */
export async function handleOrganizationContactAction(request: Request, expectedOrigin: string, sourceId: unknown, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  const path = workspacePath(sourceId);
  if (!path || !workspaceUuid(sourceId)) return error('Organization unavailable', 404);
  const id = sourceId.toLowerCase();
  const back = (query: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(`${path}?section=settings&${query}`, expectedOrigin).href } });
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') return actionNotSavedRedirect(path, expectedOrigin);
  if (identity.state === 'restricted') return error('Current organization access required', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active') return error('Account unavailable', 503);
  const form = await readInvitationForm(request), fields = ['intent', 'kind', 'name', 'email', 'expectedName', 'expectedEmail'];
  if (!form || fields.some(key => form.getAll(key).length !== 1) || [...form.keys()].some(key => !fields.includes(key))) return error('Invalid contact form', 400);
  const field = (key: string) => form.get(key)!.trim(), intent = field('intent'), kind = field('kind');
  if ((intent !== 'save' && intent !== 'remove') || !organizationContactKinds.some(item => item.kind === kind)) return error('Invalid contact form', 400);
  if (intent === 'save' && !field('email')) return back('error=invalid_organization_contact');
  const value = (name: string, email: string) => email ? { name: name || null, email } : null;
  const contact = intent === 'remove' ? null : value(field('name'), field('email'));
  try {
    const response = await dependencies.api(`/v1/organizations/${id}/contacts/${kind}`,
      { method: 'PUT', body: { contact, expected: value(field('expectedName'), field('expectedEmail')) } });
    if (response.status === 401) return actionNotSavedRedirect(path, expectedOrigin);
    const reply = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (response.ok && reply?.contract === 'accesslobby.organization-contacts.v0.1' && reply.organizationId === id && reply.kind === kind &&
        (reply.contact === null) === (contact === null)) return back(`notice=${contact ? 'contact' : 'contact_removed'}`);
    if (typeof reply?.error === 'string' && knownErrors.has(reply.error)) return back(`error=${reply.error}`);
    if (response.status === 403) return error('Current organization access required', 403);
  } catch { /* The stored contacts are the authority after an uncertain response. */ }
  return back('error=action_unconfirmed');
}
