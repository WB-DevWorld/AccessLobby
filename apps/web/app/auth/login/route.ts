import { NextResponse } from 'next/server';
import { isRegistrationOpen } from '@/lib/registration';
import { authorizationUrl, challenge, discover, flowCookie, flowSeconds, origin, seal, secureCookie } from '@/lib/oidc';
import { emailVerificationPath } from '@/lib/email-verification';
import { twoStepPath } from '@/lib/two-step';
import { accountLoginReturn, invitationLoginReturn, operatorLoginReturn, sealedLoginReturn } from '@/lib/auth-return';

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
  const intent = query.get('intent');
  // Silent renewal (A13) returns only to a finite account page and needs one.
  const renew = intent === 'renew';
  // Ordinary and switch sign-in may also return to a queryless console page.
  // That page still checks operator authority and offers its own step-up.
  const returnTo = renew ? accountLoginReturn(query.get('returnTo')) : query.has('returnTo') ? (intent === 'operator' ? operatorLoginReturn(query.get('returnTo')) :
    intent === 'register' ? invitationLoginReturn(query.get('returnTo')) ?? accountLoginReturn(query.get('returnTo')) :
      sealedLoginReturn(query.get('returnTo'))) : intent === 'operator' ? '/admin' :
      intent === 'verify-email' ? emailVerificationPath : intent === 'two-step' ? twoStepPath : null;
  if ((intent !== null && intent !== 'register' && intent !== 'switch' && intent !== 'operator' && intent !== 'verify-email' && intent !== 'two-step' && !renew) ||
      query.getAll('intent').length > 1 || (renew && !returnTo) ||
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
    const url = authorizationUrl(doc, flow, intent as 'register' | 'switch' | 'operator' | 'verify-email' | 'two-step' | 'renew' | null);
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
    return NextResponse.redirect(new URL('/?error=issuer_unavailable', origin()));
  }
}
