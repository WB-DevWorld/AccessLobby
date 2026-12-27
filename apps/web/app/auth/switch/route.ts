import { NextRequest, NextResponse } from 'next/server';
import { accountsHref, accountsPage, openApplicationPage, switchReturn } from '@/lib/account-links';
import { endCurrentSignIn } from '@/lib/account-switch';
import { actionFailurePage } from '@/lib/action-failure';
import { appClientId } from '@/lib/application-support';
import { contextCookie } from '@/lib/contexts';
import { askedCookie, askedSeconds, authorizationUrl, challenge, clearCookie, discover, flowCookie, issuer, origin, seal, secureCookie, sessionCookie, unseal } from '@/lib/oidc';
import { accountFromToken, readRememberedAccounts, rememberedAccountsCookie } from '@/lib/remembered-accounts';
import { endWebSession, normalizeWebSession } from '@/lib/session-receipt';

export const dynamic = 'force-dynamic';
const noStore = { 'cache-control': 'private, no-store, max-age=0' };
const flowLifetime = 1800;

/** ACC-001: ends the current account's sign-in in this browser, then opens sign-in for the chosen one. */
export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== origin()) return actionFailurePage('Origin rejected', 403, noStore);
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' ||
      Number(request.headers.get('content-length') ?? 0) > 1024) return actionFailurePage('Invalid switch', 400, noStore);
  const form = new URLSearchParams(await request.text().catch(() => ''));
  const chosen = form.get('account'), client = form.get('client_id');
  if (!chosen || ['account', 'client_id', 'returnTo'].some(name => form.getAll(name).length > 1) || (client !== null && !appClientId(client)) ||
      (form.has('returnTo') && !switchReturn(form.get('returnTo')))) return actionFailurePage('Invalid switch', 400, noStore);
  const returnTo = client !== null ? openApplicationPage(client) : switchReturn(form.get('returnTo'));
  const list = client !== null ? `${accountsPage}?${new URLSearchParams({ client_id: client })}` : accountsHref(returnTo);
  const back = (notice: string) => {
    const url = new URL(list, origin()); url.searchParams.set('notice', notice);
    return NextResponse.redirect(url, { status: 303, headers: noStore });
  };

  const jar = request.cookies, cookie = jar.get(sessionCookie())?.value;
  // The sealed session is enough to end it, also while its status cannot be checked.
  let token: string | null = null;
  if (cookie) { try { token = normalizeWebSession(await unseal(cookie))?.accessToken ?? null; } catch { /* Expired: nothing here to end. */ } }
  const account = chosen === 'other' ? null : (await readRememberedAccounts(jar.get(rememberedAccountsCookie())?.value)).find(item => item.handle === chosen);
  if (account === undefined) return back('not_remembered');
  if (account && token && accountFromToken(token)?.handle === account.handle) return NextResponse.redirect(new URL(returnTo ?? '/account', origin()), { status: 303, headers: noStore });

  // Everything the next sign-in needs is ready before the current one ends.
  let target: URL, sealed: string;
  try {
    const flow = challenge();
    target = authorizationUrl(await discover(), flow, 'switch', undefined, undefined, account?.email);
    sealed = await seal({ state: flow.state, nonce: flow.nonce, verifier: flow.verifier, ...(returnTo ? { returnTo } : {}) }, flowLifetime);
  } catch { return back('not_switched'); }
  if (token) {
    const apiBase = process.env.API_INTERNAL_URL;
    if (!apiBase || !await endCurrentSignIn(token, { apiBase, issuer: issuer() })) return back('not_switched');
  }
  await endWebSession(cookie);
  const response = NextResponse.redirect(target, { status: 303, headers: noStore });
  clearCookie(response, sessionCookie());
  clearCookie(response, contextCookie());
  const kept = { httpOnly: true, secure: secureCookie(), sameSite: 'lax' as const, path: '/' };
  response.cookies.set(flowCookie(), sealed, { ...kept, maxAge: flowLifetime });
  response.cookies.set(askedCookie(), '1', { ...kept, maxAge: askedSeconds });
  return response;
}
