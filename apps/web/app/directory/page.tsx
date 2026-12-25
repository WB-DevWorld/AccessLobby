import type { Metadata } from 'next';
import { cache } from 'react';
import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { DirectoryApplicationItem, DirectoryOrganizationItem, DirectorySignIn } from '@/components/directory-entry';
import { PublicShell } from '@/components/public-shell';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel } from '@/components/ui';
import { applicationCategories } from '@/lib/application-categories';
import { directoryHref, directoryQuery, getDirectory, type DirectoryKind, type DirectoryQuery } from '@/lib/directory';
import { directoryReads } from '@/lib/directory-session';
import { getLegalLinks } from '@/lib/legal-links';

export const dynamic = 'force-dynamic';
// The page and its metadata ask once between them.
const loadDirectory = cache(async (q: string, kind: DirectoryKind | null, category: string | null, after: string | null) => {
  const { signedIn, fetcher } = await directoryReads();
  return getDirectory({ q, kind, category, after }, signedIn, fetcher);
});
type Search = Promise<{ q?: string | string[]; kind?: string | string[]; category?: string | string[]; after?: string | string[] }>;

export async function generateMetadata({ searchParams }: { searchParams: Search }): Promise<Metadata> {
  const search = await searchParams, query = directoryQuery(search);
  const closed = query !== null && await loadDirectory(query.q, query.kind, query.category, query.after) === 'sign_in';
  return { title: 'Directory', description: 'Find apps that work with your AccessLobby account, and the organizations behind them.',
    // Searches, single groups, later pages and a request to sign in are not pages for a search engine.
    ...(closed || search.q !== undefined || search.kind !== undefined || search.category !== undefined || search.after !== undefined ? { robots: { index: false, follow: true } } : {}) };
}

const kinds: { kind: DirectoryKind | null; label: string }[] = [{ kind: null, label: 'All' }, { kind: 'apps', label: 'Apps' }, { kind: 'organizations', label: 'Organizations' }];

/** One group of results. An empty group says so, because the other one may not be. */
function Group({ kind, query, count, nextCursor, children }: { kind: DirectoryKind; query: DirectoryQuery; count: number; nextCursor: string | null; children: React.ReactNode }) {
  const title = kind === 'apps' ? 'Apps' : 'Organizations', noun = title.toLowerCase(), id = `directory-${kind}`;
  const place = query.category ? ` in ${applicationCategories[query.category]}` : '';
  return <section className="directory-group" aria-labelledby={id}><h2 id={id}>{title}</h2>
    {kind === 'organizations' && count > 0 && <p className="directory-entry-note">Organizations describe themselves. AccessLobby has not checked who they are.</p>}
    {count > 0 ? <ul className="directory-list">{children}</ul>
      : <p>{query.after ? `No more ${noun}.` : query.q ? `No listed ${noun} match “${query.q}”${place}.` : `No ${noun} are listed${place} yet.`}</p>}
    {(nextCursor || query.after) && <nav className="context-actions" aria-label={`${title} pages`}>
      {nextCursor && <Link className="button button-secondary" href={directoryHref({ q: query.q, kind, category: query.category, after: nextCursor })}>{query.after ? `Next ${noun}` : `More ${noun}`}</Link>}
      {query.after && <Link className="text-link" href={directoryHref({ q: query.q, kind, category: query.category, after: null })}>First page</Link>}
    </nav>}
  </section>;
}

export default async function DirectoryPage({ searchParams }: { searchParams: Search }) {
  const query = directoryQuery(await searchParams);
  const [legal, directory] = await Promise.all([getLegalLinks(), query ? loadDirectory(query.q, query.kind, query.category, query.after) : null]);
  const closed = directory === 'sign_in', { applications: apps, organizations } = directory && !closed ? directory : { applications: null, organizations: null };
  const empty = !apps?.items.length && !organizations?.items.length, bare = !!query && !query.q && !query.kind;
  return <PublicShell legal={legal}>
    <header className="products-heading"><p className="eyebrow">Discovery</p><h1>Directory</h1>
      <p className="reading-lede">Apps that work with your AccessLobby account, and organizations that use it. Each one is here because its owner chose to list it.</p></header>
    <div className="directory">
      {query && !closed && !(bare && directory && empty) && <>
        <form className="context-form directory-search" action="/directory" method="get" role="search" aria-label="Search the directory">
          <label htmlFor="directory-search">Search apps and organizations</label>
          <div className="directory-search-row"><input id="directory-search" name="q" type="search" maxLength={80} defaultValue={query.q} />
            <button className="button button-primary" type="submit">Search</button></div>
          {query.kind !== 'organizations' && <><label htmlFor="directory-category">App category</label>
            <select id="directory-category" name="category" defaultValue={query.category ?? ''}><option value="">Any category</option>
              {Object.entries(applicationCategories).map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select></>}
          {query.kind && <input type="hidden" name="kind" value={query.kind} />}
        </form>
        <nav className="directory-kinds" aria-label="Show">{kinds.map(({ kind, label }) => <Link key={label} href={directoryHref({ q: query.q, kind, category: kind === 'apps' ? query.category : null, after: null })}
          className="button button-secondary button-compact" aria-current={kind === query.kind ? 'page' : undefined}>{label}</Link>)}</nav></>}
      {!query ? <p className="context-alert" role="alert">This directory link is not valid. <Link className="text-link" href="/directory">See everything listed</Link></p>
        : closed ? <DirectorySignIn />
        : !directory ? <AvailabilityPanel title="The directory could not be checked" description="Please try again." action={<RetryButton />} />
        : bare && empty ? <div className="empty-state"><h2>Nothing is listed yet</h2><p>An app or organization appears here when its owner chooses to list it.</p></div>
        : query.q && !query.category && !query.after && empty ? <div className="empty-state" role="status"><h2>Nothing listed matches “{query.q}”</h2>
          <p>Try fewer words, or <Link className="text-link" href="/directory">see everything listed</Link>.</p></div>
        : <>
          {(query.q || query.category) && <p role="status">{query.q ? `Results for “${query.q}”` : 'Apps'}{query.category && ` in ${applicationCategories[query.category]}`}. <Link className="text-link" href="/directory">See everything listed</Link></p>}
          {apps && <Group kind="apps" query={query} count={apps.items.length} nextCursor={apps.nextCursor}>
            {apps.items.map(app => <DirectoryApplicationItem key={app.clientId} app={app} />)}</Group>}
          {organizations && <Group kind="organizations" query={query} count={organizations.items.length} nextCursor={organizations.nextCursor}>
            {organizations.items.map(item => <DirectoryOrganizationItem key={item.id} organization={item} />)}</Group>}
        </>}
      <section className="directory-help" aria-labelledby="directory-help-title"><h2 id="directory-help-title">Looking for something else?</h2>
        <p>Not every app or organization is listed. To use an app that is not here, use the sign-in link from the team that runs it. After you sign in, <Link href="/apps">your apps page</Link> shows the apps you can see.</p>
        <p>Do you run an app? Choose to list it from its page in <Link href="/apps/manage">developer tools</Link>. Owners can list an organization from <Link href="/contexts">its page</Link>.</p></section>
    </div>
  </PublicShell>;
}
