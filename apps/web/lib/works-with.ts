import { getDirectory } from './directory';

/** The home page may wait this long for the names of apps, and then shows itself without them. */
export const worksWithWaitMs = 500;

/**
 * Real apps, by name: only those whose owners chose the public directory. Read as
 * nobody and without the page-view mark: opening the home page is not a visit to
 * the directory. An API that is slow or silent never holds the page.
 */
export async function worksWithNames(fetcher: typeof fetch = fetch): Promise<string[]> {
  const hurried: typeof fetch = (input, init) => fetcher(input, { ...init, signal: AbortSignal.timeout(worksWithWaitMs) });
  const directory = await getDirectory({ q: '', kind: 'apps', category: null, after: null }, async () => null, hurried);
  return directory && directory !== 'sign_in' ? (directory.applications?.items ?? []).slice(0, 4).map(app => app.name) : [];
}
