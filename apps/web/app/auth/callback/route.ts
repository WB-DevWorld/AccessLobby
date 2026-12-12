import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { clearCookie, exchange, flowCookie, origin, secureCookie, sealUntil, sessionCookie, unseal } from '@/lib/oidc';
import { contextCookie } from '@/lib/contexts';
import { AccountResolutionError, resolveAccountSession } from '@/lib/account-landing';
import { sealedLoginReturn } from '@/lib/auth-return';
import { webSessionPayload } from '@/lib/session-receipt';
import { signInActionNotice, signInMethodsReturn } from '@/lib/sign-in-actions';
export async function GET(request: NextRequest) {
  // Next may dispatch HEAD and background router/speculative requests through
  // GET. Leave the one-time code and current cookies for document navigation.
  if (request.method !== 'GET' || request.headers.get('rsc') === '1' || request.headers.get('next-router-prefetch') === '1' ||
      ['purpose', 'sec-purpose'].some(name => (request.headers.get(name) ?? '').toLowerCase().split(/[;,\s]+/).includes('prefetch'))) return new NextResponse(null, {
    status: 204, headers: { 'cache-control': 'private, no-store, max-age=0' },
  });
  const jar = await cookies();
  const flow = jar.get(flowCookie())?.value;
  const query = request.nextUrl.searchParams;
  const state = query.get('state');
  const code = query.get('code');
  // A failed callback may complete after another sign-in or challenge. It
  // grants no authority and must not delete those replaceable cookies.
  const failure = (error = 'login_failed') => {
    const response = NextResponse.redirect(new URL(`/?error=${error}`, origin()));
    return response;
  };
  // Do not consume a one-time code when different parsers could select
  // different state/code values, including identical duplicated parameters.
  if (!flow || !state || !code || query.getAll('state').length !== 1 ||
      query.getAll('code').length !== 1 || query.has('error')) return failure();
  try {
    const pending = await unseal(flow);
    if (pending.state !== state || typeof pending.verifier !== 'string' || typeof pending.nonce !== 'string') return failure();
    const returnTo = Object.hasOwn(pending, 'returnTo') ? sealedLoginReturn(pending.returnTo) : null;
    if (Object.hasOwn(pending, 'returnTo') && !returnTo) return failure();
    const tokens = await exchange(code, pending.verifier, pending.nonce);
    const changingSignInMethod = Object.hasOwn(pending, 'kcAction');
    if (changingSignInMethod) {
      // A sign-in method change belongs to the person already signed in here.
      // If the engine's page was completed as someone else, keep this web
      // session and say so; never install the other person's session.
      if (returnTo !== signInMethodsReturn || typeof pending.expectedSubject !== 'string' || !pending.expectedSubject) return failure();
      if (tokens.subject !== pending.expectedSubject) {
        const response = NextResponse.redirect(new URL(`${signInMethodsReturn}?notice=sign_in_method_person_changed`, origin()));
        clearCookie(response, flowCookie());
        return response;
      }
    }
    const tokenCutoff = tokens.expires_at;
    const account = await resolveAccountSession(tokens.access_token, tokenCutoff);
    const expiresAt = Math.min(tokenCutoff, account.peerSession?.expiresAt ?? tokenCutoff);
    const destination = changingSignInMethod ? `${signInMethodsReturn}?${new URLSearchParams({
      notice: signInActionNotice(pending.kcAction, query.get('kc_action'), query.get('kc_action_status')) })}` : returnTo ?? account.destination;
    const response = NextResponse.redirect(new URL(destination, origin()));
    clearCookie(response, flowCookie());
    clearCookie(response, contextCookie());
    response.cookies.set(sessionCookie(), await sealUntil(webSessionPayload(tokens.access_token, account.peerSession, account.receiptCheckedAt), expiresAt), {
      httpOnly: true, secure: secureCookie(), sameSite: 'lax', path: '/', maxAge: expiresAt - Math.floor(Date.now() / 1000)
    });
    return response;
  } catch (error) {
    return failure(error instanceof AccountResolutionError ? error.code : 'login_failed');
  }
}
