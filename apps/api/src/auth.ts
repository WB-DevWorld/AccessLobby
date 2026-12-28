import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { Config } from './config.js';
import { accountName } from './person-names.js';

/** `issuedAt` is the token's `iat`; `authTime` is the signed OIDC
 * `auth_time` (the sign-in itself), which a refresh or SSO reuse never advances. */
export interface AuthenticatedSubject { issuer: string; subject: string; client: string; sid?: string; expiresAt?: number; issuedAt?: number;
  authTime?: number; acr?: string;
  /** Lower-case address, only when the signed token says it is verified (INV-001).
   * Matches email invitations; never an identity key and never logged. */
  verifiedEmail?: string;
  /** NAM-002: the account's own name. Null: the token says there is none. Display only. */
  accountName?: string | null }
export type VerifyToken = (token: string) => Promise<AuthenticatedSubject>;

/** The sign-in service could not be reached or did not answer yet. Worth retrying. */
export class DiscoveryUnavailable extends Error {}

export async function discovery(issuer: string, fetcher: typeof fetch = fetch) {
  let response: Response;
  let document: { issuer?: string; jwks_uri?: string };
  try {
    response = await fetcher(`${issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new DiscoveryUnavailable(`OIDC discovery unavailable (HTTP ${response.status})`);
    document = await response.json() as { issuer?: string; jwks_uri?: string };
  } catch (error) {
    if (error instanceof DiscoveryUnavailable) throw error;
    // Name the failure (for example ECONNREFUSED, EAI_AGAIN or TimeoutError) without the address.
    const cause = (error as { cause?: { code?: unknown } })?.cause?.code ?? (error as Error)?.name;
    throw new DiscoveryUnavailable(`OIDC discovery unavailable (${typeof cause === 'string' ? cause : 'error'})`, { cause: error });
  }
  // A wrong issuer or key origin is configuration, not a slow start: never retried.
  if (document.issuer !== issuer || !document.jwks_uri) throw new Error('OIDC discovery issuer mismatch');
  const jwks = new URL(document.jwks_uri);
  if (jwks.protocol !== new URL(issuer).protocol || jwks.origin !== new URL(issuer).origin) {
    throw new Error('OIDC JWKS origin mismatch');
  }
  return document.jwks_uri;
}

export interface DiscoveryWait {
  /** Total time to keep trying, in milliseconds. 0 tries once. */
  waitMs: number;
  log?: (event: Record<string, unknown>) => void;
  fetcher?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** At startup the sign-in service, its gateway or the public route to it can
 * still be starting. Keep asking (1, 2, 4, 8, then every 10 seconds) until the
 * deadline instead of exiting and letting the container restart. Only an
 * unavailable service is retried; a mismatched issuer fails at once. */
export async function awaitDiscovery(issuer: string, options: DiscoveryWait) {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const started = now();
  for (let attempt = 1; ; attempt++) {
    try {
      const jwksUri = await discovery(issuer, options.fetcher);
      if (attempt > 1) options.log?.({ event: 'oidc.discovery_ready', attempts: attempt, waitedMs: now() - started });
      return jwksUri;
    } catch (error) {
      if (!(error instanceof DiscoveryUnavailable)) throw error;
      const remaining = started + options.waitMs - now();
      if (remaining <= 0) throw error;
      const delay = Math.min(1000 * 2 ** Math.min(attempt - 1, 4), 10000, remaining);
      options.log?.({ event: 'oidc.discovery_waiting', attempt, reason: error.message, retryInMs: delay });
      await sleep(delay);
    }
  }
}

export function tokenVerifier(settings: Config, jwksUri: string,
  allowedClient?: (clientId: string) => Promise<boolean>): VerifyToken {
  const keys = createRemoteJWKSet(new URL(jwksUri));
  return async token => {
    const { payload } = await jwtVerify(token, keys, {
      issuer: settings.issuer, audience: settings.audience,
      algorithms: ['RS256'], clockTolerance: 5, requiredClaims: ['exp']
    });
    const client = payload.azp;
    const allowed = typeof client === 'string' && allowedClient
      ? await allowedClient(client) : undefined;
    return validateClaims(payload, settings, allowed);
  };
}

export function validateClaims(payload: JWTPayload, settings: Config, allowed?: boolean): AuthenticatedSubject {
  const client = payload.azp;
  // jose validates expiry/nbf but does not reject future iat without an age
  // policy. An unsupported future issue time could outlive a later cutoff.
  // Keep absent legacy iat distinct from a present invalid claim. The same
  // applies to auth_time: absent keeps the legacy iat-only cutoff, while a
  // present claim must be a current safe integer no later than iat so a
  // malformed or future sign-in time cannot pass a later person cutoff.
  const now = Math.floor(Date.now() / 1000);
  const signedAuthTime = payload.auth_time;
  if (typeof payload.sub !== 'string' || !payload.sub ||
      payload.iss !== settings.issuer || typeof client !== 'string' ||
      !(allowed ?? settings.allowedClients.includes(client)) ||
      !Number.isSafeInteger(payload.exp) || payload.exp! <= 0 ||
      (payload.iat !== undefined && (!Number.isSafeInteger(payload.iat) || payload.iat < 0 ||
        payload.iat > now + 5)) ||
      (signedAuthTime !== undefined && (!Number.isSafeInteger(signedAuthTime) || (signedAuthTime as number) < 0 || (signedAuthTime as number) > now + 5 ||
        (payload.iat !== undefined && (signedAuthTime as number) > payload.iat))) ||
      (payload.sid !== undefined && (typeof payload.sid !== 'string' || !payload.sid))) {
    // Genuine legacy absence is supported. A malformed signed session claim
    // cannot be discarded into that path and skip session-revocation checks.
    // "Issue time" covers both iat and auth_time; the message is a stable contract.
    throw new Error('Invalid subject, client, expiry, issue time or session');
  }
  const name = accountName(payload);
  return { issuer: payload.iss, subject: payload.sub, client,
    ...(name === undefined ? {} : { accountName: name }),
    ...(typeof payload.sid === 'string' ? { sid: payload.sid } : {}),
    ...(Number.isSafeInteger(payload.iat) && payload.iat! >= 0 ? { issuedAt: payload.iat } : {}),
    ...(Number.isSafeInteger(signedAuthTime) && (signedAuthTime as number) >= 0 ? { authTime: signedAuthTime as number } : {}),
    ...(typeof payload.acr === 'string' ? { acr: payload.acr } : {}),
    ...(payload.email_verified === true && typeof payload.email === 'string' && payload.email && payload.email.length <= 254
      ? { verifiedEmail: payload.email.toLowerCase() } : {}),
    expiresAt: payload.exp! };
}
