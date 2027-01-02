import { cookies } from 'next/headers';
import { identityApi } from '@/lib/current-identity';
import { secureCookie, unseal } from '@/lib/oidc';
import { parseAccountContexts } from '@/lib/account-landing';
import type { OrganizationFacts } from '@/lib/organization-facts';

export type Membership = { type: 'organization'; id: string; name: string; role: 'owner' | 'administrator' | 'member';
  /** OWN-006: for an owner, when the organization is frozen unless it has a second one. Missing when it has. */
  secondOwnerDueAt?: string;
  participation?: { kind: 'guest' | 'supplier'; endsAt: string } } & Partial<OrganizationFacts>;
export type Invitation = { id: string; organizationId: string; organizationName: string; role: 'administrator' | 'member'; expiresAt: string;
  inviterName?: string | null; organization?: OrganizationFacts };
export type Contexts = { person: { id: string }; contexts: ({ type: 'personal' } | Membership)[]; invitations: Invitation[];
  /** ORG-003. Missing in an answer of the release before. */
  suspendedOrganizations?: { id: string; name: string; role: Membership['role']; since: string | null;
    /** OWN-006: not suspended by AccessLobby, but frozen until there is a second owner. */ frozen?: true }[] };
export type OrganizationDetail = { id: string; name: string; role: Membership['role'];
  members: { personId: string; role: Membership['role'] }[];
  invitations: { id: string; personId: string; role: Invitation['role']; expiresAt: string }[] };

export const contextCookie = () => secureCookie() ? '__Host-al-context' : 'al-context';
export async function getContexts(expectedPersonId?: string): Promise<Contexts | null> {
  try {
    const response = await identityApi('/v1/contexts');
    if (response.status !== 200) return null;
    const value = await response.json() as unknown;
    const personId = expectedPersonId ?? (typeof value === 'object' && value !== null && 'person' in value &&
      typeof value.person === 'object' && value.person !== null && 'id' in value.person ? value.person.id : null);
    return typeof personId === 'string' ? parseAccountContexts(value, personId) : null;
  } catch { return null; }
}
export async function getOrganization(id: string): Promise<OrganizationDetail | null> {
  try {
    const response = await identityApi(`/v1/organizations/${encodeURIComponent(id)}`);
    if (!response.ok) return null;
    const value = await response.json() as OrganizationDetail;
    return value?.id === id && Array.isArray(value.members) && Array.isArray(value.invitations) ? value : null;
  } catch { return null; }
}
export async function selectedContext(personId: string, contexts: Contexts['contexts']): Promise<string | null> {
  try {
    const cookie = (await cookies()).get(contextCookie())?.value;
    if (!cookie) return null;
    const payload = await unseal(cookie);
    if (payload.personId !== personId || typeof payload.organizationId !== 'string') return null;
    return contexts.some(c => c.type === 'organization' && c.id === payload.organizationId) ? payload.organizationId : null;
  } catch { return null; }
}
