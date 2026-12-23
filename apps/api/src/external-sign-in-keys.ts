import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { exportJWK, generateKeyPair, type JWK } from 'jose';

/**
 * EXT-002: the outside sign-in service's own keys. The service makes them on a
 * volume that nothing else reads, so nobody creates, copies or stores them.
 *
 * Every signing key is published for at least a day before it signs, and stays
 * published after it stops, so an app that caches the public keys never sees a
 * signature it cannot check. Keys change only when the service starts.
 */
interface SigningKey { jwk: JWK; createdAt: number }
interface StoredKeys { version: 1; signingSince: number; previous: SigningKey | null; current: SigningKey; next: SigningKey; cookies: string[] }
export interface SignInKeys { jwks: { keys: JWK[] }; cookieKeys: string[] }

const day = 24 * 60 * 60 * 1000;
export const signingKeyDays = 90;

async function signingKey(now: number): Promise<SigningKey> {
  const { privateKey } = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
  return { jwk: { ...await exportJWK(privateKey), kid: randomUUID(), alg: 'RS256', use: 'sig' }, createdAt: now };
}
const cookieKey = () => randomBytes(32).toString('hex');

const validKey = (key: SigningKey | null | undefined): key is SigningKey => !!key && Number.isSafeInteger(key.createdAt) &&
  key.jwk?.kty === 'RSA' && key.jwk.alg === 'RS256' && typeof key.jwk.kid === 'string' && typeof key.jwk.d === 'string';

function stored(path: string): StoredKeys | null {
  let text: string;
  try { text = readFileSync(path, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  let keys: StoredKeys | null;
  try { keys = JSON.parse(text) as StoredKeys | null; } catch { keys = null; }
  // A damaged file stops the service. Replacing it silently would end every sign-in and hide the damage.
  if (keys?.version !== 1 || !Number.isSafeInteger(keys.signingSince) || !validKey(keys.current) || !validKey(keys.next) ||
      (keys.previous !== null && !validKey(keys.previous)) || !Array.isArray(keys.cookies) || !keys.cookies.length ||
      !keys.cookies.every(key => /^[0-9a-f]{64}$/.test(key))) throw new Error('invalid_outside_sign_in_keys');
  return keys;
}

function store(path: string, keys: StoredKeys): void {
  const next = `${path}.next`;
  writeFileSync(next, JSON.stringify(keys), { mode: 0o600 });
  chmodSync(next, 0o600);
  renameSync(next, path);
}

/** Reads the keys, makes them the first time, and moves on to the next one when the current is 90 days old. */
export async function signInKeys(path: string, now = Date.now()): Promise<SignInKeys> {
  let keys = stored(path);
  if (!keys) {
    keys = { version: 1, signingSince: now, previous: null, current: await signingKey(now), next: await signingKey(now), cookies: [cookieKey()] };
    store(path, keys);
  } else if (now - keys.signingSince >= signingKeyDays * day && now - keys.next.createdAt >= day) {
    keys = { version: 1, signingSince: now, previous: keys.current, current: keys.next, next: await signingKey(now), cookies: [cookieKey(), keys.cookies[0]!] };
    store(path, keys);
  }
  // The library signs with the first key that fits and publishes the public half of all of them.
  return { jwks: { keys: [keys.current, keys.next, ...(keys.previous ? [keys.previous] : [])].map(key => key.jwk) }, cookieKeys: keys.cookies };
}
