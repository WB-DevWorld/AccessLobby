import { headers } from 'next/headers';
import type { SignedInRead } from './application-directory';
import { identityApi } from './current-identity';
import { isPageView, pageViewHeader } from './page-view';

/** How a directory page reads: first as anyone, then with the person's own session (null when nobody is signed in).
 * Both reads say whether a person opened the page; the API counts only the one that it answers. */
export async function directoryReads(): Promise<{ signedIn: SignedInRead; fetcher: typeof fetch }> {
  const extra = isPageView(await headers()) ? pageViewHeader : undefined;
  return {
    signedIn: path => identityApi(path, { headers: extra }).catch((error: unknown) => {
      if (error instanceof Error && error.message === 'signed_out') return null;
      throw error;
    }),
    fetcher: (input, init) => fetch(input, { ...init, headers: extra }),
  };
}
