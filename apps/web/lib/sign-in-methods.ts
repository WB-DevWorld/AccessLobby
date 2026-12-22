import { issuer } from './oidc';
import { credentialIdentifier } from './sign-in-actions';

/**
 * Read the signed-in person's own sign-in methods from the engine's account
 * API with that person's own access token. No administrator credential is
 * involved: the engine scopes the answer to the token's subject and session.
 * Only identifiers, the person's own labels, dates and remaining recovery
 * codes are kept. Hashes, key material and other credential data are dropped.
 */
export type SignInMethodKind = 'password' | 'authenticatorApp' | 'passkey' | 'securityKey' | 'recoveryCodes';
export type SignInCredential = { id: string; label: string | null; createdAt: string | null; remainingCodes: number | null };
export type SignInMethods = { offered: SignInMethodKind[] } & Record<SignInMethodKind, SignInCredential[]>;

const kinds: Record<string, SignInMethodKind> = {
  password: 'password', otp: 'authenticatorApp', 'webauthn-passwordless': 'passkey',
  webauthn: 'securityKey', 'recovery-authn-codes': 'recoveryCodes',
};
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const READ_TIMEOUT_MS = 3_000;

function label(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  return text ? text.slice(0, 80) : null;
}

function remainingCodes(type: string, data: unknown): number | null {
  if (type !== 'recovery-authn-codes' || typeof data !== 'string' || data.length > 1024) return null;
  try {
    const value = JSON.parse(data) as unknown;
    return record(value) && Number.isSafeInteger(value.remainingCodes) && (value.remainingCodes as number) >= 0 &&
      (value.remainingCodes as number) <= 100 ? value.remainingCodes as number : null;
  } catch { return null; }
}

export function parseSignInMethods(value: unknown): SignInMethods | null {
  if (!Array.isArray(value) || value.length > 20) return null;
  const methods: SignInMethods = { offered: [], password: [], authenticatorApp: [], passkey: [], securityKey: [], recoveryCodes: [] };
  for (const container of value) {
    if (!record(container) || typeof container.type !== 'string' || !Array.isArray(container.userCredentialMetadatas) ||
        container.userCredentialMetadatas.length > 50) return null;
    const kind = kinds[container.type];
    if (!kind) continue; // Other engine credential types are not offered here.
    if (methods.offered.includes(kind)) return null;
    methods.offered.push(kind);
    for (const item of container.userCredentialMetadatas) {
      if (!record(item) || !record(item.credential)) return null;
      const credential = item.credential;
      const name = label(credential.userLabel);
      // Own-authentication policy: no federated placeholder credentials (ADR 021).
      if (!credentialIdentifier(credential.id) || credential.type !== container.type || name === undefined ||
          !(credential.createdDate === undefined || Number.isSafeInteger(credential.createdDate))) return null;
      const created = typeof credential.createdDate === 'number' ? new Date(credential.createdDate) : null;
      methods[kind].push({ id: credential.id, label: name, createdAt: created && Number.isFinite(created.getTime()) ? created.toISOString() : null,
        remainingCodes: remainingCodes(container.type, credential.credentialData) });
    }
  }
  return methods.offered.includes('password') ? methods : null;
}

/** null means unknown: the page then offers no status it cannot confirm. */
export async function readSignInMethods(accessToken: string): Promise<SignInMethods | null> {
  try {
    const configured = new URL(issuer());
    const endpoint = new URL(`${configured.href.replace(/\/$/, '')}/account/credentials`);
    if (endpoint.origin !== configured.origin) return null;
    const response = await fetch(endpoint, {
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
    if (response.status !== 200 || !(response.headers.get('content-type') ?? '').startsWith('application/json')) return null;
    const text = await response.text();
    if (text.length > 256 * 1024) return null;
    return parseSignInMethods(JSON.parse(text));
  } catch { return null; }
}

/** A second step is in use when any of these exist; recovery codes alone also count. */
export const hasSecondStep = (methods: SignInMethods) =>
  methods.authenticatorApp.length + methods.securityKey.length + methods.recoveryCodes.length > 0;

/** What an operator can use to open the console; null when nothing is set up yet. */
export function operatorVerificationMethods(methods: SignInMethods): string | null {
  const names = [methods.authenticatorApp.length && 'authenticator app', methods.securityKey.length && 'security key',
    methods.passkey.length && 'passkey', methods.recoveryCodes.length && 'a recovery code'].filter((name): name is string => !!name);
  if (!names.length) return null;
  const [first, ...rest] = names.map(name => name.startsWith('a ') ? name : `your ${name}`);
  return rest.length ? `${[first, ...rest.slice(0, -1)].join(', ')} or ${rest.at(-1)}` : first!;
}

/** Every removable credential belongs to the person whose token read it. Passwords are never removed here. */
export const removableCredential = (methods: SignInMethods, id: string) =>
  [...methods.authenticatorApp, ...methods.passkey, ...methods.securityKey, ...methods.recoveryCodes].some(item => item.id === id);
