import { NextRequest, NextResponse } from 'next/server';
import { origin, sessionCookie } from './lib/oidc';
import { protectedWebSession } from './lib/session-receipt';

export async function proxy(request: NextRequest) {
  const cookie = request.cookies.get(sessionCookie())?.value;
  // Existing signed-out pages/actions retain their own normal response.
  if (!cookie) return NextResponse.next();
  const session = await protectedWebSession(cookie);
  if (session.state === 'active') return NextResponse.next();
  if (session.state === 'unavailable') return new NextResponse('Your session could not be checked. Try again.', {
    status: 503, headers: { 'cache-control': 'private, no-store, max-age=0', 'retry-after': '30' },
  });
  const response = NextResponse.redirect(new URL('/?notice=session_ended', origin()), 303);
  response.headers.set('cache-control', 'private, no-store, max-age=0');
  // Do not write cookies on protected reads. A delayed denial for the old
  // cookie must not delete a fresh login that completed while status waited.
  // This cookie has no authority; expiry, explicit logout, or login replaces it.
  return response;
}

export const config = {
  matcher: ['/account/:path*', '/admin/:path*', '/organizations/:path*', '/apps/:path*',
    '/security/:path*', '/contexts/:path*', '/identity/:path*', '/invitations/:path*', '/recovery/:path*'],
};
