import Link from 'next/link';
import { RetryButton } from '@/components/retry-button';
import { ThemeToggle } from '@/components/theme-toggle';
import { AccountAccessState, BrandMark, SkipLink } from '@/components/ui';
import { applicationLaunchLink } from '@/lib/application-launch';
import { orderApplications } from '@/lib/application-order';
import { parseAvailableApplications, type AvailableApplication } from '@/lib/applications';
import { identityApi } from '@/lib/current-identity';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Switch app', robots: { index: false, follow: false } };

/** DEV-007: other apps link here, so it opens fast: one read, and only apps this person can open now. */
export default async function SwitchPage() {
  let applications: AvailableApplication[] | null = null, status: number | undefined;
  try {
    const response = await identityApi('/v1/applications/visible'); status = response.status;
    if (response.status === 200) applications = parseAvailableApplications(await response.json());
  } catch (error) { if (error instanceof Error && error.message === 'signed_out') status = 401; }
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo="/switch" />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo="/switch" />;
  // Same order as the app list (DIR-003): favourites, recently used, then by name.
  const open = applications && orderApplications(applications).flatMap(app => { const href = applicationLaunchLink(app); return href ? [{ id: app.id, name: app.name, href }] : []; });
  return <div className="state-page">
    <SkipLink />
    <header className="state-page-header"><Link href="/account" aria-label="AccessLobby home"><BrandMark /></Link><ThemeToggle /></header>
    <main className="state-panel switch-panel" id="main-content">
      <h1>Switch app</h1>
      {!open ? <><p role="alert">Your apps could not be checked.</p><RetryButton /></> :
        !open.length ? <p>None of your apps can be opened from here yet.</p> :
          <ul className="switch-list">{open.map(app => <li key={app.id}><a href={app.href} rel="noreferrer">
            <span className="app-monogram" aria-hidden="true">{app.name.slice(0, 1).toUpperCase()}</span>{app.name}</a></li>)}</ul>}
      <Link className="text-link" href="/apps">See all apps</Link>
    </main>
  </div>;
}
