import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { askedCookie, askedSeconds, clearCookie, exchange, flowCookie, issuer, origin, seal, secureCookie, sealUntil, sessionCookie, sessionCookieSeconds, sessionOver, unseal } from '@/lib/oidc';
import { closedAccountPage, closedCookieSeconds, mergeCookie, readClosedMerge } from '@/lib/account-merge';
import { contextCookie } from '@/lib/contexts';
import { AccountResolutionError, resolveAccountSession } from '@/lib/account-landing';
import { accountLoginReturn, operatorLoginReturn, sealedLoginReturn } from '@/lib/auth-return';
import { webSessionPayload } from '@/lib/session-receipt';
import { rememberAccount, rememberedAccountsCookie } from '@/lib/remembered-accounts';
import { checkTwoStepSignIn, rememberTwoStep } from '@/lib/two-step';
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
  // A silent renewal the issuer could not complete (no shared sign-in, or it
  // needs the person): go back to the page, which then shows its signed-out
  // state. Only an expired or unreadable session cookie is removed, so the
  // page cannot renew again in a loop and a sign-in that finished meanwhile stays.
  if (flow && state && query.getAll('state').length === 1 && query.has('error') && !code) {
    let pending;
    try { pending = await unseal(flow); } catch { return failure(); }
    const returnTo = pending.renew === true && pending.state === state ? accountLoginReturn(pending.returnTo) : null;
    if (!returnTo) return failure();
    const response = NextResponse.redirect(new URL(returnTo, origin()), 303);
    response.headers.set('cache-control', 'private, no-store, max-age=0');
    clearCookie(response, flowCookie());
    response.cookies.set(askedCookie(), '1', { httpOnly: true, secure: secureCookie(), sameSite: 'lax', path: '/', maxAge: askedSeconds });
    const current = jar.get(sessionCookie())?.value;
    if (current) {
      let ended = await sessionOver(current);
      if (!ended) { try { await unseal(current); } catch { ended = true; } }
      if (ended) clearCookie(response, sessionCookie());
    }
    return response;
  }
  // Do not consume a one-time code when different parsers could select
  // different state/code values, including identical duplicated parameters.
  if (!flow || !state || !code || query.getAll('state').length !== 1 ||
      query.getAll('code').length !== 1 || query.has('error')) return failure();
  let accessToken: string | null = null;
  try {
    const pending = await unseal(flow);
    if (pending.state !== state || typeof pending.verifier !== 'string' || typeof pending.nonce !== 'string') return failure();
    const returnTo = Object.hasOwn(pending, 'returnTo') ? sealedLoginReturn(pending.returnTo) : null;
    if (Object.hasOwn(pending, 'returnTo') && !returnTo) return failure();
    const tokens = await exchange(code, pending.verifier, pending.nonce);
    accessToken = tokens.access_token;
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
    // Independent reads start together. The two-step answer only decides
    // whether a reminder shows; an unclear answer shows nothing.
    const twoStep = checkTwoStepSignIn(issuer(), tokens.access_token);
    const account = await resolveAccountSession(tokens.access_token, tokenCutoff);
    const expiresAt = Math.min(tokenCutoff, account.peerSession?.expiresAt ?? tokenCutoff);
    const notice = changingSignInMethod ? signInActionNotice(pending.kcAction, query.get('kc_action'), query.get('kc_action_status')) : null;
    // An operator who set up a key or passkey from the console goes back to
    // it, and is asked to use it there. Anything else is explained on Security.
    const consoleReturn = notice === 'security_key_added' || notice === 'passkey_added' ? operatorLoginReturn(pending.consoleReturn) : null;
    const destination = consoleReturn ?? (notice ? `${signInMethodsReturn}?${new URLSearchParams({ notice })}` : returnTo ?? account.destination);
    const response = NextResponse.redirect(new URL(destination, origin()));
    clearCookie(response, flowCookie());
    // JRN-001: a silent renewal is the same visit, so the chosen organization stays. The choice is
    // sealed for one person and is ignored for anyone else.
    if (pending.renew !== true) clearCookie(response, contextCookie());
    clearCookie(response, askedCookie());
    response.cookies.set(sessionCookie(), await sealUntil(webSessionPayload(tokens.access_token, account.peerSession, account.receiptCheckedAt), expiresAt), {
      httpOnly: true, secure: secureCookie(), sameSite: 'lax', path: '/', maxAge: sessionCookieSeconds
    });
    // ACC-001: this browser now lists the account, so that the person can switch back to it.
    await rememberAccount(response, jar.get(rememberedAccountsCookie())?.value, tokens.subject, tokens.profile);
    rememberTwoStep(response, await twoStep, sessionCookieSeconds, tokens.givenName);
    return response;
  } catch (error) {
    // MRG-001: an account closed by joining it into another reaches one page, to undo that. It never gets a session.
    const closed = accessToken && error instanceof AccountResolutionError && error.code === 'account_restricted' ? await readClosedMerge(accessToken) : null;
    if (closed) {
      const response = NextResponse.redirect(new URL(closedAccountPage, origin()));
      response.headers.set('cache-control', 'private, no-store, max-age=0');
      clearCookie(response, flowCookie());
      response.cookies.set(mergeCookie(secureCookie()), await seal({ kind: 'closed', accessToken, ...closed }, closedCookieSeconds), {
        httpOnly: true, secure: secureCookie(), sameSite: 'lax', path: '/', maxAge: closedCookieSeconds });
      return response;
    }
    return failure(error instanceof AccountResolutionError ? error.code : 'login_failed');
  }
}
