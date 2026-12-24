import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { AgentChangeCard } from '@/components/agent-change-card';
import { agentAccessLabel, agentChangeLabel, agentPermissionStatus, parsePersonAgent, personAgentDays, personAgentNotices, personAgentsPage, type PersonAgent } from '@/lib/agent-permissions';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { machineId } from '@/lib/machine-identities';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'AI agent', robots: { index: false, follow: false } };

/** MID-004. One agent: what it is, what this person lets it do, and how to stop it. */
export default async function PersonAgentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string | string[] }> }) {
  const [{ id }, query, identity] = await Promise.all([params, searchParams, getCurrentIdentity()]);
  if (!machineId(id)) notFound();
  const returnTo = `${personAgentsPage}/${id}`;
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let data: PersonAgent | null = null, status: number | undefined;
  try {
    const response = await identityApi(`/v1/account/agents/${id}`); status = response.status;
    if (response.ok) data = parsePersonAgent(await response.json(), id);
  } catch { /* An outage must not read as a missing agent. */ }
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  const back = <Link className="button button-secondary button-compact" href={personAgentsPage}>All agents acting for you</Link>;
  const notice = typeof query.notice === 'string' && Object.hasOwn(personAgentNotices, query.notice) ? personAgentNotices[query.notice]! : null;
  if (!data) return <AppShell active="apps" title="AI agent" description="What it may do for you." actions={back}>
    {status === 404 ? <AvailabilityPanel title="This agent is not available" description="It may have stopped, or the link is not complete. Ask whoever gave you the link." /> :
      <AvailabilityPanel title="This agent could not be checked" description="Nothing has changed. Try again." action={<RetryButton />} />}
  </AppShell>;
  const { agent, applications, permissions } = data, open = permissions.filter(item => !item.endedAt), past = permissions.filter(item => item.endedAt),
    waiting = data.changes.filter(item => item.state === 'waiting'), answered = data.changes.filter(item => item.state !== 'waiting');
  const owner = agent.mine ? 'you' : agent.organizationName ?? 'a person, not an organization';
  return <AppShell active="apps" title={agent.name} description="AI agent" actions={back}>
    {notice && <p className="context-alert" role={notice.good ? 'status' : 'alert'}>{notice.text}</p>}
    {waiting.length > 0 && <section className="context-grid" aria-label="Changes waiting for your answer">{waiting.map(item => <AgentChangeCard key={item.id} change={item} />)}</section>}
    <section className="context-grid" aria-label="This agent and your permission">
      <SurfaceCard title="About this agent"><p>{agent.purpose}</p><dl><DataRow label="Run by">{owner[0]!.toUpperCase() + owner.slice(1)}</DataRow>
        <DataRow label="Works until"><LocalTime value={agent.expiresAt} dateOnly /></DataRow></dl>
        <p>Its owner wrote the name and purpose. Let it act for you only if you know who gave you this link.</p>
        {!agent.working && <p className="context-alert" role="status">This agent is not working now, so it cannot act for anyone.</p>}</SurfaceCard>
      {open.map(item => { const status = agentPermissionStatus(item);
        return <SurfaceCard key={item.id} title={`In ${item.application.name}`}>
          <p><StatusBadge tone={status.tone}>{status.label}</StatusBadge></p>{status.text && <p>{status.text}</p>}
          <dl><DataRow label="May">{agentAccessLabel[item.access]}</DataRow><DataRow label={item.state === 'expired' ? 'Ended' : 'Until'}><LocalTime value={item.expiresAt} /></DataRow>
            <DataRow label="Permission number" mono>{item.id}</DataRow></dl>
          <p>Give the agent this number. It works only for this agent, in this app.</p>
          {item.state !== 'expired' && <ActionForm className="context-form" action={`${personAgentsPage}/action`} method="post" pendingLabel="Stopping…">
            <input type="hidden" name="intent" value="stop" /><input type="hidden" name="agentId" value={agent.id} /><input type="hidden" name="permissionId" value={item.id} />
            <button className="button button-danger" type="submit" data-confirm={`Stop ${agent.name} in ${item.application.name}? It can no longer act for you there.`}>Stop it</button></ActionForm>}
        </SurfaceCard>; })}
      {agent.working && <SurfaceCard title={open.length ? 'Add or change' : 'Let it act for you'}>
        {!applications.length ? <p>It can act for you only in an app that you both use, and there is none yet. Sign in to the app with AccessLobby first, then open this page again.</p> :
          <ActionForm className="context-form" action={`${personAgentsPage}/action`} method="post" pendingLabel="Saving…">
            <input type="hidden" name="intent" value="allow" /><input type="hidden" name="agentId" value={agent.id} />
            <label htmlFor="agent-app">In which app</label>
            <select id="agent-app" name="clientId">{applications.map(app => <option key={app.clientId} value={app.clientId}>{app.name}{app.access === 'read' ? ' (read only)' : ''}</option>)}</select>
            <label htmlFor="agent-access">What it may do</label>
            <select id="agent-access" name="access" defaultValue="read" aria-describedby="agent-access-help"><option value="read">{agentAccessLabel.read}</option>
              {applications.some(app => app.access === 'write') && <><option value="ask">{agentAccessLabel.ask}</option><option value="write">{agentAccessLabel.write}</option></>}</select>
            <small id="agent-access-help">Never more than you may do in the app yourself. If it has to ask, each change waits on this page for your yes or no.</small>
            <label htmlFor="agent-days">Ends after</label>
            <select id="agent-days" name="days" defaultValue="7">{personAgentDays.map(days => <option key={days} value={days}>{days === 1 ? '1 day' : `${days} days`}</option>)}</select>
            <button className="button button-primary" type="submit" data-confirm={`Let ${agent.name} act for you? You can stop it here at any time. An earlier permission for the same app ends.`}>Allow</button>
          </ActionForm>}
      </SurfaceCard>}
    </section>
    <details className="information-details"><summary>What this does and does not do</summary>
      <p>The agent signs in as itself, never as you, and never sees your password. The app learns that it acts for you, and AccessLobby gives the app your limits each time it asks. The app then has to keep to them.</p>
      <p>When it has to ask before each change, the app gets your yes for that one change only, with the words you saw. It has a day to get your answer, and an hour to use a yes. AccessLobby sends no email about it, so the agent has to tell you that it asked.</p>
      <p>Disconnecting the app also ends the permission.</p></details>
    {answered.length > 0 && <SurfaceCard title="Changes it asked for"><ul className="agent-history">{answered.map(item => <li key={item.id}>
      <strong>{item.summary}</strong> · {item.application.name} · {agentChangeLabel[item.state]} · asked <LocalTime value={item.requestedAt} /></li>)}</ul></SurfaceCard>}
    {past.length > 0 && <SurfaceCard title="Earlier permissions"><ul className="agent-history">{past.map(item => <li key={item.id}>
      <strong>{item.application.name}</strong> · {agentAccessLabel[item.access]} · ended <LocalTime value={item.endedAt!} /> · {agentPermissionStatus(item).text}</li>)}</ul></SurfaceCard>}
  </AppShell>;
}
