import { cache } from 'react';
import { getCurrentAccessToken } from './current-identity';

/** The name in the person's own signed-in session, to greet them and to fill in
 * their own forms. Display only: it is never an identity and is never stored here. */
export function nameFromToken(token: string | null): string | null {
  try {
    const claims = JSON.parse(Buffer.from(token!.split('.')[1]!, 'base64url').toString('utf8')) as { name?: unknown };
    const name = typeof claims.name === 'string' ? claims.name.trim() : '';
    return name && [...name].length <= 80 && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(name) ? name : null;
  } catch { return null; }
}
export const currentPersonName = cache(async () => nameFromToken(await getCurrentAccessToken().catch(() => null)));
