import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { DirectoryVisibilitySection } from '@/components/directory-visibility';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { insightText, parseApplicationInsights, type ApplicationInsights } from '@/lib/application-insights';
import { lifecycleUuid } from '@/lib/application-lifecycle';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'App insights', robots: { index: false, follow: false } };

export default async function ApplicationInsightsPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, identity] = await Promise.all([params, getCurrentIdentity()]);
  if (!lifecycleUuid(id)) notFound();
  const app = `/apps/manage/${id}`, returnTo = `${app}/insights`;
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let data: ApplicationInsights | null = null, response: Response | undefined;
  try {
    response = await identityApi(`/v1/applications/${id}/insights`);
    if (response.ok) data = parseApplicationInsights(await response.json(), id);
  } catch { /* Never show an unavailable total as none. */ }
  if (response?.status === 404) notFound();
  if (response?.status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (response?.status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  const back = <Link className="button button-secondary button-compact" href={app}>Back to the app</Link>;
  if (!data) return <AppShell active="apps" title="App insights" description="How many people use your app, and how often they find it." actions={back}>
    {response?.status === 409
      ? <AvailabilityPanel title="No insights yet" description="Totals start once this app is active." action={<Link className="text-link" href={app}>See its connection progress</Link>} />
      : <AvailabilityPanel title="Insights could not be checked" description="The totals are unavailable right now. Try again." action={<RetryButton />} />}
  </AppShell>;
  const { totals, minimum, periodDays, directory } = data, show = (value: number | null) => insightText(value, minimum);
  return <AppShell active="apps" title="App insights" description={data.application.name} actions={back}>
    {totals.connected === 0 && totals.seen === 0 && <p role="status">Nobody has signed in to this app with AccessLobby yet. Totals appear after the first sign-ins.</p>}
    <section className="context-grid" aria-label="People using this app">
      <SurfaceCard title="People"><dl>
        <DataRow label="Connected now">{show(totals.connected)}</DataRow>
      </dl><p>People who have signed in to the app and have not disconnected it.</p></SurfaceCard>
      <SurfaceCard title={`Last ${periodDays} days`}><dl>
        <DataRow label="Signed in for the first time">{show(totals.joined)}</DataRow>
        <DataRow label={`First time, ${periodDays} days before that`}>{show(totals.joinedBefore)}</DataRow>
        <DataRow label="Used the app">{show(totals.seen)}</DataRow>
        <DataRow label="Came back">{show(totals.returned)}</DataRow>
      </dl><p>“Came back” counts people who first signed in earlier and used the app again in this period.</p></SurfaceCard>
    </section>
    <p className="hero-note">Counted <LocalTime value={data.countedAt} />.</p>
    <div className="context-actions"><Link className="text-link" href={`${app}/market`}>Compare with other apps together</Link></div>
    <details className="information-details"><summary>What these totals include</summary>
      <p>They count people whose sign-in the app checked with AccessLobby. An automatic check while someone is still signed in also counts as use. What people do inside the app is not included.</p>
      <p>Nobody is named. A total below {minimum} is shown as “Fewer than {minimum}” to protect people’s privacy. Suspended accounts are left out.</p>
    </details>
    {!directory.listed && <p className="hero-note">This app is not in the public directory now. <Link className="text-link" href={`${app}/listing`}>Choose whether to list it</Link></p>}
    {(directory.listed || Object.values(directory.current).some(total => total !== 0)) && <DirectoryVisibilitySection data={directory} subject="app" />}
  </AppShell>;
}
