import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { RetryButton } from '@/components/retry-button';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { auditPageHref } from '@/lib/audit-tools';
import { deletionDecisionNotices, deletionFulfilmentNotices, parseAdminDeletionRequests, type AdminDeletionRequest, type DeletionFulfilment } from '@/lib/admin-deletion-requests';
import { AdminAccessState, AdminDate, AdminFrame, adminMetadata } from '../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Deletion requests · Operator console' };
const runbook = 'https://github.com/WB-DevWorld/AccessLobby/blob/main/docs/runbooks/account-deletion.md';
const statusLabel: Record<AdminDeletionRequest['status'], string> = { requested: 'Waiting', cancelled: 'Cancelled by the person', completed: 'Completed', declined: 'Declined' };

const removalLabel: Record<DeletionFulfilment['state'], string> = {
  iam_pending: 'Waiting for confirmation', review_required: 'Needs review', verified: 'Verified removed',
  legacy_unknown: 'Not recorded (completed before removals were tracked)',
};
const successNotices = ['completed', 'declined', 'unchanged', 'waiting', 'binding_confirmed', 'verified', 'captured', 'fulfilment_unchanged'];

/** DAT-002: the sign-in removal, kept apart from the decision. Apps keep their own data either way. */
function Removal({ request, canManage }: { request: AdminDeletionRequest; canManage: boolean }) {
  const fulfilment = request.fulfilment;
  if (!fulfilment) return null;
  const scope = `removal-${request.id}`, confirmed = fulfilment.bindings.filter(binding => binding.confirmedAt).length;
  const reason = fulfilment.state === 'review_required' ? (fulfilment.unboundLink
    ? 'This person has a sign-in link that was not captured. Capture the current links, then remove and confirm it.'
    : 'No sign-in link was found for this person. Check the private sign-in console by hand and record what you found in the ticket.')
    : fulfilment.state === 'legacy_unknown' ? 'Capture this person’s sign-in links, then remove and confirm each one.' : null;
  const canCapture = canManage && (fulfilment.state === 'legacy_unknown' || fulfilment.state === 'review_required');
  return <section className="admin-removal" aria-labelledby={`${scope}-title`}>
    <h3 id={`${scope}-title`}>Sign-in removal</h3>
    <p><strong>{removalLabel[fulfilment.state]}</strong>
      {fulfilment.bindings.length > 0 && fulfilment.state !== 'legacy_unknown' && <> · {confirmed} of {fulfilment.bindings.length} confirmed</>}
      {fulfilment.verifiedAt && <> · <AdminDate value={fulfilment.verifiedAt} /></>}</p>
    {reason && <p id={`${scope}-reason`}>{reason}</p>}
    {fulfilment.bindings.length > 0 && <ul className="admin-binding-list">
      {fulfilment.bindings.map(binding => {
        const id = `${scope}-${binding.issuer}-${binding.subject}`.replace(/[^A-Za-z0-9_-]/g, '-');
        return <li key={`${binding.issuer} ${binding.subject}`}>
          <dl className="admin-detail">
            <DataRow label="Issuer" mono>{binding.issuer}</DataRow>
            <DataRow label="Subject" mono>{binding.subject}</DataRow>
            <DataRow label="Removal">{binding.confirmedAt ? <>Confirmed · <AdminDate value={binding.confirmedAt} /> · <code>{binding.confirmation}</code></> : 'Not confirmed yet'}</DataRow>
          </dl>
          {!binding.confirmedAt && canManage && fulfilment.state !== 'legacy_unknown' &&
            <ActionForm className="context-form" method="post" action="/admin/deletion-requests/fulfilment" pendingLabel="Recording removal…">
              <input type="hidden" name="requestId" value={request.id} />
              <input type="hidden" name="intent" value="confirm" />
              <input type="hidden" name="issuer" value={binding.issuer} />
              <input type="hidden" name="subject" value={binding.subject} />
              <label htmlFor={`${id}-confirmation`}>Removal reference</label>
              <input id={`${id}-confirmation`} name="confirmation" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}"
                autoCapitalize="none" spellCheck={false} aria-describedby={`${id}-help`} placeholder="kc:2026-12-22-user-deleted" />
              <small id={`${id}-help`}>Record this only after you deleted the user with exactly this subject in the private sign-in console. Never match by email address.</small>
              <div className="context-actions"><button className="button button-secondary" type="submit">Confirm removed</button></div>
            </ActionForm>}
        </li>;
      })}
    </ul>}
    {canCapture && <ActionForm className="context-form" method="post" action="/admin/deletion-requests/fulfilment" pendingLabel="Capturing links…">
      <input type="hidden" name="requestId" value={request.id} />
      <input type="hidden" name="intent" value="capture" />
      <label htmlFor={`${scope}-reference`}>Change reference</label>
      <input id={`${scope}-reference`} name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}"
        autoCapitalize="none" spellCheck={false} aria-describedby={reason ? `${scope}-reason` : undefined} placeholder="ticket:123" />
      <div className="context-actions"><button className="button button-secondary" type="submit">Capture current sign-in links</button></div>
    </ActionForm>}
    <small>Connected apps keep their own data. This record does not show that any app deleted it.</small>
  </section>;
}

function Decision({ request }: { request: AdminDeletionRequest }) {
  const scope = `deletion-${request.id}`;
  const second = request.secondPerson, wait = second?.waiting;
  return <>{wait ? <p className="context-alert" role="note">{wait.yours ? 'You asked to complete this.' : <>Operator <code>{wait.requestedBy}</code> asked to complete this, reference {wait.reference}.</>} {wait.yours ? 'Another identity operator must also complete it before ' : 'Completing it as the second operator finishes it. The request lapses '}<AdminDate value={wait.expiresAt} />.</p>
    : second?.required && <p>Completing takes two identity operators. The first one asks; nothing changes until the second completes it.</p>}
  <details className="information-details"><summary>Complete or decline</summary>
    <p id={scope}>Before completing: follow the runbook. Give owned organizations another owner and handle registered apps. Completing here suspends the person, ends their app sessions and lists their sign-in bindings under Removals to verify.</p>
    <ActionForm className="context-form" method="post" action="/admin/deletion-requests/action" pendingLabel="Saving decision…">
      <input type="hidden" name="requestId" value={request.id} />
      <label htmlFor={`${scope}-reference`}>Change reference</label>
      <input id={`${scope}-reference`} name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}"
        autoCapitalize="none" spellCheck={false} aria-describedby={scope} placeholder="ticket:123" />
      <div className="context-actions">
        <button className="button button-danger" type="submit" name="decision" value="completed" disabled={request.protectedOperator || (second?.required === true && wait?.yours === true)}
          data-confirm={second?.required && !wait ? 'Ask a second operator to complete this deletion? Nothing changes until they do.' : 'Complete this deletion? The person is suspended and loses access to every app now.'}>{second?.required && !wait ? 'Ask to complete' : 'Complete deletion'}</button>
        <button className="button button-secondary" type="submit" name="decision" value="declined"
          data-confirm="Decline this deletion request? The person keeps their account.">Decline</button>
      </div>
      {request.protectedOperator && <small>This person holds an operator role. Revoke it in Operator access before completing.</small>}
    </ActionForm>
  </details></>;
}

export default async function AdminDeletionRequests({ searchParams }: { searchParams: Promise<{ notice?: string; status?: string; after?: string }> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo="/admin/deletion-requests" context={context} />;
  const query = await searchParams;
  const tab = query.status === 'closed' ? 'closed' : query.status === 'unverified' ? 'unverified' : 'requested';
  const closed = tab !== 'requested';
  const params = new URLSearchParams();
  if (closed) params.set('status', tab);
  if (typeof query.after === 'string') params.set('after', query.after);
  const data = await getAdminData(`/v1/admin/deletion-requests${params.size ? `?${params}` : ''}`, parseAdminDeletionRequests);
  const frame = (children: React.ReactNode) => <AdminFrame active="deletions" title="Deletion requests"
    description="People who asked to delete their AccessLobby account.">{children}</AdminFrame>;
  if (!data) return frame(<AvailabilityPanel title="Deletion requests unavailable" description="Try loading this page again." action={<RetryButton />} />);
  const notices = tab === 'unverified' ? deletionFulfilmentNotices : deletionDecisionNotices;
  const notice = typeof query.notice === 'string' && Object.hasOwn(notices, query.notice) ? query.notice : null;
  const now = Date.now();
  return frame(<>
    <div className="context-actions">
      {([['requested', 'Waiting', ''], ['unverified', 'Removals to verify', '?status=unverified'], ['closed', 'Closed', '?status=closed']] as const).map(([key, label, href]) =>
        <Link key={key} className={`button button-secondary button-compact${tab === key ? ' admin-section-active' : ''}`} href={`/admin/deletion-requests${href}`}
          aria-current={tab === key ? 'page' : undefined}>{label}</Link>)}
      <a className="text-link" href={runbook} rel="noopener noreferrer">Deletion runbook ↗</a>
      <Link className="text-link" href={auditPageHref({ targetType: 'deletion_request' })}>Deletion history</Link>
    </div>
    {notice && <p className="context-alert" role={successNotices.includes(notice) ? 'status' : 'alert'}>{notices[notice]}</p>}
    {!data.canManage && tab !== 'closed' && <p>{tab === 'requested' ? 'Completing or declining a request' : 'Recording a removal'} requires an identity operator grant.</p>}
    {tab === 'unverified' && <p>Completed requests whose sign-in account is not yet confirmed removed, oldest first. Each binding needs its own removal reference.</p>}
    {!data.requests.length ? <AvailabilityPanel title={tab === 'closed' ? 'No closed requests' : tab === 'unverified' ? 'No removals waiting' : 'No requests waiting'}
      description={tab === 'closed' ? 'Completed, declined and cancelled requests appear here.' : tab === 'unverified'
        ? 'Every completed request has its sign-in removal verified.' : `New requests appear here. Each must be completed or declined within ${data.dueDays} days.`} /> :
      <section className="context-grid" aria-label={tab === 'closed' ? 'Closed deletion requests' : tab === 'unverified' ? 'Removals to verify' : 'Deletion requests waiting'}>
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
          <Removal request={request} canManage={data.canManage} />
          </SurfaceCard>;
        })}
      </section>}
    {data.nextCursor && <Link className="button button-secondary" href={`/admin/deletion-requests?${new URLSearchParams({ ...(closed ? { status: tab } : {}), after: data.nextCursor })}`}>Next page</Link>}
  </>);
}
