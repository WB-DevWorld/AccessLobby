import { actionFailurePage } from './action-failure';
import { accountLoginHref } from './auth-return';
import type { CurrentIdentityResult } from './current-identity-model';

/** SSO-001: sign-in through an approved company's own system. A company's start
 * address names it by its short name; the sign-in service decides whether it is on. */
const slugPattern = /^[a-z0-9][a-z0-9-]{0,28}[a-z0-9]$/;
export const companySlug = (value: unknown): value is string => typeof value === 'string' && slugPattern.test(value);
const aliasSlug = (value: unknown): string | null => {
  const slug = typeof value === 'string' && value.startsWith('company-') ? value.slice('company-'.length) : null;
  return companySlug(slug) ? slug : null;
};

export type CompanyLink = { slug: string; name: string };
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** The companies that can open this account. The person's address at the company is not kept. */
export function parseCompanyLinks(value: unknown): CompanyLink[] | null {
  if (!Array.isArray(value) || value.length > 100) return null;
  const links: CompanyLink[] = [];
  for (const item of value) {
    if (!record(item) || typeof item.connected !== 'boolean') return null;
    if (!item.connected) continue;
    const slug = aliasSlug(item.providerAlias), name = typeof item.displayName === 'string' ? item.displayName.replace(/[\x00-\x1f\x7f]/g, ' ').trim() : '';
    if (!slug || !name || links.some(link => link.slug === slug)) return null;
    links.push({ slug, name: name.slice(0, 80) });
  }
  return links;
}

const linkedAccounts = (issuer: string) => `${issuer.replace(/\/+$/, '')}/account/linked-accounts`;

/** Read with the person's own token. null means unknown, and the page says so. */
export async function readCompanyLinks(issuer: string, accessToken: string | null, fetcher: typeof fetch = fetch): Promise<CompanyLink[] | null> {
  if (!accessToken) return null;
  try {
    const response = await fetcher(`${linkedAccounts(issuer)}?linked=true`, { cache: 'no-store', redirect: 'error',
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' }, signal: AbortSignal.timeout(3_000) });
    if (response.status !== 200) return null;
    const text = await response.text();
    return text.length > 64 * 1024 ? null : parseCompanyLinks(JSON.parse(text));
  } catch { return null; }
}

export type DisconnectResult = 'done' | 'needs_password' | 'unconfirmed';
/** The sign-in service refuses to remove the only way into an account (400). */
export async function disconnectCompany(issuer: string, accessToken: string | null, slug: string, fetcher: typeof fetch = fetch): Promise<DisconnectResult> {
  if (!accessToken || !companySlug(slug)) return 'unconfirmed';
  try {
    const response = await fetcher(`${linkedAccounts(issuer)}/company-${slug}`, { method: 'DELETE', cache: 'no-store', redirect: 'error',
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' }, signal: AbortSignal.timeout(5_000) });
    return response.status === 204 ? 'done' : response.status === 400 ? 'needs_password' : 'unconfirmed';
  } catch { return 'unconfirmed'; }
}

export const companyNotices: Record<string, { text: string; role: 'status' | 'alert' }> = {
  company_disconnected: { text: 'Company sign-in was disconnected. That company can no longer open your account.', role: 'status' },
  company_needs_password: { text: 'Nothing was changed. Create a password first, so that you can still open your account.', role: 'alert' },
  company_unconfirmed: { text: 'The change could not be confirmed. Check your company sign-in below before trying again.', role: 'alert' },
};

const noStore = { 'cache-control': 'private, no-store, max-age=0' };
const error = (text: string, status: number) => actionFailurePage(text, status, noStore);
const redirect = (path: string, origin: string) => new Response(null, { status: 303, headers: { ...noStore, location: new URL(path, origin).href } });

export async function handleCompanyDisconnect(request: Request, origin: string, dependencies: {
  getIdentity: () => Promise<CurrentIdentityResult>; disconnect: (slug: string) => Promise<DisconnectResult> }): Promise<Response> {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== origin) return error('Origin rejected', 403);
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' ||
      Number(request.headers.get('content-length') ?? 0) > 1024) return error('Invalid request', 400);
  const form = new URLSearchParams(await request.text().catch(() => '')), slug = form.get('company');
  if (form.size !== 3 || form.get('intent') !== 'disconnect-company' || form.get('confirmDisconnect') !== 'yes' || !companySlug(slug)) {
    return error('Confirm disconnecting the company', 400);
  }
  let identity: CurrentIdentityResult;
  try { identity = await dependencies.getIdentity(); } catch { return error('Account unavailable', 503); }
  if (identity.state === 'signed-out') return redirect(accountLoginHref('/security'), origin);
  if (identity.state === 'restricted') return error('Account unavailable', 403);
  if (identity.state !== 'ready' || identity.person.status !== 'active') return error('Account unavailable', 503);
  const result = await dependencies.disconnect(slug).catch(() => 'unconfirmed' as const);
  return redirect(`/security?notice=${{ done: 'company_disconnected', needs_password: 'company_needs_password', unconfirmed: 'company_unconfirmed' }[result]}`, origin);
}
