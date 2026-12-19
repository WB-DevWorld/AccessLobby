import { secureCookie } from './oidc';

export { twoStepPath, twoStepSetupHref } from './two-step-links';
/** "Remind me later" hides the prompt in this browser for this long. */
export const twoStepLaterSeconds = 7 * 24 * 60 * 60;

export type TwoStepSignIn = 'on' | 'off' | 'unknown';

/** Set at sign-in when the sign-in service said two-step sign-in is off. Holds no account data. */
export const twoStepPromptCookie = () => secureCookie() ? '__Host-al-two-step' : 'al-two-step';
export const twoStepLaterCookie = () => secureCookie() ? '__Host-al-two-step-later' : 'al-two-step-later';

/** The second steps the sign-in flow asks for (ADR 035): an authenticator app,
 * a security key or a recovery code. A passkey is a first step, so it does not count. */
const secondSteps = ['otp', 'webauthn', 'recovery-authn-codes'];

/** Presentation only, never an authorization input. Anything but a clear
 * answer stays unknown, so nobody is told it is off on missing evidence. */
export function twoStepFromCredentials(value: unknown): TwoStepSignIn {
  if (!Array.isArray(value)) return 'unknown';
  let answered = false;
  for (const item of value) {
    if (!item || typeof item !== 'object' || !secondSteps.includes((item as { type?: unknown }).type as string)) continue;
    const saved = (item as { userCredentialMetadatas?: unknown }).userCredentialMetadatas;
    if (!Array.isArray(saved)) return 'unknown';
    if (saved.length > 0) return 'on';
    if ((item as { type?: unknown }).type === 'otp') answered = true;
  }
  return answered ? 'off' : 'unknown';
}

/** Asks the sign-in service with the person's own token, the same way SES-007
 * ends other sessions: it can read nobody else's account and needs no
 * administrator credential. Credential secrets are never read or kept. */
export async function checkTwoStepSignIn(issuer: string, accessToken: string | null, fetcher: typeof fetch = fetch): Promise<TwoStepSignIn> {
  if (!accessToken) return 'unknown';
  try {
    const response = await fetcher(`${issuer.replace(/\/+$/, '')}/account/credentials`, { cache: 'no-store', redirect: 'error',
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' }, signal: AbortSignal.timeout(3_000) });
    if (response.status !== 200) return 'unknown';
    return twoStepFromCredentials(await response.json());
  } catch { return 'unknown'; }
}

type CookieWriter = { cookies: { set: (name: string, value: string, options: Record<string, unknown>) => void } };

/** A short first name for the reminder's greeting, from the verified ID token.
 * Letters, marks, spaces, apostrophes and hyphens only; anything else gives no name. */
export function greetingName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const first = value.trim().split(/\s+/u)[0] ?? '';
  return /^[\p{L}\p{M}'’-]{1,40}$/u.test(first) ? first : null;
}

/** Records the sign-in's answer for this browser. Only "off" shows the prompt.
 * The person's own first name may ride along so the reminder can greet them;
 * the cookie is httpOnly and lives only in the browser they signed in with. */
export function rememberTwoStep(response: CookieWriter, state: TwoStepSignIn, seconds: number, name?: string | null) {
  const greeting = state === 'off' ? greetingName(name) : null;
  const value = state !== 'off' ? '' : greeting ? `off.${Buffer.from(greeting, 'utf8').toString('base64url')}` : 'off';
  response.cookies.set(twoStepPromptCookie(), value, {
    httpOnly: true, secure: secureCookie(), sameSite: 'lax', path: '/', maxAge: state === 'off' ? seconds : 0 });
}

const promptOff = (prompt: string | undefined) => prompt === 'off' || /^off\.[A-Za-z0-9_-]{1,80}$/.test(prompt ?? '');

/** The prompt shows only after a sign-in that said "off", and not while "Remind me later" lasts. */
export function shouldPromptTwoStep(prompt: string | undefined, later: string | undefined): boolean {
  return promptOff(prompt) && later !== 'yes';
}

/** The first name stored with "off", re-checked on the way out; null when absent or unusable. */
export function twoStepGreeting(prompt: string | undefined): string | null {
  if (!promptOff(prompt) || prompt === 'off') return null;
  try { return greetingName(Buffer.from(prompt!.slice(4), 'base64url').toString('utf8')); } catch { return null; }
}
