import { errors } from 'jose';
import { NextRequest, NextResponse } from 'next/server';
import { askedCookie, clearCookie, clientId, discover, flowCookie, origin, secureCookie, sessionCookie, sessionCookieSeconds, sessionOver, unseal } from '@/lib/oidc';
import { contextCookie } from '@/lib/contexts';
import { recordSharedSessionEnd } from '@/lib/shared-logout';
import { accountFromToken, readRememberedAccounts, rememberedAccountsCookie, writeRememberedAccounts } from '@/lib/remembered-accounts';
import { endWebSession, normalizeWebSession } from '@/lib/session-receipt';
/** Also for a sign-in that has just ended elsewhere: forgetting needs no authority, only the right entry. */
async function signedInAccount(cookie: string | undefined): Promise<string | null> {
  try { return accountFromToken(normalizeWebSession(await unseal(cookie!))?.accessToken ?? null)?.handle ?? null; } catch { return null; }
}
export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== origin()) return new NextResponse('Origin rejected', { status: 403 });
  const form = await request.formData();
  const scope = form.get('scope');
  if (scope !== 'current' && scope !== 'all') return new NextResponse('Choose a sign-out scope', { status: 400 });
  let destination = new URL('/', origin());
  if (scope === 'all') {
    try {
      const doc = await discover();
      const cookie = request.cookies.get(sessionCookie())?.value;
      if (cookie && process.env.API_INTERNAL_URL) {
        // An expired or undecryptable cookie carries no usable bearer, so it is
        // treated like no local session: shared sign-out still reaches the
        // issuer. This also keeps a retry after shared_logout_unavailable (which
        // cleared the cookies) working. A readable but malformed envelope or a
        // failed marker still reports that shared sign-out did not finish.
        let payload: Awaited<ReturnType<typeof unseal>> | null;
        // JRN-001: the first seconds after its end count as expired too, although it can still be read.
        try { payload = await sessionOver(cookie) ? null : await unseal(cookie); }
        catch (error) { if (!(error instanceof errors.JOSEError)) throw error; payload = null; }
        if (payload) {
          const session = normalizeWebSession(payload);
          if (!session) throw new Error('invalid_web_session');
          await recordSharedSessionEnd(session.accessToken, process.env.API_INTERNAL_URL);
        }
      }
      destination = new URL(doc.end_session_endpoint);
      destination.searchParams.set('client_id', clientId());
      destination.searchParams.set('post_logout_redirect_uri', origin());
    } catch { destination = new URL('/?error=shared_logout_unavailable', origin()); }
  }
  // Read before the session goes: only it says which remembered account this is.
  const forget = form.get('forget') === 'yes' ? await signedInAccount(request.cookies.get(sessionCookie())?.value) : null;
  // Either choice ends this website's session on the server, not only in this browser.
  await endWebSession(request.cookies.get(sessionCookie())?.value);
  const response = NextResponse.redirect(destination, 303);
  clearCookie(response, sessionCookie());
  clearCookie(response, flowCookie());
  clearCookie(response, contextCookie());
  if (forget) await writeRememberedAccounts(response, (await readRememberedAccounts(request.cookies.get(rememberedAccountsCookie())?.value)).filter(item => item.handle !== forget));
  // Signed out here means signed out here: do not sign them in again quietly, even while an app keeps them signed in.
  response.cookies.set(askedCookie(), '1', { httpOnly: true, secure: secureCookie(), sameSite: 'lax', path: '/', maxAge: sessionCookieSeconds });
  return response;
}
