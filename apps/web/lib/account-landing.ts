import { parseCurrentPersonResponse } from './current-identity-model';
import type { Contexts } from './contexts';
import { negotiatedSessionReceipt, type SessionReceipt } from './session-receipt';

export class AccountResolutionError extends Error {
  constructor(public readonly code: 'account_restricted' | 'account_unavailable' | 'sign_in_ended') { super(code); }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const uuid = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const role = (value: unknown) => value === 'owner' || value === 'administrator' || value === 'member';

export function parseAccountContexts(value: unknown, personId: string): Contexts | null {
  if (!isRecord(value) || !isRecord(value.person) || value.person.id !== personId ||
      !Array.isArray(value.contexts) || !Array.isArray(value.invitations)) return null;
  if (value.contexts.length < 1 || value.contexts.length > 1001 || value.invitations.length > 1000 ||
      !isRecord(value.contexts[0]) || value.contexts[0].type !== 'personal') return null;
  const orgs = value.contexts.slice(1);
  if (orgs.some(org => !isRecord(org) || org.type !== 'organization' || !uuid(org.id) ||
      typeof org.name !== 'string' || !role(org.role) || (org.secondOwnerDueAt !== undefined &&
        (typeof org.secondOwnerDueAt !== 'string' || !Number.isFinite(Date.parse(org.secondOwnerDueAt)))) || (org.participation !== undefined && (!isRecord(org.participation) ||
        (org.participation.kind !== 'guest' && org.participation.kind !== 'supplier') || typeof org.participation.endsAt !== 'string' ||
        !Number.isFinite(Date.parse(org.participation.endsAt))))) ||
      new Set(orgs.map(org => org.id)).size !== orgs.length ||
      value.invitations.some(invite => !isRecord(invite) || !uuid(invite.id) ||
        !uuid(invite.organizationId) || typeof invite.organizationName !== 'string' ||
        (invite.role !== 'administrator' && invite.role !== 'member') ||
        typeof invite.expiresAt !== 'string')) return null;
  const suspended = value.suspendedOrganizations;
  if (suspended !== undefined && (!Array.isArray(suspended) || suspended.some(org => !isRecord(org) || !uuid(org.id) || typeof org.name !== 'string' ||
      !role(org.role) || (org.frozen !== undefined && org.frozen !== true) || (org.since !== null && (typeof org.since !== 'string' || !Number.isFinite(Date.parse(org.since))))))) return null;
  return value as Contexts;
}

export function accountLanding(contexts: Contexts): '/account' | '/contexts' {
  // Never silently select an organization because of membership or role.
  return contexts.contexts.length > 1 || contexts.invitations.length > 0 || !!contexts.suspendedOrganizations?.length ? '/contexts' : '/account';
}

export async function resolveAccountLanding(
  accessToken: string,
  apiUrl = process.env.API_INTERNAL_URL,
  fetcher: typeof fetch = fetch,
): Promise<'/account' | '/contexts'> {
  return (await resolveAccount(accessToken, apiUrl, fetcher)).destination;
}

export type AccountSessionResolution = Readonly<{
  destination: '/account' | '/contexts';
  peerSession?: SessionReceipt;
  receiptCheckedAt?: number;
}>;

/** Only the genuine callback negotiates a new receipt, never normal /v1/me reads. */
export async function resolveAccountSession(
  accessToken: string,
  sessionExpiresAt: number,
  apiUrl = process.env.API_INTERNAL_URL,
  fetcher: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<AccountSessionResolution> {
  return resolveAccount(accessToken, apiUrl, fetcher, { sessionExpiresAt, now });
}

async function resolveAccount(
  accessToken: string,
  apiUrl: string | undefined,
  fetcher: typeof fetch,
  receiptPolicy?: { sessionExpiresAt: number; now: () => number },
): Promise<AccountSessionResolution> {
  if (!apiUrl) throw new AccountResolutionError('account_unavailable');
  const request = async (path: string) => {
    let response: Response;
    try {
      response = await fetcher(`${apiUrl}${path}`, {
        headers: { authorization: `Bearer ${accessToken}`,
          ...(receiptPolicy && path === '/v1/me' ? { 'x-accesslobby-session-receipt': '1' } : {}) }, cache: 'no-store', redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
    } catch { throw new AccountResolutionError('account_unavailable'); }
    if (response.status === 403) throw new AccountResolutionError('account_restricted');
    if (response.status === 401) {
      // Shared sign-out was recorded but the issuer still holds this browser's
      // sign-in. Ordinary sign-in would silently return the same refused one.
      const body = await response.json().catch(() => null) as unknown;
      if (isRecord(body) && body.error === 'session_ended') throw new AccountResolutionError('sign_in_ended');
    }
    if (!response.ok) throw new AccountResolutionError('account_unavailable');
    try { return await response.json() as unknown; }
    catch { throw new AccountResolutionError('account_unavailable'); }
  };
  const receiptCheckedAt = receiptPolicy ? Math.floor(receiptPolicy.now() / 1000) : undefined;
  const identity = await request('/v1/me');
  const person = parseCurrentPersonResponse(identity);
  if (!isRecord(identity) || identity.contract !== 'accesslobby.identity.v0.1' ||
      !person || !uuid(person.id) || person.status !== 'active') {
    throw new AccountResolutionError('account_unavailable');
  }
  let peerSession: SessionReceipt | undefined;
  if (receiptPolicy) {
    try { peerSession = negotiatedSessionReceipt(identity, Math.floor(receiptPolicy.now() / 1000), receiptPolicy.sessionExpiresAt); }
    catch { throw new AccountResolutionError('account_unavailable'); }
  }
  const contexts = parseAccountContexts(await request('/v1/contexts'), person.id);
  if (!contexts) throw new AccountResolutionError('account_unavailable');
  return { destination: accountLanding(contexts), ...(peerSession ? { peerSession, receiptCheckedAt } : {}) };
}
