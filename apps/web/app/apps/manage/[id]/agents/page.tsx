import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { appAccessDays, appServiceNotices, parseApplicationMachineAccess, type ApplicationMachineAccess, type AppService } from '@/lib/agent-permissions';
import { lifecycleUuid } from '@/lib/application-lifecycle';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { machineAccess, machineKind, type OtherAppState } from '@/lib/machine-identities';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Services and agents of others', robots: { index: false, follow: false } };
const labels: Record<OtherAppState, { label: string; tone: 'success' | 'neutral' | 'warning' }> = { requested: { label: 'Needs your answer', tone: 'warning' }, allowed: { label: 'Allowed', tone: 'success' },
  paused: { label: 'Paused', tone: 'warning' }, expired: { label: 'Ended', tone: 'neutral' }, refused: { label: 'Not allowed', tone: 'neutral' }, ended: { label: 'Ended', tone: 'neutral' } };

function Service({ service, action, app }: { service: AppService; action: string; app: string }) {
  const { label, tone } = labels[service.state], field = `service-${service.id}`;
  const target = <input type="hidden" name="permissionId" value={service.id} />;
  return <SurfaceCard title={service.name}>
    <p><StatusBadge tone={tone}>{label}</StatusBadge></p>
    <p>{service.purpose}</p>
    <dl><DataRow label="From">{service.organizationName}</DataRow><DataRow label="Kind">{machineKind(service.kind)}</DataRow>
      <DataRow label={service.access ? 'May do' : 'Asks to'}>{machineAccess(service.access ?? service.requestedAccess)}</DataRow>
      {service.expiresAt && <DataRow label={service.state === 'allowed' ? 'Until' : 'End date'}><LocalTime value={service.expiresAt} dateOnly /></DataRow>}
      {!service.expiresAt && <DataRow label="Asked"><LocalTime value={service.requestedAt} dateOnly /></DataRow>}</dl>
    {service.state === 'allowed' && !service.serviceWorking && <p>It has stopped or is paused on its owner’s side, so it cannot use {app} now.</p>}
    {service.state === 'paused' && <p>{app} changed owner or is not active, so this yes does not count now.</p>}
    {service.state === 'requested' && <>
      <ActionForm className="context-form" action={action} method="post" pendingLabel="Saving…">{target}<input type="hidden" name="answer" value="approved" />
        {service.requestedAccess === 'write' ? <><label htmlFor={`${field}-access`}>What it may do</label>
          <select id={`${field}-access`} name="access" defaultValue="read"><option value="read">Read only</option><option value="write">Read and change</option></select></> :
          <input type="hidden" name="access" value="read" />}
        <label htmlFor={`${field}-days`}>Ends after</label>
        <select id={`${field}-days`} name="days" defaultValue="90">{appAccessDays.map(days => <option key={days} value={days}>{days} days</option>)}</select>
        <button className="button button-primary" type="submit" data-confirm={`Let ${service.name} from ${service.organizationName} use ${app}? You can end this at any time.`}>Allow</button>
      </ActionForm>
      <ActionForm className="context-form" action={action} method="post" pendingLabel="Saving…">{target}
        <button className="button button-secondary" type="submit" name="answer" value="refused" data-confirm={`Do not allow ${service.name}? It cannot ask again for 30 days.`}>Do not allow</button>
      </ActionForm></>}
    {(service.state === 'allowed' || service.state === 'paused') && <ActionForm className="context-form" action={action} method="post" pendingLabel="Ending…">{target}
      <button className="button button-danger" type="submit" name="answer" value="ended" data-confirm={`End this now? ${service.name} can no longer use ${app}.`}>End access</button>
    </ActionForm>}
  </SurfaceCard>;
}

/** MID-003. The app's side: which services and AI agents of other organizations may use it. */
export default async function AppServicesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string | string[] }> }) {
  const [{ id }, query, identity] = await Promise.all([params, searchParams, getCurrentIdentity()]);
  if (!lifecycleUuid(id)) notFound();
  const app = `/apps/manage/${id}`, returnTo = `${app}/agents`;
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let data: ApplicationMachineAccess | null = null, status: number | undefined;
  try {
    const response = await identityApi(`/v1/applications/${id}/machine-access`); status = response.status;
    if (response.ok) data = parseApplicationMachineAccess(await response.json(), id);
  } catch { /* An outage must not read as an empty list. */ }
  if (status === 404) notFound();
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  const notice = typeof query.notice === 'string' && Object.hasOwn(appServiceNotices, query.notice) ? appServiceNotices[query.notice]! : null;
  return <AppShell active="apps" title="Services and agents of others" description={data?.application.name ?? 'Who else’s programs may use your app.'}
    actions={<Link className="button button-secondary button-compact" href={app}>Back to the app</Link>}>
    {notice && <p className="context-alert" role={notice.good ? 'status' : 'alert'}>{notice.text}</p>}
    {!data ? <AvailabilityPanel title="This could not be checked" description="Nothing has changed. Try again." action={<RetryButton />} /> :
      !data.services.length ? <AvailabilityPanel title="Nobody has asked" description="When another organization’s service or AI agent asks to use this app, you decide here." /> :
        <section className="context-grid" aria-label="Services and agents">{data.services.map(service => <Service key={service.id} service={service} action={`${returnTo}/action`} app={data.application.name} />)}</section>}
    {data?.truncated && <p>The newest 100 are shown.</p>}
    <details className="information-details"><summary>What your yes does</summary>
      <p>It lets that one service or agent use this app until the end date. It gives no person a role or entry. If the app moves to another owner, your yes ends with your ownership.</p>
      <p>For developers: your app must check every pass it receives with AccessLobby, at <code>GET /v1/machine-entry?clientId=</code> followed by this app’s client ID. The answer says who it is and whether it may read or also change things. When the answer names a person, act only on that person’s data, within what that person may do.</p>
    </details>
  </AppShell>;
}
