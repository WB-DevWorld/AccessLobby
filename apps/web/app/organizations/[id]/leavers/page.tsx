import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { OrganizationTabs } from '@/components/organization-tabs';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { departureProofText, departureQuery, departuresPath, departureStateLabels, loadDepartures, type Departure } from '@/lib/organization-departures';
import { shortPersonId } from '@/lib/member-names';
import { workspaceHref, workspaceUuid } from '@/lib/organization-workspace';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'People who left', robots: { index: false, follow: false } };
const tones = { closed: 'success', waiting: 'neutral', cannot_confirm: 'warning' } as const;

function summary({ apps }: Departure): string {
  const count = (state: string) => apps.filter(app => app.state === state).length;
  const parts = [[count('closed'), 'closed'], [count('waiting'), 'waiting'], [count('cannot_confirm'), 'to check yourself']].filter(([n]) => n);
  return apps.length ? parts.map(([n, word]) => `${n} ${word}`).join(', ') : 'No apps were connected through this organization';
}

export default async function LeaversPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id: source } = await params;
  if (!workspaceUuid(source)) notFound();
  const id = source.toLowerCase(), path = departuresPath(id), query = departureQuery(await searchParams);
  if (!query) notFound();
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={path} />;
  const loaded = await loadDepartures(id, query.person, identityApi);
  if (loaded.state === 'signed-out') return <AccountAccessState result={{ state: 'signed-out' }} returnTo={path} />;
  const frame = (children: React.ReactNode) => <AppShell active="contexts" returnTo={path} title="People who left"
    description="What ended for each person, and what each app has confirmed." personStatus={identity.person.status}
    actions={<Link className="button button-secondary button-compact" href={workspaceHref(id, 'members')!}>Back to members</Link>}>
    <OrganizationTabs id={id} active="people" />{children}</AppShell>;
  if (loaded.state === 'not-allowed') return frame(<AvailabilityPanel title="Only owners and administrators see this" description="Ask one of them what happened to someone’s access." />);
  if (loaded.state !== 'ready') return frame(<AvailabilityPanel title="This could not be loaded" description="Nothing has changed. Please try again." action={<RetryButton />} />);
  if (!loaded.departures.length) return frame(<AvailabilityPanel title="Nobody has left yet" description="When you remove someone, each app they used appears here with what it confirmed." />);
  const waiting = loaded.departures.some(item => item.apps.some(app => app.state === 'waiting'));
  return frame(<>
    {query.notice && <p className="context-alert context-success" role="status">{query.person ? 'This person was removed.' : 'They were removed.'} Below is what each app has confirmed.</p>}
    {waiting && <p className="context-actions"><Link className="button button-secondary" prefetch={false} href={departuresPath(id, query.person ? { person: query.person } : {})}>Check again</Link></p>}
    {loaded.departures.map(item => <SurfaceCard key={item.id} title={`Person ${shortPersonId(item.personId)}`}>
      <p>{item.reason === 'left' ? 'Left' : 'Was removed'} on <LocalTime value={item.endedAt} />.{item.memberAgain && ' They have joined again since.'}</p>
      <p><strong>{summary(item)}</strong></p>
      <ul className="context-list">
        <li><div><strong>AccessLobby</strong> <StatusBadge tone="success">Closed</StatusBadge></div><p>Their membership and everything it allowed here ended at once.</p></li>
        {item.apps.map(app => <li key={app.applicationId}>
          <div><strong>{app.name}</strong> <StatusBadge tone={tones[app.state]}>{departureStateLabels[app.state]}</StatusBadge></div>
          <p>{departureProofText[app.proof]}{app.at && <> Confirmed <LocalTime value={app.at} />.</>}</p>
        </li>)}
      </ul>
    </SurfaceCard>)}
    {query.person ? <p><Link className="text-link" href={path}>Everyone who left</Link></p> : <p>The latest 25 are shown. A person’s name goes when they leave, so only their ID is kept.</p>}
    <details className="information-details"><summary>What the three words mean</summary><dl>
      <dt>Closed</dt><dd>The app told us, or it asks us about every session and has been refused.</dd>
      <dt>Waiting</dt><dd>We are telling the app. This normally takes less than two minutes.</dd>
      <dt>Cannot confirm</dt><dd>We ended what we control, but the app does not report back. Check inside the app.</dd></dl></details>
  </>);
}
