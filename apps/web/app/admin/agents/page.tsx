import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { auditPageHref } from '@/lib/audit-tools';
import { adminMachineNotices, adminMachineStatuses, machineAccess, machineId, machineKind, machineStatus, parseAdminMachineIdentities, type AdminMachineIdentity, type AdminMachineStatus } from '@/lib/machine-identities';
import { otherAppLabel } from '@/lib/agent-permissions';
import { AdminAccessState, AdminDate, AdminFrame, adminMetadata } from '../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Services and AI agents · Operator console' };
const labels: Record<AdminMachineStatus, string> = { requested: 'Waiting', approved: 'Approved', stopped: 'Stopped', rejected: 'Not approved' };

function Actions({ agent, review, stop }: { agent: AdminMachineIdentity; review: boolean; stop: boolean }) {
  const scope = `agent-${agent.id}`;
  return <details className="information-details"><summary>{review ? 'Decide' : 'Stop'}</summary>
    {review && <p id={scope}>Approve only if the purpose is clear, the access fits it, and you have no part in it. What you approve cannot be edited later.</p>}
    <ActionForm className="context-form" method="post" action="/admin/agents/action" pendingLabel="Saving…">
      <input type="hidden" name="id" value={agent.id} /><input type="hidden" name="expectedVersion" value={agent.version} />
      <label htmlFor={`${scope}-reference`}>Change reference</label>
      <input id={`${scope}-reference`} name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false}
        aria-describedby={review ? scope : undefined} placeholder="ticket:123" />
      <div className="context-actions">
        {review && <><button className="button button-primary" type="submit" name="decision" value="approved" disabled={!agent.approvable} data-confirm={`Approve ${agent.name}? It can then sign in with its owner’s key.`}>Approve</button>
          <button className="button button-secondary" type="submit" name="decision" value="rejected" data-confirm={`Refuse ${agent.name}? This is final. The owner can register a new one.`}>Do not approve</button></>}
        {stop && <button className="button button-danger" type="submit" name="decision" value="stop" data-confirm={`Stop ${agent.name} for good? It can no longer sign in or use any app.`}>Stop it for good</button>}
      </div>
      {review && !agent.approvable && <small>It cannot be approved now: its owner or responsible person is not active, or its end date has passed.</small>}
    </ActionForm>
  </details>;
}

export default async function AdminAgents({ searchParams }: { searchParams: Promise<{ notice?: string; status?: string; after?: string }> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo="/admin/agents" context={context} />;
  const query = await searchParams, status = adminMachineStatuses.find(item => item === query.status) ?? 'requested';
  const data = await getAdminData(`/v1/admin/machine-identities?${new URLSearchParams({ status, ...(machineId(query.after) ? { after: query.after } : {}) })}`, parseAdminMachineIdentities);
  const { reviewApplications: canReview, activateApplications: canStop } = context.access.capabilities;
  const notice = typeof query.notice === 'string' && Object.hasOwn(adminMachineNotices, query.notice) ? adminMachineNotices[query.notice]! : null;
  return <AdminFrame active="agents" title="Services and AI agents" description="Programs and AI agents that sign in with their own identity.">
    <nav className="context-actions" aria-label="Filter by decision">
      {adminMachineStatuses.map(item => <Link key={item} className={`button button-secondary button-compact${item === status ? ' admin-section-active' : ''}`}
        aria-current={item === status ? 'page' : undefined} href={`/admin/agents?status=${item}`}>{labels[item]}</Link>)}
      <Link className="text-link" href={auditPageHref({ targetType: 'machine_identity' })}>Decision history</Link>
    </nav>
    {notice && <p className="context-alert" role={notice.good ? 'status' : 'alert'}>{notice.text}</p>}
    {!canReview && status === 'requested' && <p>Deciding needs an application reviewer grant.</p>}
    {!data ? <AvailabilityPanel title="Services and agents could not be checked" description="Try loading this page again." action={<RetryButton />} /> :
      !data.identities.length ? <AvailabilityPanel title={status === 'requested' ? 'Nothing waiting' : `None ${labels[status].toLowerCase()}`}
        description={status === 'requested' ? 'New requests from app owners appear here.' : 'They appear here after a decision or a stop.'} /> :
        <section className="context-grid" aria-label={labels[status]}>{data.identities.map(agent => <SurfaceCard key={agent.id} title={agent.name}>
          <p>{agent.purpose}</p><dl className="admin-detail">
            <DataRow label="Kind">{machineKind(agent.kind)}</DataRow>
            <DataRow label="Status">{machineStatus(agent).label}</DataRow>
            <DataRow label="Owner"><Link className="text-link" href={`/admin/${agent.owner.type === 'organization' ? 'organizations' : 'people'}/${agent.owner.id}`}>{agent.owner.name ?? <code>{agent.owner.id}</code>}</Link></DataRow>
            <DataRow label="Responsible person"><Link className="text-link" href={`/admin/people/${agent.responsiblePersonId}`}><code>{agent.responsiblePersonId}</code></Link></DataRow>
            {agent.applications.map(app => <DataRow label="App" key={app.id}><Link className="text-link" href={`/admin/applications/${app.id}`}>{app.name}</Link> · {machineAccess(app.access)}</DataRow>)}
            {agent.otherApplications.map(app => <DataRow label="App of another owner" key={app.id}>{app.name} · {machineAccess(app.access)} · {otherAppLabel[app.state]}</DataRow>)}
            {!agent.requestsApps && !agent.applications.length && !agent.otherApplications.length && <DataRow label="App">None yet. Its owner asks other apps’ owners after your approval.</DataRow>}
            {agent.requestsApps && <DataRow label="New apps">May ask for sign-in for new apps of this organization. You still review each one.</DataRow>}
            <DataRow label="Ends"><AdminDate value={agent.expiresAt} /></DataRow>
            {agent.decisionReference && <DataRow label="Change reference" mono>{agent.decisionReference}</DataRow>}
          </dl>
          {((status === 'requested' && canReview) || ((status === 'requested' || status === 'approved') && canStop)) &&
            <Actions agent={agent} review={status === 'requested' && canReview} stop={canStop === true} />}
        </SurfaceCard>)}</section>}
    {data?.nextCursor && <Link className="button button-secondary" href={`/admin/agents?${new URLSearchParams({ status, after: data.nextCursor })}`}>Next page</Link>}
  </AdminFrame>;
}
