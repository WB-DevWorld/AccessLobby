import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { Config } from './config.js';

/** `issuedAt` is the token's `iat`; `authTime` is the signed OIDC
 * `auth_time` (the sign-in itself), which a refresh or SSO reuse never advances. */
export interface AuthenticatedSubject { issuer: string; subject: string; client: string; sid?: string; expiresAt?: number; issuedAt?: number;
  authTime?: number; acr?: string }
export type VerifyToken = (token: string) => Promise<AuthenticatedSubject>;

export async function discovery(issuer: string) {
  const response = await fetch(`${issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('OIDC discovery unavailable');
  const document = await response.json() as { issuer?: string; jwks_uri?: string };
  if (document.issuer !== issuer || !document.jwks_uri) throw new Error('OIDC discovery issuer mismatch');
  const jwks = new URL(document.jwks_uri);
  if (jwks.protocol !== new URL(issuer).protocol || jwks.origin !== new URL(issuer).origin) {
    throw new Error('OIDC JWKS origin mismatch');
  }
  return document.jwks_uri;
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
  return { issuer: payload.iss, subject: payload.sub, client,
    ...(typeof payload.sid === 'string' ? { sid: payload.sid } : {}),
    ...(Number.isSafeInteger(payload.iat) && payload.iat! >= 0 ? { issuedAt: payload.iat } : {}),
    ...(Number.isSafeInteger(signedAuthTime) && (signedAuthTime as number) >= 0 ? { authTime: signedAuthTime as number } : {}),
    ...(typeof payload.acr === 'string' ? { acr: payload.acr } : {}),
    expiresAt: payload.exp! };
}
