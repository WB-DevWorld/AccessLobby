import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { clearCookie, exchange, flowCookie, origin, secureCookie, sealUntil, sessionCookie, unseal } from '@/lib/oidc';
import { contextCookie } from '@/lib/contexts';
import { AccountResolutionError, resolveAccountSession } from '@/lib/account-landing';
import { invitationLoginReturn } from '@/lib/auth-return';
import { webSessionPayload } from '@/lib/session-receipt';
export async function GET(request: NextRequest) {
  const jar = await cookies();
  const flow = jar.get(flowCookie())?.value;
  const state = request.nextUrl.searchParams.get('state');
  const code = request.nextUrl.searchParams.get('code');
  const failure = (error = 'login_failed', endCurrentSession = false) => {
    const response = NextResponse.redirect(new URL(`/?error=${error}`, origin()));
    clearCookie(response, flowCookie());
    if (endCurrentSession) {
      clearCookie(response, contextCookie());
      clearCookie(response, sessionCookie());
    }
    return response;
  };
  if (!flow || !state || !code || request.nextUrl.searchParams.has('error')) return failure();
  let authenticated = false;
  try {
    const pending = await unseal(flow);
    if (pending.state !== state || typeof pending.verifier !== 'string' || typeof pending.nonce !== 'string') return failure();
    const returnTo = Object.hasOwn(pending, 'returnTo') ? invitationLoginReturn(pending.returnTo) : null;
    if (Object.hasOwn(pending, 'returnTo') && !returnTo) return failure();
    const tokens = await exchange(code, pending.verifier, pending.nonce);
    authenticated = true;
    const tokenCutoff = Math.floor(Date.now() / 1000) + Math.min(tokens.expires_in, 3600);
    const account = await resolveAccountSession(tokens.access_token, tokenCutoff);
    const expiresAt = Math.min(tokenCutoff, account.peerSession?.expiresAt ?? tokenCutoff);
    const response = NextResponse.redirect(new URL(returnTo ?? account.destination, origin()));
    clearCookie(response, flowCookie());
    clearCookie(response, contextCookie());
    response.cookies.set(sessionCookie(), await sealUntil(webSessionPayload(tokens.access_token, account.peerSession, account.receiptCheckedAt), expiresAt), {
      httpOnly: true, secure: secureCookie(), sameSite: 'lax', path: '/', maxAge: expiresAt - Math.floor(Date.now() / 1000)
    });
    return response;
  } catch (error) {
    return failure(error instanceof AccountResolutionError ? error.code : 'login_failed', authenticated);
  }
}
