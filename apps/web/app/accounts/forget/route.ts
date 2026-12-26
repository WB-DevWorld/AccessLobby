import { NextRequest, NextResponse } from 'next/server';
import { accountsPage } from '@/lib/account-links';
import { actionFailurePage } from '@/lib/action-failure';
import { origin, sessionCookie, unseal } from '@/lib/oidc';
import { accountFromToken, accountHandle, readRememberedAccounts, rememberedAccountsCookie, writeRememberedAccounts } from '@/lib/remembered-accounts';
import { normalizeWebSession } from '@/lib/session-receipt';

export const dynamic = 'force-dynamic';
const noStore = { 'cache-control': 'private, no-store, max-age=0' };

/** Takes accounts off this browser's list. It changes no account and ends no sign-in, so the signed-in one stays. */
export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== origin()) return actionFailurePage('Origin rejected', 403, noStore);
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded' ||
      Number(request.headers.get('content-length') ?? 0) > 512) return actionFailurePage('Invalid request', 400, noStore);
  const form = new URLSearchParams(await request.text().catch(() => '')), chosen = form.get('account');
  if (form.size !== 1 || (chosen !== 'others' && !accountHandle(chosen))) return actionFailurePage('Invalid request', 400, noStore);
  const jar = request.cookies;
  let current: string | null = null;
  try { current = accountFromToken(normalizeWebSession(await unseal(jar.get(sessionCookie())!.value))?.accessToken ?? null)?.handle ?? null; } catch { /* Signed out. */ }
  const kept = (await readRememberedAccounts(jar.get(rememberedAccountsCookie())?.value))
    .filter(item => item.handle === current || (chosen !== 'others' && item.handle !== chosen));
  const response = NextResponse.redirect(new URL(`${accountsPage}?notice=forgotten`, origin()), { status: 303, headers: noStore });
  await writeRememberedAccounts(response, kept);
  return response;
}
