import { recordSharedSessionEnd, SharedSessionEndError } from './shared-logout';

/**
 * Ends the current account's shared sign-in in this browser, before another one starts.
 *
 * AccessLobby's own record comes first, because connected apps check it. If it
 * cannot be written nothing has changed, and the person stays signed in. Then the
 * sign-in service ends its session, with the person's own token (as SES-007), and
 * tells the apps that asked to be told. If only that second step fails, the
 * sign-in page still names the earlier account and offers "Not you?".
 */
export async function endCurrentSignIn(accessToken: string, options: { apiBase: string; issuer: string; fetcher?: typeof fetch }): Promise<boolean> {
  const fetcher = options.fetcher ?? fetch;
  try { await recordSharedSessionEnd(accessToken, options.apiBase, fetcher); }
  catch (error) {
    // A restricted account or a sign-in that already ended is refused here, and must still be able to leave.
    if (!(error instanceof SharedSessionEndError) || (error.status !== 401 && error.status !== 403)) return false;
  }
  await endSignInServiceSession(options.issuer, accessToken, fetcher);
  return true;
}

export async function endSignInServiceSession(issuer: string, accessToken: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const { sid } = JSON.parse(Buffer.from(accessToken.split('.')[1]!, 'base64url').toString('utf8')) as { sid?: unknown };
    if (typeof sid !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(sid)) return false;
    const response = await fetcher(`${issuer.replace(/\/+$/, '')}/account/sessions/${sid}`, { method: 'DELETE', cache: 'no-store', redirect: 'error',
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' }, signal: AbortSignal.timeout(5_000) });
    return response.status === 204;
  } catch { return false; }
}
