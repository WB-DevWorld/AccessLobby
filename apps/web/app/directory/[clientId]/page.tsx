import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { DirectoryApplicationItem, DirectoryEntryDetails, DirectoryLogo, DirectoryOwnerLink, DirectorySignIn } from '@/components/directory-entry';
import { PublicShell } from '@/components/public-shell';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel } from '@/components/ui';
import { applicationCategories } from '@/lib/application-categories';
import { getDirectoryApplication } from '@/lib/application-directory';
import { directoryHref } from '@/lib/directory';
import { directoryReads } from '@/lib/directory-session';
import { getLegalLinks } from '@/lib/legal-links';

export const dynamic = 'force-dynamic';
type Params = Promise<{ clientId: string }>;
// The title and the page share one request.
const load = cache(async (clientId: string) => {
  const { signedIn, fetcher } = await directoryReads();
  return getDirectoryApplication(clientId, signedIn, fetcher);
});

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const app = await load((await params).clientId);
  return typeof app === 'object' ? { title: app.name, description: app.description } : { title: 'Directory', robots: { index: false, follow: true } };
}

export default async function DirectoryApplicationPage({ params }: { params: Params }) {
  const [legal, app] = await Promise.all([getLegalLinks(), load((await params).clientId)]);
  if (app === 'missing') notFound();
  const back = <p><Link className="text-link" href="/directory">See everything listed</Link></p>;
  if (app === 'unavailable') return <PublicShell legal={legal}><div className="directory"><h1>Directory</h1>
    <AvailabilityPanel title="This app could not be checked" description="Please try again." action={<RetryButton />} />{back}</div></PublicShell>;
  if (app === 'sign_in') return <PublicShell legal={legal}><div className="directory"><h1>Directory</h1><DirectorySignIn /></div></PublicShell>;
  const long = app.longDescription;
  return <PublicShell legal={legal}>
    <header className="products-heading directory-app-heading"><DirectoryLogo app={app} />
      <div><p className="eyebrow">Directory</p><h1>{app.name}</h1></div></header>
    <div className="directory">
      <p className="reading-lede">{app.description}</p>
      <DirectoryOwnerLink organization={app.organization} />
      {app.category && <p className="directory-entry-note">Category: <Link className="text-link" href={directoryHref({ q: '', kind: 'apps', category: app.category, after: null })}>{applicationCategories[app.category]}</Link></p>}
      <DirectoryEntryDetails app={app} />
      {app.pictures.length > 0 && <section aria-labelledby="directory-pictures-title"><h2 id="directory-pictures-title" className="sr-only">Pictures of {app.name}</h2>
        <ul className="directory-pictures">{app.pictures.map(picture => <li key={picture.id}><a href={`/directory/pictures/${picture.id}`}>
          {/* eslint-disable-next-line @next/next/no-img-element -- checked and already small when the owner added it */}
          <img src={`/directory/pictures/${picture.id}`} alt={picture.description} width={picture.width} height={picture.height} loading="lazy" /></a></li>)}</ul></section>}
      {long && <section className="directory-about" aria-labelledby="directory-about-title"><h2 id="directory-about-title">About {app.name}</h2>
        {long.writtenByAi && <p className="directory-ai-note"><span className="status-badge status-neutral">Written by AI</span> From public information. The app’s owner has not reviewed it yet.</p>}
        {long.text.split('\n\n').map((paragraph, index) => <p key={index}>{paragraph}</p>)}
        {long.sources.length > 0 && <><h3>Sources</h3>
          <ul>{long.sources.map(source => <li key={source.url}><a href={source.url} rel="nofollow noreferrer">{source.title}</a> <span className="directory-host">({new URL(source.url).hostname})</span></li>)}</ul></>}
      </section>}
      {app.related.length > 0 && <section className="directory-group" aria-labelledby="directory-related-title"><h2 id="directory-related-title">Related apps</h2>
        <ul className="directory-list">{app.related.map(item => <DirectoryApplicationItem key={item.clientId} app={item} />)}</ul></section>}
      {back}
    </div>
  </PublicShell>;
}
