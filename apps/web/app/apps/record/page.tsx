import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { agentAccessLabel, personAgentsPage } from '@/lib/agent-permissions';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { machineAccess } from '@/lib/machine-identities';
import { organizationChoicePage } from '@/lib/organization-choice';
import { parseSharingRecord, sharingRecordPage, type SharedApp } from '@/lib/sharing-record';
import { outsideAppsEnabled, sharingPath } from '@/lib/sharing-permissions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'What you agreed to share', robots: { index: false, follow: false } };

function App({ app }: { app: SharedApp }) {
  const label = app.name ?? app.clientId;
  return <SurfaceCard title={label}>
    <p><StatusBadge tone={app.disconnectedAt ? 'neutral' : 'success'}>{app.disconnectedAt ? 'Disconnected' : 'Connected'}</StatusBadge></p>
    <dl><DataRow label="First signed in"><LocalTime value={app.firstConnectedAt} dateOnly /></DataRow>
      {app.disconnectedAt && <DataRow label="Disconnected"><LocalTime value={app.disconnectedAt} dateOnly /></DataRow>}</dl>
    <h3>Your organization</h3>
    {app.organizationChoices.length ? <ul className="agent-history">{app.organizationChoices.map((choice, index) => <li key={index}>
      <strong>{choice.organizationName ? `You chose to show ${choice.organizationName}` : 'You chose to show no organization'}</strong> · <LocalTime value={choice.chosenAt} />{index > 0 && ' · replaced'}</li>)}</ul> :
      <p>You have not chosen. {app.disconnectedAt ? '' : `${label} can ask for the list of your organizations.`}</p>}
    {!app.disconnectedAt && <p><Link className="text-link" href={organizationChoicePage(app.clientId)}>Choose which organization {label} sees</Link></p>}
    {app.agentPermissions.length > 0 && <><h3>AI agents</h3>
      <ul className="agent-history">{app.agentPermissions.map(item => <li key={item.id}><strong>You let <Link className="text-link" href={`${personAgentsPage}/${item.agentId}`}>{item.agentName}</Link> act for you</strong> · {agentAccessLabel[item.access]} · <LocalTime value={item.allowedAt} />
        {item.endedAt ? <> · ended <LocalTime value={item.endedAt} /></> : <> · until <LocalTime value={item.expiresAt} /></>}</li>)}</ul></>}
  </SurfaceCard>;
}

/** CNS-006. */
export default async function SharingRecordPage() {
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={sharingRecordPage} />;
  let data: ReturnType<typeof parseSharingRecord> = null, status: number | undefined;
  try {
    const response = await identityApi('/v1/account/sharing-record'); status = response.status;
    if (response.ok) data = parseSharingRecord(await response.json());
  } catch { /* An outage must not read as "nothing shared". */ }
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={sharingRecordPage} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={sharingRecordPage} />;
  return <AppShell active="apps" title="What you agreed to share" description="Your choices for each app, with their dates."
    actions={<Link className="button button-secondary button-compact" href="/apps/connected">Connected apps</Link>}>
    {!data ? <AvailabilityPanel title="Your record could not be checked" description="Nothing has changed. Try again." action={<RetryButton />} /> : <>
      <p>When you sign in to an app with AccessLobby, it can receive your AccessLobby ID, name and email address. Everything else on this page is a choice you made.</p>
      {!data.apps.length ? <AvailabilityPanel title="Nothing shared yet" description="Apps appear here after you sign in to them with AccessLobby." action={<Link className="button button-secondary" href="/apps">Browse apps</Link>} /> :
        <section className="context-grid" aria-label="Apps and your choices">{data.apps.map(app => <App key={app.clientId} app={app} />)}</section>}
      {data.truncated && <p>The 100 most recent apps are shown. Your data download has them all.</p>}
      <details className="information-details"><summary>What this record leaves out</summary>
        <p>What you enter inside an app is that app’s own record. If you disconnected an app and signed in again later, only the newest connection is shown. The newest 20 choices are shown for each app; <Link className="text-link" href="/identity">your data download</Link> has more.</p></details>
    </>}
    <div className="context-actions"><Link className="text-link" href={personAgentsPage}>AI agents acting for you</Link>{outsideAppsEnabled() && <Link className="text-link" href={sharingPath}>What you share with outside companies</Link>}</div>
  </AppShell>;
}
