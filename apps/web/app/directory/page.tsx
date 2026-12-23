import type { Metadata } from 'next';
import { cache } from 'react';
import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { DirectoryEntryDetails, DirectoryLogo, DirectorySignIn } from '@/components/directory-entry';
import { PublicShell } from '@/components/public-shell';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel } from '@/components/ui';
import { directoryHref, directoryQuery, getApplicationDirectory, type DirectoryApplication } from '@/lib/application-directory';
import { readSignedIn } from '@/lib/directory-session';
import { getLegalLinks } from '@/lib/legal-links';

export const dynamic = 'force-dynamic';
// The page and its metadata ask once between them.
const loadDirectory = cache((q: string, after: string | null) => getApplicationDirectory({ q, after }, readSignedIn));
type Search = Promise<{ q?: string | string[]; after?: string | string[] }>;

export async function generateMetadata({ searchParams }: { searchParams: Search }): Promise<Metadata> {
  const search = await searchParams, query = directoryQuery(search);
  const closed = query !== null && await loadDirectory(query.q, query.after) === 'sign_in';
  return { title: 'App directory', description: 'Find apps that work with your AccessLobby account.',
    // Searches, later pages and a request to sign in are not pages for a search engine.
    ...(closed || search.q !== undefined || search.after !== undefined ? { robots: { index: false, follow: true } } : {}) };
}

function DirectoryEntry({ app }: { app: DirectoryApplication }) {
  return <li><DirectoryLogo app={app} />
    <div><h2><Link href={`/directory/${app.clientId}`}>{app.name}</Link></h2><p>{app.description}</p><DirectoryEntryDetails app={app} /></div>
  </li>;
}

export default async function AppDirectory({ searchParams }: { searchParams: Search }) {
  const query = directoryQuery(await searchParams);
  const [legal, directory] = await Promise.all([getLegalLinks(), query ? loadDirectory(query.q, query.after) : null]);
  const closed = directory === 'sign_in', apps = directory && !closed ? directory.applications : [], q = query?.q ?? '';
  return <PublicShell legal={legal}>
    <header className="products-heading"><p className="eyebrow">Discovery</p><h1>App directory</h1>
      <p className="reading-lede">Apps that work with your AccessLobby account. Each one is here because its owner chose to list it.</p></header>
    <div className="directory">
      {query && !closed && (apps.length > 0 || q || query.after || !directory) && <form className="context-form directory-search" action="/directory" method="get" role="search" aria-label="Find a listed app">
        <label htmlFor="directory-search">App name</label>
        <div className="directory-search-row"><input id="directory-search" name="q" type="search" maxLength={80} defaultValue={q} />
          <button className="button button-primary" type="submit">Search</button></div>
      </form>}
      {!query ? <p className="context-alert" role="alert">This directory link is not valid. <Link className="text-link" href="/directory">See all listed apps</Link></p>
        : closed ? <DirectorySignIn />
        : !directory ? <AvailabilityPanel title="The directory could not be checked" description="Please try again." action={<RetryButton />} />
        : apps.length > 0 ? <>
          {q && <p role="status">Apps with “{q}” in their name. <Link className="text-link" href="/directory">See all listed apps</Link></p>}
          <ul className="directory-list">{apps.map(app => <DirectoryEntry key={app.clientId} app={app} />)}</ul>
          {(directory.nextCursor || query.after) && <nav className="context-actions" aria-label="Directory pages">
            {directory.nextCursor && <Link className="button button-secondary" href={directoryHref({ q, after: directory.nextCursor })}>Next page</Link>}
            {query.after && <Link className="text-link" href={directoryHref({ q, after: null })}>First page</Link>}
          </nav>}
        </>
        : q || query.after ? <div className="empty-state" role="status"><h2>{query.after ? 'No more apps' : `No listed app has “${q}” in its name`}</h2>
          <p>Check the spelling, or <Link className="text-link" href="/directory">see all listed apps</Link>.</p></div>
        : <div className="empty-state"><h2>No apps are listed yet</h2><p>An app appears here when its owner chooses to list it.</p></div>}
      <section className="directory-help" aria-labelledby="directory-help-title"><h2 id="directory-help-title">Looking for another app?</h2>
        <p>Not every app is listed. Use the sign-in link from the team that runs the app. After you sign in, <Link href="/apps">your apps page</Link> shows the apps you can see.</p>
        <p>Do you run an app? Choose to list it from its page in <Link href="/apps/manage">developer tools</Link>.</p></section>
    </div>
  </PublicShell>;
}
