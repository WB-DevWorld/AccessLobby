import { NextRequest, NextResponse } from 'next/server';
import { accountLoginReturn } from './lib/auth-return';
import { origin, sessionCookie, unseal } from './lib/oidc';
import { normalizeWebSession, protectedWebSession } from './lib/session-receipt';

const noStore = 'private, no-store, max-age=0';

function resumableAccountGet(request: NextRequest): boolean {
  return request.method === 'GET' && !request.url.includes('?') &&
    accountLoginReturn(request.nextUrl.pathname) !== null &&
    !request.headers.has('rsc') && !request.headers.has('next-router-prefetch') &&
    !['purpose', 'sec-purpose'].some(name =>
      (request.headers.get(name) ?? '').toLowerCase().split(/[;,\s]+/).includes('prefetch'));
}

export async function proxy(request: NextRequest) {
  const cookie = request.cookies.get(sessionCookie())?.value;
  // Existing signed-out pages/actions retain their own normal response.
  if (!cookie) return NextResponse.next();
  let renderSignedOutPage = false;
  if (resumableAccountGet(request)) {
    // Classify local expiry/malformed data before any receipt-status await.
    // A valid envelope's receipt denial must retain its existing response,
    // even if that envelope expires while its status request is held.
    try { renderSignedOutPage = normalizeWebSession(await unseal(cookie)) === null; }
    catch { renderSignedOutPage = true; }
  }
  const session = await protectedWebSession(cookie);
  if (session.state === 'active') return NextResponse.next();
  if (session.state === 'unavailable') return new NextResponse('Your session could not be checked. Try again.', {
    status: 503, headers: { 'cache-control': noStore, 'retry-after': '30' },
  });
  if (session.state === 'signed-out' && renderSignedOutPage) {
    // The finite account GET rechecks protectedWebSession and renders its
    // signed-out gate. This starts no OIDC flow and supplies no API authority.
    const response = NextResponse.next();
    response.headers.set('cache-control', noStore);
    return response;
  }
  const response = NextResponse.redirect(new URL('/?notice=session_ended', origin()), 303);
  response.headers.set('cache-control', noStore);
  // Do not write cookies on protected reads. A delayed denial for the old
  // cookie must not delete a fresh login that completed while status waited.
  // This cookie has no authority; expiry, explicit logout, or login replaces it.
  return response;
}

export const config = {
  matcher: ['/account/:path*', '/admin/:path*', '/organizations/:path*', '/apps/:path*',
    '/security/:path*', '/contexts/:path*', '/identity/:path*', '/invitations/:path*'],
};
