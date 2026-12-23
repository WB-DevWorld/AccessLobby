import type { SignedInRead } from './application-directory';
import { identityApi } from './current-identity';

/** The person's own read of the app directory (DIR-001), or null when nobody is signed in. */
export const readSignedIn: SignedInRead = path => identityApi(path).catch((error: unknown) => {
  if (error instanceof Error && error.message === 'signed_out') return null;
  throw error;
});
