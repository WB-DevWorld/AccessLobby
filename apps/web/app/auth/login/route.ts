import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { isRegistrationOpen } from '@/lib/registration';
import { authorizationUrl, challenge, discover, flowCookie, flowSeconds, origin, seal, secureCookie, sessionCookie } from '@/lib/oidc';
import { emailVerificationPath } from '@/lib/email-verification';
import { twoStepPath } from '@/lib/two-step';
import { companySlug } from '@/lib/company-sign-in';
import { accountLoginReturn, invitationLoginReturn, operatorLoginReturn, ownerRequestReturn, sealedLoginReturn } from '@/lib/auth-return';
import { decodeJwt } from 'jose';
import { getCurrentAccessToken } from '@/lib/current-identity';
import { parseSignInAction, signInMethodsReturn } from '@/lib/sign-in-actions';
import { readSignInMethods, removableCredential } from '@/lib/sign-in-methods';

const securityPage = (notice?: string) =>
  NextResponse.redirect(new URL(`${signInMethodsReturn}${notice ? `?${new URLSearchParams({ notice })}` : ''}`, origin()));

/** Current web person for a sign-in method change, or null when signed out or unreadable. */
async function currentSubject(): Promise<{ accessToken: string; subject: string } | null> {
  try {
    const accessToken = await getCurrentAccessToken();
    if (!accessToken) return null;
    // The sealed session holds a token verified at sign-in; only its subject is read here.
    const { sub } = decodeJwt(accessToken);
    return typeof sub === 'string' && sub ? { accessToken, subject: sub } : null;
  } catch { return null; }
}

/** Start one engine action for the person signed in to this web session only. */
async function startSignInAction(query: URLSearchParams) {
  const request = parseSignInAction(query);
  if (!request) return securityPage('sign_in_method_not_changed');
  const current = await currentSubject();
  // Signed out: the security page explains and offers sign-in; nothing is started.
  if (!current) return securityPage();
  if (request.credential) {
    // Only a credential that the person's own token can see is ever named.
    const methods = await readSignInMethods(current.accessToken);
    if (!methods || !removableCredential(methods, request.credential)) return securityPage('sign_in_method_unavailable');
  }
  try {
    const doc = await discover();
    const flow = challenge();
    const { state, nonce, verifier } = flow;
    const response = NextResponse.redirect(authorizationUrl(doc, flow, null, request.kcAction));
    response.cookies.set(flowCookie(), await seal({ state, nonce, verifier, returnTo: signInMethodsReturn,
      kcAction: request.kcAction, expectedSubject: current.subject,
      ...(request.consoleReturn ? { consoleReturn: request.consoleReturn } : {}) }, 300), {
      httpOnly: true, secure: secureCookie(), sameSite: 'lax', path: '/', maxAge: 300,
    });
    return response;
  } catch {
    return securityPage('sign_in_method_not_changed');
  }
}

export async function GET(request: Request) {
  // Starting OIDC changes the one pending flow cookie. Router/background
  // fetches must not replace an intentional sign-in that is already in flight.
  // Next also invokes GET for an automatic HEAD handler. A metadata probe
  // must not create a challenge or replace a pending native sign-in flow.
  if (request.method !== 'GET' || request.headers.get('rsc') === '1' || request.headers.get('next-router-prefetch') === '1' ||
      ['purpose', 'sec-purpose'].some(name => (request.headers.get(name) ?? '').toLowerCase().split(/[;,\s]+/).includes('prefetch'))) {
    return new NextResponse(null, { status: 204, headers: { 'cache-control': 'private, no-store, max-age=0' } });
  }
  const query = new URL(request.url).searchParams;
  if (query.has('action')) return startSignInAction(query);
  const intent = query.get('intent'), company = query.get('company');
  // Silent renewal (A13) returns only to a finite account page and needs one.
  const renew = intent === 'renew';
  // Ordinary and switch sign-in may also return to a queryless console page.
  // That page still checks operator authority and offers its own step-up.
  const returnTo = renew ? accountLoginReturn(query.get('returnTo')) : query.has('returnTo') ? (intent === 'operator' ? operatorLoginReturn(query.get('returnTo')) :
    intent === 'confirm' ? ownerRequestReturn(query.get('returnTo')) :
    intent === 'register' ? invitationLoginReturn(query.get('returnTo')) ?? accountLoginReturn(query.get('returnTo')) :
      sealedLoginReturn(query.get('returnTo'))) : intent === 'operator' ? '/admin' :
      intent === 'verify-email' ? emailVerificationPath : intent === 'two-step' ? twoStepPath : null;
  if ((intent !== null && intent !== 'register' && intent !== 'switch' && intent !== 'operator' && intent !== 'verify-email' && intent !== 'two-step' && intent !== 'company' && intent !== 'confirm' && !renew) ||
      (intent === 'company') !== query.has('company') || query.getAll('company').length > 1 || (query.has('company') && !companySlug(company)) ||
      query.getAll('intent').length > 1 || ((renew || intent === 'confirm') && !returnTo) ||
      query.getAll('returnTo').length > 1 || (query.has('returnTo') && !returnTo)) {
    return NextResponse.redirect(new URL('/?error=login_failed', origin()));
  }
  if (intent === 'register' && !await isRegistrationOpen()) {
    return NextResponse.redirect(new URL('/?error=registration_unavailable', origin()));
  }

  try {
    const doc = await discover();
    const flow = challenge();
    const { state, nonce, verifier } = flow;
    const url = authorizationUrl(doc, flow, intent as 'register' | 'switch' | 'operator' | 'verify-email' | 'two-step' | 'renew' | 'company' | 'confirm' | null, undefined, company ?? undefined);
    const response = NextResponse.redirect(url), lifetime = flowSeconds(intent);
    response.cookies.set(flowCookie(), await seal({ state, nonce, verifier, ...(returnTo ? { returnTo } : {}), ...(renew ? { renew: true } : {}) }, lifetime), {
      httpOnly: true,
      secure: secureCookie(),
      sameSite: 'lax',
      path: '/',
      maxAge: lifetime,
    });
    return response;
  } catch {
    // Nobody asked for the quiet look for an existing sign-in (SES-009), so its failure shows the page
    // itself. With a session cookie the page would only start again, so that case keeps its message.
    if (renew && returnTo && !(await cookies()).has(sessionCookie())) return NextResponse.redirect(new URL(returnTo, origin()), 303);
    return NextResponse.redirect(new URL('/?error=issuer_unavailable', origin()));
  }
}
