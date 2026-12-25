import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { DirectoryApplicationItem, DirectoryMonogram, DirectorySignIn, organizationKind } from '@/components/directory-entry';
import { PublicShell } from '@/components/public-shell';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel } from '@/components/ui';
import { getDirectoryOrganization } from '@/lib/directory';
import { directoryReads } from '@/lib/directory-session';
import { getLegalLinks } from '@/lib/legal-links';

export const dynamic = 'force-dynamic';
type Params = Promise<{ id: string }>;
// The title and the page share one request.
const load = cache(async (id: string) => {
  const { signedIn, fetcher } = await directoryReads();
  return getDirectoryOrganization(id, signedIn, fetcher);
});

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const organization = await load((await params).id);
  // Nobody has checked who an organization is, so these pages stay out of search engines.
  const robots = { index: false, follow: true };
  return typeof organization === 'object' ? { title: organization.name, description: organization.description, robots } : { title: 'Directory', robots };
}

/** DIR-004: the public page of an organization whose owner chose to list it. */
export default async function DirectoryOrganizationPage({ params }: { params: Params }) {
  const [legal, organization] = await Promise.all([getLegalLinks(), load((await params).id)]);
  if (organization === 'missing') notFound();
  const back = <p><Link className="text-link" href="/directory">See everything listed</Link></p>;
  if (organization === 'unavailable') return <PublicShell legal={legal}><div className="directory"><h1>Directory</h1>
    <AvailabilityPanel title="This organization could not be checked" description="Please try again." action={<RetryButton />} />{back}</div></PublicShell>;
  if (organization === 'sign_in') return <PublicShell legal={legal}><div className="directory"><h1>Directory</h1><DirectorySignIn /></div></PublicShell>;
  const kind = organizationKind(organization);
  return <PublicShell legal={legal}>
    <header className="products-heading directory-app-heading"><DirectoryMonogram name={organization.name} />
      <div><p className="eyebrow">Organization</p><h1>{organization.name}</h1></div></header>
    <div className="directory">
      <p className="reading-lede">{organization.description}</p>
      {kind && <p>{kind}</p>}
      <p className="directory-entry-note">The organization wrote this about itself. AccessLobby has not checked who it is. If it pretends to be someone else, <Link className="text-link" href="/help">tell AccessLobby</Link>.</p>
      <section className="directory-group" aria-labelledby="organization-apps"><h2 id="organization-apps">Apps</h2>
        {organization.applications.length > 0 ? <ul className="directory-list">{organization.applications.map(app => <DirectoryApplicationItem key={app.clientId} app={app} />)}</ul>
          : <p>This organization has no listed apps.</p>}
        {organization.moreApplications && <p>It has more listed apps. Search for them by name in <Link className="text-link" href="/directory">the directory</Link>.</p>}
      </section>
      {back}
    </div>
  </PublicShell>;
}
