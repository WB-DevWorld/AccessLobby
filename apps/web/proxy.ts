import { NextRequest, NextResponse } from 'next/server';
import { actionFailurePage, sessionUnavailablePage } from './lib/action-failure';
import { accountLoginReturn, actionNotSavedPath, operatorLoginReturn, sealedLoginReturn } from './lib/auth-return';
import { askedCookie, askedSeconds, flowCookie, origin, secureCookie, sessionCookie, sessionOver, unseal } from './lib/oidc';
import { normalizeWebSession, protectedWebSession } from './lib/session-receipt';
import { publicIndexablePaths } from './lib/search-indexing';
import { contentSecurityPolicy, createNonce, proxyHandlesPath, strictTransportSecurity } from './lib/security-headers';

const noStore = 'private, no-store, max-age=0';
const protectedPrefixes = ['/account', '/admin', '/organizations', '/apps', '/security', '/contexts', '/identity', '/invitations', '/accounts'];

/** The same set of routes as the earlier protected matcher (`/account/:path*` etc.). */
export function protectedPath(pathname: string): boolean {
  return protectedPrefixes.some(prefix => pathname === prefix || pathname.startsWith(prefix + '/'));
}

/**
 * PERF-001: a public page that is the same for everybody. Only Cloudflare reads
 * the header, and only where a cache rule makes these addresses eligible; browsers
 * keep asking. Never with a cookie or a question in the address, because such an
 * answer could belong to one person. The page's one-time script code (the CSP
 * nonce) is then shared for these minutes, which is why the page must repeat
 * nothing from the request. /directory counts its visitors, so it is left out.
 */
export const sharedPageSeconds = 300;
export function sharedPublicPage(request: NextRequest): boolean {
  return request.method === 'GET' && !request.url.includes('?') && !request.headers.get('cookie') && !request.headers.has('authorization') &&
    !request.headers.has('rsc') && request.nextUrl.pathname !== '/directory' && (publicIndexablePaths as readonly string[]).includes(request.nextUrl.pathname);
}

/** Queryless account pages, plus the one query the finite list accepts: an unfinished outside sign-in. */
const accountReturn = (request: NextRequest) =>
  accountLoginReturn(request.url.includes('?') ? `${request.nextUrl.pathname}${request.nextUrl.search || '?'}` : request.nextUrl.pathname);

/** The page a refused form was sent from, when it is one that sign-in may return to. Only a page of this website counts. */
function sentFrom(request: NextRequest): string | null {
  if (request.method !== 'POST') return null;
  try {
    const page = new URL(request.headers.get('referer') ?? '');
    return page.origin === origin() ? sealedLoginReturn(page.pathname) : null;
  } catch { return null; }
}

function resumableAccountGet(request: NextRequest): boolean {
  return request.method === 'GET' && accountReturn(request) !== null &&
    !request.headers.has('rsc') && !request.headers.has('next-router-prefetch') &&
    !['purpose', 'sec-purpose'].some(name =>
      (request.headers.get(name) ?? '').toLowerCase().split(/[;,\s]+/).includes('prefetch'));
}

/** Protected-route session gate. `next` continues the request with the CSP request header. */
async function sessionGate(request: NextRequest, next: () => NextResponse): Promise<NextResponse> {
  const cookie = request.cookies.get(sessionCookie())?.value;
  // Only a real top-level browser navigation renews: scripts, fetches and
  // non-browser clients keep the existing signed-out page.
  const navigation = request.headers.get('sec-fetch-mode') === 'navigate' &&
    // 'empty' is a navigation passed on by the installed app's service worker; no script can send this mode.
    ['document', 'empty'].includes(request.headers.get('sec-fetch-dest') ?? '');
  if (!cookie) {
    // SES-009. Someone who came in through an app is already signed in, only
    // not on this site yet: ask the sign-in service once, without any screen.
    // Never after they signed out here, and never twice in a row.
    const returnTo = navigation && resumableAccountGet(request) && !request.cookies.has(askedCookie()) && !request.cookies.has(flowCookie())
      ? accountReturn(request) : null;
    // Existing signed-out pages/actions retain their own normal response.
    if (!returnTo) return next();
    const response = NextResponse.redirect(new URL(`/auth/login?${new URLSearchParams({ intent: 'renew', returnTo })}`, origin()), 303);
    response.headers.set('cache-control', noStore);
    response.cookies.set(askedCookie(), '1', { httpOnly: true, secure: secureCookie(), sameSite: 'lax', path: '/', maxAge: askedSeconds });
    return response;
  }
  // An authentic envelope whose token has expired (the browser keeps it for
  // sessionCookieSeconds). An account page renews the sign-in silently; a
  // console page shows its own sign-in state, as with no cookie. Other requests
  // keep the denial below. Never while another sign-in is pending.
  const expired = await sessionOver(cookie);
  if (expired && navigation && resumableAccountGet(request)) {
    const returnTo = accountReturn(request);
    if (returnTo && !request.cookies.has(flowCookie())) {
      const response = NextResponse.redirect(new URL(`/auth/login?${new URLSearchParams({ intent: 'renew', returnTo })}`, origin()), 303);
      response.headers.set('cache-control', noStore);
      return response;
    }
  }
  if (expired && request.method === 'GET' && !request.url.includes('?') && operatorLoginReturn(request.nextUrl.pathname) !== null &&
      !request.headers.has('rsc') && !request.headers.has('next-router-prefetch')) {
    const response = next();
    response.headers.set('cache-control', noStore);
    return response;
  }
  let renderSignedOutPage = false;
  if (resumableAccountGet(request)) {
    // Classify local expiry/malformed data before any receipt-status await.
    // A valid envelope's receipt denial must retain its existing response,
    // even if that envelope expires while its status request is held.
    try { renderSignedOutPage = normalizeWebSession(await unseal(cookie)) === null; }
    catch { renderSignedOutPage = true; }
  }
  const session = await protectedWebSession(cookie);
  if (session.state === 'active') return next();
  if (session.state === 'unavailable') {
    const waiting = { 'cache-control': noStore, 'retry-after': '30' };
    // A form is not sent again by itself, so it goes back; a page can simply be opened again.
    const page = request.method === 'GET' || request.method === 'HEAD' ? sessionUnavailablePage(waiting) : actionFailurePage('Account unavailable', 503, waiting);
    return new NextResponse(page.body, { status: page.status, headers: page.headers });
  }
  if (session.state === 'signed-out' && renderSignedOutPage) {
    // The finite account GET rechecks protectedWebSession and renders its
    // signed-out gate. This starts no OIDC flow and supplies no API authority.
    const response = next();
    response.headers.set('cache-control', noStore);
    return response;
  }
  const page = sentFrom(request);
  const response = NextResponse.redirect(new URL(page ? actionNotSavedPath(page) : '/?notice=session_ended', origin()), 303);
  response.headers.set('cache-control', noStore);
  // Do not write cookies on protected reads. A delayed denial for the old
  // cookie must not delete a fresh login that completed while status waited.
  // This cookie has no authority; expiry, explicit logout, or login replaces it.
  return response;
}

export async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  // Direct calls (tests) follow the same exclusions as the matcher below.
  if (!proxyHandlesPath(pathname)) return NextResponse.next();
  const nonce = createNonce();
  let https = false;
  try { https = origin().startsWith('https://'); } catch { /* Route handlers report missing configuration. */ }
  const policy = contentSecurityPolicy({ nonce, issuer: process.env.OIDC_ISSUER, https,
    development: process.env.NODE_ENV === 'development' });
  // Next.js extracts the nonce from the request CSP header while rendering.
  const next = () => {
    const headers = new Headers(request.headers);
    headers.set('content-security-policy', policy);
    headers.set('x-nonce', nonce); // For the root layout's no-script style.
    headers.set('x-public-path', pathname); // For the canonical address of a public page.
    return NextResponse.next({ request: { headers } });
  };
  const response = protectedPath(pathname) ? await sessionGate(request, next) : next();
  response.headers.set('content-security-policy', policy);
  const hsts = https ? strictTransportSecurity(process.env.WEB_BASE_URL) : null;
  if (hsts) response.headers.set('strict-transport-security', hsts);
  if (sharedPublicPage(request)) response.headers.set('cloudflare-cdn-cache-control', `max-age=${sharedPageSeconds}`);
  return response;
}

export const config = {
  // Every rendered document needs a fresh nonce. Hashed build output and public
  // non-document files keep their fixed headers from next.config.ts.
  matcher: ['/((?!_next/static/|_next/image|icons/|favicon\\.ico|sw\\.js|offline\\.html|manifest\\.webmanifest|robots\\.txt).*)'],
};
