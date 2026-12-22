/**
 * Optional sign-in methods (owner decision, 12 December 2026): a person may
 * change their password, add an authenticator app, a security key or a passkey, create
 * recovery codes or remove one of their own methods. Each change is a
 * Keycloak application-initiated action (kc_action) started by the ordinary
 * OIDC route and finished on the engine's own pages, which re-authenticate
 * the person when the sign-in is older than the engine's action limit.
 *
 * This module is pure. The finite action list is the only way a kc_action
 * value reaches an authorization request: never a caller-supplied string.
 */
import { operatorLoginReturn } from './auth-return';

export const signInMethodsReturn = '/security';

export const signInActions = {
  'change-password': 'UPDATE_PASSWORD',
  'add-authenticator-app': 'CONFIGURE_TOTP',
  'add-passkey': 'webauthn-register-passwordless',
  'add-security-key': 'webauthn-register',
  'create-recovery-codes': 'CONFIGURE_RECOVERY_AUTHN_CODES',
  remove: 'delete_credential',
} as const;
export type SignInAction = keyof typeof signInActions;
export type KeycloakAction = (typeof signInActions)[SignInAction];

const credentialPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const credentialIdentifier = (value: unknown): value is string => typeof value === 'string' && credentialPattern.test(value);

/** Document-navigation link for one action; removal names one of the person's own credentials. */
export function signInActionHref(action: SignInAction, credential?: string): string {
  if (!Object.hasOwn(signInActions, action)) throw new Error('Unknown sign-in action');
  if ((action === 'remove') !== (credential !== undefined) || (credential !== undefined && !credentialIdentifier(credential))) {
    throw new Error('Invalid sign-in action credential');
  }
  return `/auth/login?${new URLSearchParams({ action, ...(credential ? { credential } : {}) })}`;
}

/** An operator without a second step sets one up from the console and comes back to the same console page. */
export const operatorSetupActions = ['add-security-key', 'add-passkey'] as const;
export type OperatorSetupAction = (typeof operatorSetupActions)[number];
export function operatorSetupHref(action: OperatorSetupAction, returnTo: unknown): string {
  if (!operatorSetupActions.includes(action)) throw new Error('Unknown operator set-up action');
  return `/auth/login?${new URLSearchParams({ action, returnTo: operatorLoginReturn(returnTo) ?? '/admin' })}`;
}

export type SignInActionRequest = { action: SignInAction; kcAction: string; credential: string | null; consoleReturn: string | null };

/**
 * Parse /auth/login?action=...: exactly one known action, a lowercase UUID
 * credential only for removal, and no other sign-in parameter. The return
 * page is fixed, except that adding a security key or passkey may name one
 * operator console page. An intent, another returnTo or an extra value is
 * refused rather than ignored.
 */
export function parseSignInAction(query: URLSearchParams): SignInActionRequest | null {
  const names = [...query.keys()];
  const action = query.get('action');
  if (query.getAll('action').length !== 1 || !action || !Object.hasOwn(signInActions, action)) return null;
  const typed = action as SignInAction;
  const fromConsole = query.has('returnTo') && operatorSetupActions.includes(typed as OperatorSetupAction);
  const allowed = typed === 'remove' ? ['action', 'credential'] : fromConsole ? ['action', 'returnTo'] : ['action'];
  if (names.some(name => !allowed.includes(name)) || names.length !== allowed.length) return null;
  const consoleReturn = fromConsole ? operatorLoginReturn(query.get('returnTo')) : null;
  if (fromConsole && !consoleReturn) return null;
  if (typed !== 'remove') return { action: typed, kcAction: signInActions[typed], credential: null, consoleReturn };
  const credential = query.get('credential');
  if (query.getAll('credential').length !== 1 || !credentialIdentifier(credential)) return null;
  return { action: typed, kcAction: `${signInActions.remove}:${credential}`, credential, consoleReturn: null };
}

/** The engine reports the processed action; only a matching, known result is shown as done. */
export function signInActionNotice(requested: unknown, reportedAction: string | null, status: string | null): string {
  if (typeof requested !== 'string') return 'sign_in_method_not_changed';
  const alias = requested.split(':', 1)[0];
  if (!Object.values(signInActions).includes(alias as KeycloakAction)) return 'sign_in_method_not_changed';
  if (status === 'cancelled') return 'sign_in_method_unchanged';
  if (status !== 'success' || reportedAction !== alias) return 'sign_in_method_not_changed';
  return ({
    UPDATE_PASSWORD: 'password_changed',
    CONFIGURE_TOTP: 'authenticator_app_added',
    'webauthn-register-passwordless': 'passkey_added',
    'webauthn-register': 'security_key_added',
    CONFIGURE_RECOVERY_AUTHN_CODES: 'recovery_codes_saved',
    delete_credential: 'sign_in_method_removed',
  } as Record<string, string>)[alias]!;
}

export const signInMethodNotices: Record<string, { text: string; role: 'status' | 'alert' }> = {
  password_changed: { text: 'Your password was changed.', role: 'status' },
  authenticator_app_added: { text: 'Two-step sign-in is on. When you sign in with your password, AccessLobby now asks for a code from your authenticator app.', role: 'status' },
  passkey_added: { text: 'Passkey added. You can now sign in with it instead of your password.', role: 'status' },
  security_key_added: { text: 'Security key added. Two-step sign-in is on: after your password, AccessLobby asks you to use your key.', role: 'status' },
  recovery_codes_saved: { text: 'Recovery codes saved. Keep them somewhere safe; each one works once.', role: 'status' },
  sign_in_method_removed: { text: 'Sign-in method removed.', role: 'status' },
  sign_in_method_unchanged: { text: 'Nothing was changed.', role: 'status' },
  sign_in_method_not_changed: { text: 'The change could not be confirmed. Check your sign-in methods below before trying again.', role: 'alert' },
  sign_in_method_unavailable: { text: 'That sign-in method is no longer on your account. Check the current list.', role: 'alert' },
  sign_in_method_person_changed: { text: 'A different account was used on the AccessLobby sign-in page, so this page was not changed. Any change applies to that other account. Sign in as yourself before changing your sign-in methods.', role: 'alert' },
};
