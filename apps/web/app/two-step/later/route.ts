import { accountLoginReturn, invitationLoginReturn } from '@/lib/auth-return';
import { origin, secureCookie } from '@/lib/oidc';
import { twoStepLaterCookie, twoStepLaterSeconds } from '@/lib/two-step';

export const dynamic = 'force-dynamic';
const noStore = { 'cache-control': 'private, no-store, max-age=0' };

/** "Remind me later": hides the reminder in this browser for 7 days. It changes
 * no account setting, so it needs only a same-origin form post. */
export async function POST(request: Request) {
  const expected = origin();
  if (request.headers.get('origin') !== expected) return new Response('Origin rejected', { status: 403, headers: noStore });
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' ||
      Number(request.headers.get('content-length') ?? 0) > 512) return new Response('Invalid request', { status: 400, headers: noStore });
  const form = new URLSearchParams(await request.text().catch(() => ''));
  const known = (page: string | null) => invitationLoginReturn(page) ?? accountLoginReturn(page);
  const returnTo = known(form.get('page')) ?? known(form.get('returnTo')) ?? '/account';
  const headers = new Headers({ ...noStore, location: new URL(returnTo, expected).href });
  const cookie = [`${twoStepLaterCookie()}=yes`, 'Path=/', `Max-Age=${twoStepLaterSeconds}`, 'HttpOnly', 'SameSite=Lax', ...(secureCookie() ? ['Secure'] : [])];
  headers.append('set-cookie', cookie.join('; '));
  return new Response(null, { status: 303, headers });
}
