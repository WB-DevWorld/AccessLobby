import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { RetryButton } from '@/components/retry-button';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { auditPageHref } from '@/lib/audit-tools';
import { deletionDecisionNotices, parseAdminDeletionRequests, type AdminDeletionRequest } from '@/lib/admin-deletion-requests';
import { AdminAccessState, AdminDate, AdminFrame, adminMetadata } from '../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Deletion requests · Operator console' };
const runbook = 'https://github.com/WB-DevWorld/AccessLobby/blob/main/docs/runbooks/account-deletion.md';
const statusLabel: Record<AdminDeletionRequest['status'], string> = { requested: 'Waiting', cancelled: 'Cancelled by the person', completed: 'Completed', declined: 'Declined' };

function Decision({ request }: { request: AdminDeletionRequest }) {
  const scope = `deletion-${request.id}`;
  return <details className="information-details"><summary>Complete or decline</summary>
    <p id={scope}>Before completing: follow the runbook. Give owned organizations another owner or close them, handle registered apps, then delete the sign-in account in the private sign-in console. Completing here suspends the person and ends their app sessions.</p>
    <ActionForm className="context-form" method="post" action="/admin/deletion-requests/action" pendingLabel="Saving decision…">
      <input type="hidden" name="requestId" value={request.id} />
      <label htmlFor={`${scope}-reference`}>Change reference</label>
      <input id={`${scope}-reference`} name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}"
        autoCapitalize="none" spellCheck={false} aria-describedby={scope} placeholder="ticket:123" />
      <div className="context-actions">
        <button className="button button-danger" type="submit" name="decision" value="completed" disabled={request.protectedOperator}
          data-confirm="Complete this deletion? The person is suspended and loses access to every app now.">Complete deletion</button>
        <button className="button button-secondary" type="submit" name="decision" value="declined"
          data-confirm="Decline this deletion request? The person keeps their account.">Decline</button>
      </div>
      {request.protectedOperator && <small>This person holds an operator role. Revoke it in Operator access before completing.</small>}
    </ActionForm>
  </details>;
}

export default async function AdminDeletionRequests({ searchParams }: { searchParams: Promise<{ notice?: string; status?: string; after?: string }> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo="/admin/deletion-requests" context={context} />;
  const query = await searchParams;
  const closed = query.status === 'closed';
  const params = new URLSearchParams();
  if (closed) params.set('status', 'closed');
  if (typeof query.after === 'string') params.set('after', query.after);
  const data = await getAdminData(`/v1/admin/deletion-requests${params.size ? `?${params}` : ''}`, parseAdminDeletionRequests);
  const frame = (children: React.ReactNode) => <AdminFrame active="deletions" title="Deletion requests"
    description="People who asked to delete their AccessLobby account.">{children}</AdminFrame>;
  if (!data) return frame(<AvailabilityPanel title="Deletion requests unavailable" description="Try loading this page again." action={<RetryButton />} />);
  const notice = typeof query.notice === 'string' && Object.hasOwn(deletionDecisionNotices, query.notice) ? query.notice : null;
  const now = Date.now();
  return frame(<>
    <div className="context-actions">
      <Link className={`button button-secondary button-compact${closed ? '' : ' admin-section-active'}`} href="/admin/deletion-requests" aria-current={closed ? undefined : 'page'}>Waiting</Link>
      <Link className={`button button-secondary button-compact${closed ? ' admin-section-active' : ''}`} href="/admin/deletion-requests?status=closed" aria-current={closed ? 'page' : undefined}>Closed</Link>
      <a className="text-link" href={runbook} rel="noopener noreferrer">Deletion runbook ↗</a>
      <Link className="text-link" href={auditPageHref({ targetType: 'deletion_request' })}>Deletion history</Link>
    </div>
    {notice && <p className="context-alert" role={['completed', 'declined', 'unchanged'].includes(notice) ? 'status' : 'alert'}>{deletionDecisionNotices[notice]}</p>}
    {!data.canManage && !closed && <p>Completing or declining a request requires an identity operator grant.</p>}
    {!data.requests.length ? <AvailabilityPanel title={closed ? 'No closed requests' : 'No requests waiting'}
      description={closed ? 'Completed, declined and cancelled requests appear here.' : `New requests appear here. Each must be completed or declined within ${data.dueDays} days.`} /> :
      <section className="context-grid" aria-label={closed ? 'Closed deletion requests' : 'Deletion requests waiting'}>
        {data.requests.map(request => {
          const overdue = request.status === 'requested' && Date.parse(request.dueAt) < now;
          return <SurfaceCard key={request.id} title={statusLabel[request.status]}><dl className="admin-detail">
            <DataRow label="Person"><Link className="text-link" href={`/admin/people/${request.personId}`}><code>{request.personId}</code></Link></DataRow>
            <DataRow label="Requested"><AdminDate value={request.requestedAt} /></DataRow>
            {request.status === 'requested' ? <DataRow label="Due">{overdue ? <strong>Overdue · </strong> : null}<AdminDate value={request.dueAt} /></DataRow>
              : request.closedAt && <DataRow label="Closed"><AdminDate value={request.closedAt} /></DataRow>}
            <DataRow label="Person status">{request.personStatus === 'active' ? 'Active' : 'Suspended'}</DataRow>
            <DataRow label="Organizations">{request.organizationCount} ({request.ownedOrganizationCount} as owner)</DataRow>
            <DataRow label="Registered apps">{request.applicationCount}</DataRow>
            {request.reference && <DataRow label="Change reference" mono>{request.reference}</DataRow>}
          </dl>
          {request.status === 'requested' && data.canManage && <Decision request={request} />}
          </SurfaceCard>;
        })}
      </section>}
    {data.nextCursor && <Link className="button button-secondary" href={`/admin/deletion-requests?${new URLSearchParams({ ...(closed ? { status: 'closed' } : {}), after: data.nextCursor })}`}>Next page</Link>}
  </>);
}
