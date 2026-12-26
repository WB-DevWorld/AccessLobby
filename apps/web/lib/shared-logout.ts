/** The API answered and refused; the status tells a refusal from an outage. */
export class SharedSessionEndError extends Error {
  constructor(public readonly status: number) { super('shared_logout_marker_unavailable'); }
}

/** Server-only durable marker; the issuer still ends its browser SSO session through RP logout. */
export async function recordSharedSessionEnd(accessToken: string, apiBase: string, fetcher: typeof fetch = fetch) {
  const response = await fetcher(`${apiBase.replace(/\/$/, '')}/v1/session/end`, {
    method: 'POST', headers: { authorization: `Bearer ${accessToken}` },
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (response.status === 404) return 'legacy' as const;
  // Only the contract's completed response establishes the durable marker.
  // An accepted/partial reply must not be treated as a finished session end.
  if (response.status !== 200) throw new SharedSessionEndError(response.status);
  const value = await response.json() as { contract?: string; ended?: boolean };
  if (value.contract !== 'accesslobby.browser-session.v0.1' || value.ended !== true) throw new Error('invalid_logout_marker_response');
  return 'recorded' as const;
}
