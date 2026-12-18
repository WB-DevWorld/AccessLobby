import { secureCookie } from './oidc';

export { twoStepPath, twoStepSetupHref } from './two-step-links';
/** "Remind me later" hides the prompt in this browser for this long. */
export const twoStepLaterSeconds = 7 * 24 * 60 * 60;

export type TwoStepSignIn = 'on' | 'off' | 'unknown';

/** Set at sign-in when the sign-in service said two-step sign-in is off. Holds no account data. */
export const twoStepPromptCookie = () => secureCookie() ? '__Host-al-two-step' : 'al-two-step';
export const twoStepLaterCookie = () => secureCookie() ? '__Host-al-two-step-later' : 'al-two-step-later';

/** Presentation only, never an authorization input. Anything but a clear
 * answer stays unknown, so nobody is told it is off on missing evidence. */
export function twoStepFromCredentials(value: unknown): TwoStepSignIn {
  if (!Array.isArray(value)) return 'unknown';
  const otp = value.find(item => item && typeof item === 'object' && (item as { type?: unknown }).type === 'otp') as
    { userCredentialMetadatas?: unknown } | undefined;
  if (!otp || !Array.isArray(otp.userCredentialMetadatas)) return 'unknown';
  return otp.userCredentialMetadatas.length > 0 ? 'on' : 'off';
}

/** Asks the sign-in service with the person's own token, the same way SES-007
 * ends other sessions: it can read nobody else's account and needs no
 * administrator credential. Credential secrets are never read or kept. */
export async function checkTwoStepSignIn(issuer: string, accessToken: string | null, fetcher: typeof fetch = fetch): Promise<TwoStepSignIn> {
  if (!accessToken) return 'unknown';
  try {
    const response = await fetcher(`${issuer.replace(/\/+$/, '')}/account/credentials?type=otp`, { cache: 'no-store', redirect: 'error',
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' }, signal: AbortSignal.timeout(3_000) });
    if (response.status !== 200) return 'unknown';
    return twoStepFromCredentials(await response.json());
  } catch { return 'unknown'; }
}

type CookieWriter = { cookies: { set: (name: string, value: string, options: Record<string, unknown>) => void } };
/** Records the sign-in's answer for this browser. Only "off" shows the prompt. */
export function rememberTwoStep(response: CookieWriter, state: TwoStepSignIn, seconds: number) {
  response.cookies.set(twoStepPromptCookie(), state === 'off' ? 'off' : '', {
    httpOnly: true, secure: secureCookie(), sameSite: 'lax', path: '/', maxAge: state === 'off' ? seconds : 0 });
}

/** The prompt shows only after a sign-in that said "off", and not while "Remind me later" lasts. */
export function shouldPromptTwoStep(prompt: string | undefined, later: string | undefined): boolean {
  return prompt === 'off' && later !== 'yes';
}
