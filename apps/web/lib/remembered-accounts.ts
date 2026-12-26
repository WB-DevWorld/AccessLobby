import { createHmac } from 'node:crypto';
import { seal, secureCookie, sessionSecret, unseal } from './oidc';

/** ACC-001. The accounts used in this browser, so that a person can switch
 * without typing an address again. It is a list of names, never a sign-in:
 * no password, token, person ID or sign-in service ID is in it. */
export const rememberedAccountsCookie = () => secureCookie() ? '__Host-al-accounts' : 'al-accounts';
export const rememberedAccountsLimit = 5;
export const rememberedAccountSeconds = 30 * 24 * 60 * 60;
const contract = 'accesslobby.remembered-accounts.v0.1';
/** Browsers drop a cookie above about 4 KB without a word. */
const cookieLimit = 3_800;

export type RememberedAccount = Readonly<{ handle: string; name: string | null; email: string; usedAt: number }>;
type CookieWriter = { cookies: { set: (name: string, value: string, options: Record<string, unknown>) => void } };

const hidden = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
export const accountHandle = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value);
/** What the sign-in page fills in: an email address, or an older account's username. */
export const signInHint = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 254 && !/\s/u.test(value) && !hidden.test(value);
export function accountName(value: unknown): string | null {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && [...name].length <= 80 && !hidden.test(name) ? name : null;
}

/** The same account always gets the same handle here, also after its email address changed.
 * The key makes it meaningless anywhere else. */
export const handleFor = (subject: string) => createHmac('sha256', sessionSecret()).update(`remembered-account:${subject}`).digest('base64url').slice(0, 22);

/** The account of an access token that was verified at sign-in. Display and switching only, never authority. */
export function accountFromToken(token: string | null): RememberedAccount | null {
  try {
    const claims = JSON.parse(Buffer.from(token!.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown>;
    return typeof claims.sub === 'string' && claims.sub ? accountFromClaims(claims.sub, claims) : null;
  } catch { return null; }
}
export function accountFromClaims(subject: string, claims: Record<string, unknown>, now = Date.now()): RememberedAccount | null {
  const email = [claims.email, claims.preferred_username].find(signInHint);
  return email ? { handle: handleFor(subject), name: accountName(claims.name), email, usedAt: Math.floor(now / 1000) } : null;
}

export async function readRememberedAccounts(cookie: string | undefined, now = Date.now()): Promise<RememberedAccount[]> {
  if (!cookie) return [];
  let payload: Record<string, unknown>;
  try { payload = await unseal(cookie) as Record<string, unknown>; } catch { return []; }
  if (payload.contract !== contract || !Array.isArray(payload.accounts)) return [];
  const seconds = Math.floor(now / 1000), seen = new Set<string>();
  return payload.accounts.flatMap((item): RememberedAccount[] => {
    if (!record(item) || !accountHandle(item.handle) || seen.has(item.handle) || !signInHint(item.email) ||
        !Number.isSafeInteger(item.usedAt) || (item.usedAt as number) + rememberedAccountSeconds <= seconds) return [];
    seen.add(item.handle);
    return [{ handle: item.handle, name: accountName(item.name), email: item.email, usedAt: item.usedAt as number }];
  }).slice(0, rememberedAccountsLimit);
}

/** Newest first; the account used longest ago makes room. */
export const withAccount = (accounts: readonly RememberedAccount[], account: RememberedAccount): RememberedAccount[] =>
  [account, ...accounts.filter(item => item.handle !== account.handle)].slice(0, rememberedAccountsLimit);

export async function writeRememberedAccounts(response: CookieWriter, accounts: readonly RememberedAccount[]) {
  const options = { httpOnly: true, secure: secureCookie(), sameSite: 'lax', path: '/' };
  for (let kept = [...accounts]; kept.length; kept = kept.slice(0, -1)) {
    const value = await seal({ contract, accounts: kept }, rememberedAccountSeconds);
    if (value.length <= cookieLimit) { response.cookies.set(rememberedAccountsCookie(), value, { ...options, maxAge: rememberedAccountSeconds }); return; }
  }
  response.cookies.set(rememberedAccountsCookie(), '', { ...options, maxAge: 0 });
}

/** After a sign-in. The list is a convenience, so it never stops the sign-in itself. */
export async function rememberAccount(response: CookieWriter, cookie: string | undefined, subject: string, claims: Record<string, unknown>) {
  try {
    const used = accountFromClaims(subject, claims);
    if (used) await writeRememberedAccounts(response, withAccount(await readRememberedAccounts(cookie), used));
  } catch { /* Not remembered: the person can still choose "Use another account". */ }
}
