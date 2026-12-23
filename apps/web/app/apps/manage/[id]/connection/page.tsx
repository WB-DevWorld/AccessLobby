import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { connectionControls, connectionCopy, connectionStateLabels, parseApplicationConnection, refusalAdvice, type ApplicationConnection, type ConnectionCheck } from '@/lib/application-connection';
import { lifecycleUuid } from '@/lib/application-lifecycle';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'App connection', robots: { index: false, follow: false } };

function Check({ check }: { check: ConnectionCheck }) {
  const copy = connectionCopy[check.id], state = connectionStateLabels[check.state];
  const advice = check.lastRefusal && refusalAdvice(check.lastRefusal.code);
  return <li>
    <div className="connection-check-heading"><h3>{copy.title}</h3><StatusBadge tone={state.tone}>{state.label}</StatusBadge></div>
    <p>{copy.text[check.state]}{check.state === 'attention' && copy.help && <> <Link className="text-link" href={copy.help}>How to fix it</Link></>}</p>
    {check.lastAcceptedAt && <p className="connection-check-time">{check.id === 'domain' ? 'Checked' : 'Last worked'} <LocalTime value={check.lastAcceptedAt} /></p>}
    {check.lastRefusal && <p className="connection-check-time">Last refused <LocalTime value={check.lastRefusal.at} />{advice ? `: ${advice}` : '.'} <code>{check.lastRefusal.code}</code></p>}
  </li>;
}

/** DEV-002: the connection as AccessLobby has seen it, for the people who manage the app. */
export default async function ApplicationConnectionPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, identity] = await Promise.all([params, getCurrentIdentity()]);
  if (!lifecycleUuid(id)) notFound();
  const app = `/apps/manage/${id}`, returnTo = `${app}/connection`;
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let data: ApplicationConnection | null = null, status: number | undefined;
  try {
    const response = await identityApi(`/v1/applications/${id}/connection`); status = response.status;
    if (response.ok) data = parseApplicationConnection(await response.json(), id);
  } catch { /* Never show an unavailable check as working or as a fault in the app. */ }
  if (status === 404) notFound();
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  const back = <Link className="button button-secondary button-compact" href={app}>Back to the app</Link>;
  if (!data) return <AppShell active="apps" title="App connection" description="How your app is using AccessLobby." actions={back}>
    <AvailabilityPanel title="The connection could not be checked" description="This says nothing about your app. Try again." action={<RetryButton />} />
  </AppShell>;
  const checks = Object.values(data.checks), attention = checks.filter(check => check.state === 'attention').length;
  const unused = data.checks.identity.state === 'not_seen';
  return <AppShell active="apps" title="App connection" description={data.application.name} actions={back}>
    <p role="status"><strong>{attention ? `${attention} ${attention === 1 ? 'check needs' : 'checks need'} attention.`
      : unused ? 'No sign-in seen yet.' : 'No problems seen.'}</strong></p>
    <section className="context-grid connection-columns" aria-label="Connection details">
      <SurfaceCard title="Checks">
        <ul className="connection-checks">{checks.map(check => <Check key={check.id} check={check} />)}</ul>
        <p><Link className="text-link" href={returnTo}>Check again</Link></p>
      </SurfaceCard>
      <SurfaceCard title="What AccessLobby can control in this app">
        <dl className="connection-controls">{connectionControls(data).map(item => <DataRow key={item.label} label={item.label}><strong>{item.answer}.</strong> {item.detail}</DataRow>)}</dl>
      </SurfaceCard>
    </section>
    <details className="information-details"><summary>What these checks can and cannot see</summary>
      <p>They use the requests your app sends to AccessLobby, recorded since <LocalTime value={data.recordedSince} /> and at most about once a minute. Nothing here visits your app.</p>
      <p>A request with a missing, expired or invalid token cannot be tied to your app, so it does not appear here. Look for it in your own server’s records.</p>
      <p>No person is named or counted.</p>
    </details>
  </AppShell>;
}
