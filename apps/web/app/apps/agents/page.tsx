import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { AgentChangeCard } from '@/components/agent-change-card';
import { agentAccessLabel, agentPermissionStatus, parsePersonAgents, personAgentsPage } from '@/lib/agent-permissions';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'AI agents acting for you', robots: { index: false, follow: false } };

/** MID-004. */
export default async function PersonAgentsPage() {
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={personAgentsPage} />;
  let data: ReturnType<typeof parsePersonAgents> = null, status: number | undefined;
  try {
    const response = await identityApi('/v1/account/agents'); status = response.status;
    if (response.ok) data = parsePersonAgents(await response.json());
  } catch { /* An outage must not read as "no agents". */ }
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={personAgentsPage} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={personAgentsPage} />;
  return <AppShell active="apps" title="AI agents acting for you" description="Which agents may do things for you, where, and until when."
    actions={<Link className="button button-secondary button-compact" href="/apps/connected">Connected apps</Link>}>
    {data && data.changes.length > 0 && <section className="context-grid" aria-label="Changes waiting for your answer">{data.changes.map(item => <AgentChangeCard key={item.id} change={item} named />)}</section>}
    {!data ? <AvailabilityPanel title="Your agents could not be checked" description="Nothing has changed. Try again." action={<RetryButton />} /> :
      !data.permissions.length ? <AvailabilityPanel title="No agent acts for you" description="To let one, open the link its owner gives you. Then you choose the app, what it may do and an end date." /> :
        <section className="context-grid" aria-label="Your permissions">{data.permissions.map(item => { const status = agentPermissionStatus(item);
          return <SurfaceCard key={item.id} title={item.agent.name}>
            <p><StatusBadge tone={status.tone}>{status.label}</StatusBadge></p>{status.text && <p>{status.text}</p>}
            <dl><DataRow label="In">{item.application.name}</DataRow><DataRow label="May">{agentAccessLabel[item.access]}</DataRow>
              <DataRow label={item.endedAt ? 'Ended' : item.state === 'expired' ? 'Ended' : 'Until'}><LocalTime value={item.endedAt ?? item.expiresAt} /></DataRow></dl>
            <p><Link className="text-link" href={`${personAgentsPage}/${item.agent.id}`}>{item.endedAt ? 'Open' : 'Change or stop'} {item.agent.name}</Link></p>
          </SurfaceCard>; })}</section>}
    {data?.truncated && <p>The newest 100 are shown. Your data download has them all.</p>}
    <div className="context-actions"><Link className="text-link" href="/apps/record">What you agreed to share</Link><Link className="text-link" href="/apps/manage/agents">Agents you run yourself</Link></div>
  </AppShell>;
}
