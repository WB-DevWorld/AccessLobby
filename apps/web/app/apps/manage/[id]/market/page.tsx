import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { insightText } from '@/lib/application-insights';
import { lifecycleUuid } from '@/lib/application-lifecycle';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { marketHasFigures, parseMarketInsights, type MarketFigures, type MarketInsights } from '@/lib/market-insights';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Market insights', robots: { index: false, follow: false } };

/** INS-002. */
export default async function MarketInsightsPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, identity] = await Promise.all([params, getCurrentIdentity()]);
  if (!lifecycleUuid(id)) notFound();
  const app = `/apps/manage/${id}`, returnTo = `${app}/market`;
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let data: MarketInsights | null = null, status: number | undefined;
  try {
    const response = await identityApi(`/v1/applications/${id}/market`); status = response.status;
    if (response.ok) data = parseMarketInsights(await response.json(), id);
  } catch { /* Never show an unavailable figure as none. */ }
  if (status === 404) notFound();
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  const back = <Link className="button button-secondary button-compact" href={`${app}/insights`}>This app’s insights</Link>;
  if (!data) return <AppShell active="apps" title="Market insights" description="How your app compares with other apps together." actions={back}>
    {status === 409 ? <AvailabilityPanel title="No insights yet" description="They start once this app is active." action={<Link className="text-link" href={app}>See its connection progress</Link>} /> :
      <AvailabilityPanel title="Market insights could not be checked" description="The figures are unavailable right now. Try again." action={<RetryButton />} />}
  </AppShell>;
  const { market, own, minimum, periodDays, minimumOwners, rounding } = data;
  const percent = (value: number | null) => value === null ? 'Not enough people yet' : `About ${value}%`;
  const card = (title: string, figures: MarketFigures, show: (value: number | null) => string) => <SurfaceCard title={title}><dl>
    <DataRow label="Used an app">{show(figures.seen)}</DataRow>
    <DataRow label="Signed in for the first time">{show(figures.joined)}</DataRow>
    <DataRow label={`First time, ${periodDays} days before that`}>{show(figures.joinedBefore)}</DataRow>
    <DataRow label="Of those who used it, came back">{percent(figures.returnedShare)}</DataRow></dl></SurfaceCard>;
  return <AppShell active="apps" title="Market insights" description={`${data.application.name} · last ${periodDays} days`} actions={back}>
    {!marketHasFigures(data) && <p role="status">There are not enough other apps on AccessLobby yet to show a comparison without pointing at one of them. The figures appear here by themselves once there are.</p>}
    <section className="context-grid" aria-label="Your app and other apps">
      {card('Your app', own, value => insightText(value, minimum))}
      {card('Other apps together', market, value => value === null ? 'Not enough apps yet' : `About ${value.toLocaleString('en-GB')} people`)}
    </section>
    <p className="hero-note">Counted <LocalTime value={data.countedAt} />.</p>
    <details className="information-details"><summary>How these figures protect people and apps</summary>
      <p>“Other apps” leaves out every app you manage. A figure appears only when it covers people from at least {minimumOwners} other owners and no single owner has more than half of them. It is rounded to the nearest {rounding}. No app, owner or person is named.</p>
      <p>They count people whose sign-in an app checked with AccessLobby. Sales, visits and what people do inside apps are not known here.</p>
    </details>
  </AppShell>;
}
