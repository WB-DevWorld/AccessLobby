import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { machineDays, machineKind, machineNotices, machineStatus, parseMachineIdentities, type MachineIdentityList, type MachineOwner } from '@/lib/machine-identities';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Services and AI agents', robots: { index: false, follow: false } };
const page = '/apps/manage/agents';
const ownerName = (owner: MachineOwner) => owner.name ?? 'Yourself';

function Register({ owner, owners }: { owner: MachineOwner; owners: MachineOwner[] }) {
  return <SurfaceCard title="Register a service or AI agent" id="register">
    {owners.length > 1 && <nav className="context-actions" aria-label="Choose who it belongs to">
      {owners.map(item => <Link key={item.organizationId ?? 'person'} className={`button button-compact ${item === owner ? 'button-primary' : 'button-secondary'}`}
        aria-current={item === owner ? 'true' : undefined} href={`${page}?${new URLSearchParams({ owner: item.organizationId ?? 'me' })}#register`}>{ownerName(item)}</Link>)}
    </nav>}
    <p>{owner.name ? <>It will belong to <strong>{owner.name}</strong>. Every owner and administrator there can manage it, and you will be its responsible person.</>
      : 'It will belong to you, and only you can manage it.'}</p>
    {!owner.applications.length && !owner.name ? <p role="status">You have no apps of your own yet. A personal service or agent can use only your own apps, so <Link href="/apps/manage">connect an app</Link> first. One that belongs to an organization can also ask to use other owners’ apps.</p> :
      <ActionForm className="context-form" action={`${page}/action`} method="post" pendingLabel="Registering…" key={owner.organizationId ?? 'person'}>
        <input type="hidden" name="intent" value="create" /><input type="hidden" name="organizationId" value={owner.organizationId ?? ''} />
        <label htmlFor="agent-kind">What it is</label>
        <select id="agent-kind" name="kind"><option value="service">Service: a program that runs by itself</option><option value="ai_agent">AI agent: an AI that acts for you</option></select>
        <label htmlFor="agent-name">Name</label><input id="agent-name" name="name" required minLength={2} maxLength={80} autoComplete="off" />
        <label htmlFor="agent-purpose">What it does and why</label>
        <input id="agent-purpose" name="purpose" required minLength={10} maxLength={500} autoComplete="off" aria-describedby="agent-purpose-help" />
        <small id="agent-purpose-help">The reviewer reads this. Example: Copies new orders to accounting every night.</small>
        {owner.applications.length > 0 && <fieldset className="agent-apps"><legend>Apps it may use</legend>
          {owner.applications.map(app => <div key={app.id}><label htmlFor={`app-${app.id}`}>{app.name}</label>
            <select id={`app-${app.id}`} name={`app-${app.id}`} defaultValue={owner.applications.length === 1 ? 'read' : ''}>
              <option value="">No access</option><option value="read">Read only</option><option value="write">Read and change</option></select></div>)}
        </fieldset>}
        {owner.name && <small>To use an app of another owner, register it first. After AccessLobby approves it, ask that owner on its page.</small>}
        {owner.name && <details className="information-details"><summary>For a platform that runs many shops or sites</summary>
          <p><label htmlFor="agent-requests-apps"><input id="agent-requests-apps" type="checkbox" name="requestsApps" value="yes" aria-describedby="agent-requests-apps-help" /> It may ask for sign-in for new shops</label></p>
          <p id="agent-requests-apps-help">Only for a service. Each new shop belongs to {owner.name}, proves its own web address, and is reviewed by AccessLobby before anyone can sign in there.</p></details>}
        <label htmlFor="agent-days">Ends after</label>
        <select id="agent-days" name="days" defaultValue="90" aria-describedby="agent-days-help">{machineDays.map(days => <option value={days} key={days}>{days} days</option>)}</select>
        <small id="agent-days-help">These details cannot be edited later. To change something, stop it and register a new one.</small>
        <button className="button button-primary" type="submit">Register</button>
      </ActionForm>}
  </SurfaceCard>;
}

export default async function AgentsPage({ searchParams }: { searchParams: Promise<{ notice?: string | string[]; owner?: string | string[] }> }) {
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={page} />;
  const query = await searchParams;
  let data: MachineIdentityList | null = null, response: Response | undefined;
  try {
    response = await identityApi('/v1/machine-identities');
    if (response.ok) data = parseMachineIdentities(await response.json());
  } catch { /* An outage must not read as an empty list. */ }
  if (response?.status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={page} />;
  if (response?.status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={page} />;
  const notice = typeof query.notice === 'string' && Object.hasOwn(machineNotices, query.notice) ? machineNotices[query.notice]! : null;
  const owner = data?.owners.find(item => (item.organizationId ?? 'me') === query.owner) ?? data?.owners.find(item => item.applications.length) ?? data?.owners[0];
  return <AppShell active="apps" title="Services and AI agents" description="Programs and AI agents that use your apps with their own identity, never yours."
    actions={<Link className="button button-secondary button-compact" href="/apps/manage">Back to developer tools</Link>}>
    {notice && <p className="context-alert" role={notice.good ? 'status' : 'alert'}>{notice.text}</p>}
    {!data || !owner ? <AvailabilityPanel title="Your services and agents could not be checked" description="Nothing has changed. Try again." action={<RetryButton />} /> : <>
      <section aria-label="Your services and AI agents">
        {!data.identities.length ? <AvailabilityPanel title="No services or agents yet" description="Register one below. It works after AccessLobby approves it." /> :
          <div className="context-grid">{data.identities.map(item => { const status = machineStatus(item);
            return <SurfaceCard key={item.id} title={item.name}>
              <p><StatusBadge tone={status.tone}>{status.label}</StatusBadge></p>
              <p>{machineKind(item.kind)} · {item.owner.name ?? 'Yours'}</p>
              {!item.stoppedAt && <p>{item.state === 'expired' ? 'Ended' : 'Ends'} <LocalTime value={item.expiresAt} dateOnly /></p>}
              <p><Link className="text-link" href={`${page}/${item.id}`}>Open {item.name}</Link></p>
            </SurfaceCard>; })}</div>}
        {data.truncated && <p>The newest 100 are shown.</p>}
      </section>
      <section className="context-grid" aria-label="Register"><Register owner={owner} owners={data.owners} /></section>
    </>}
  </AppShell>;
}
