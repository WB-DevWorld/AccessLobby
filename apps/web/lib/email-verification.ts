import { decodeJwt } from 'jose';
import { getCurrentAccessToken } from './current-identity';

/** Stable public page that peers may link to. It carries no account data in its URL. */
export const emailVerificationPath = '/verify-email';
/** Document navigation only: starts the engine's own verification action. */
export const emailVerificationHref = '/auth/login?intent=verify-email';

export type EmailVerification = 'verified' | 'unverified' | 'unknown';

/** Presentation only, never an authorization input. A missing or malformed
 * claim stays unknown, so nobody is told to verify on missing evidence. */
export function emailVerificationFromToken(accessToken: string | null): EmailVerification {
  if (!accessToken) return 'unknown';
  try {
    const claim = decodeJwt(accessToken).email_verified;
    return claim === true ? 'verified' : claim === false ? 'unverified' : 'unknown';
  } catch { return 'unknown'; }
}

/** Reads the sealed session, whose token was verified when the person signed in. */
export async function currentEmailVerification(): Promise<EmailVerification> {
  try { return emailVerificationFromToken(await getCurrentAccessToken()); }
  catch { return 'unknown'; }
}
