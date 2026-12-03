import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { Config } from './config.js';

export interface AuthenticatedSubject { issuer: string; subject: string; client: string; sid?: string; expiresAt?: number; issuedAt?: number; acr?: string }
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
  // Keep absent legacy iat distinct from a present invalid claim.
  if (typeof payload.sub !== 'string' || !payload.sub ||
      payload.iss !== settings.issuer || typeof client !== 'string' ||
      !(allowed ?? settings.allowedClients.includes(client)) ||
      !Number.isSafeInteger(payload.exp) || payload.exp! <= 0 ||
      (payload.iat !== undefined && (!Number.isSafeInteger(payload.iat) || payload.iat < 0 ||
        payload.iat > Math.floor(Date.now() / 1000) + 5)) ||
      (payload.sid !== undefined && (typeof payload.sid !== 'string' || !payload.sid))) {
    // Genuine legacy absence is supported. A malformed signed session claim
    // cannot be discarded into that path and skip session-revocation checks.
    throw new Error('Invalid subject, client, expiry, issue time or session');
  }
  return { issuer: payload.iss, subject: payload.sub, client,
    ...(typeof payload.sid === 'string' ? { sid: payload.sid } : {}),
    ...(Number.isSafeInteger(payload.iat) && payload.iat! >= 0 ? { issuedAt: payload.iat } : {}),
    ...(typeof payload.acr === 'string' ? { acr: payload.acr } : {}),
    expiresAt: payload.exp! };
}
