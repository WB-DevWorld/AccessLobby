import { OperatorPerson } from '@/components/person-name';
import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { recoveryIsOpen, type RecoveryPolicy } from '@/lib/account-recovery';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { parseAdminRecoveryRequests, recoveryDecisionNotices, type AdminRecoveryRequest } from '@/lib/admin-recovery-requests';
import { auditPageHref } from '@/lib/audit-tools';
import { AdminAccessState, AdminDate, AdminFrame, adminMetadata } from '../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Recovery requests · Operator console' };
const page = '/admin/recovery-requests';
const runbook = 'https://github.com/WB-DevWorld/AccessLobby/blob/main/docs/runbooks/account-recovery.md';
const titles: Record<AdminRecoveryRequest['status'], string> = { requested: 'New: write to the old address', waiting: 'Waiting', approved: 'Approved: change the email',
  completed: 'Completed', cancelled: 'Stopped by the account holder', declined: 'Declined', expired: 'Ran out of time' };

function Step({ request, action, label, danger, confirm, children }: { request: AdminRecoveryRequest; action: string; label: string; danger?: boolean; confirm: string; children?: React.ReactNode }) {
  const id = `${action}-${request.id}`;
  return <ActionForm className="context-form" method="post" action={`${page}/action`} pendingLabel="Saving…" confirmMessage={confirm}>
    <input type="hidden" name="requestId" value={request.id} /><input type="hidden" name="action" value={action} />
    {children}
    <label htmlFor={`${id}-reference`}>Change reference</label>
    <input id={`${id}-reference`} name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} placeholder="ticket:123" />
    <button className={`button ${danger ? 'button-danger' : 'button-primary'}`} type="submit">{label}</button>
  </ActionForm>;
}

function NextStep({ request, policy, now }: { request: AdminRecoveryRequest; policy: RecoveryPolicy; now: number }) {
  const blocked = request.protectedOperator ? 'This person holds an operator role. Decline, and use the private operator recovery procedure.'
    : request.personStatus !== 'active' ? 'This person is suspended. Decline, or settle the suspension first.' : null;
  const waiting = request.status === 'waiting' && Date.parse(request.waitEndsAt!) > now;
  return <>
    {blocked ? <p>{blocked}</p> : request.status === 'requested' ? <>
      <p>Find the sign-in account by the ID above, never by an address someone gives you. Write to the email address on it, and record it here only after the message is sent.</p>
      <Step request={request} action="notice_sent" label="Notice sent, start the wait" confirm={`Have you written to the old email address? The ${policy.waitDays}-day wait starts now.`} /></>
      : waiting ? <p>Nobody can approve before <AdminDate value={request.waitEndsAt!} />. If the old address answers that this was not them, decline.</p>
        : request.status === 'waiting' ? (request.approvedByYou ? <p>You have approved. A different operator must approve next.</p> : <>
          <p>Type the address the person wrote to you from. It must match the one the key holder entered. We do not store it.</p>
          <Step request={request} action="approve" label="Approve recovery" confirm="Approve giving this account to the person at that address?">
            <label htmlFor={`email-${request.id}`}>New email address</label>
            <input id={`email-${request.id}`} name="newEmail" type="email" required maxLength={254} autoComplete="off" />
          </Step></>)
          : <><p>In the private sign-in console, open the account with the ID above, change its email address and delete only its old password, as the runbook says. Never remove its second step. Then record it here. This ends every earlier sign-in.</p>
            <Step request={request} action="complete" label="Email changed, complete" confirm="Is the email address already changed in the sign-in console? Every device of this person is signed out now." /></>}
    <details className="information-details"><summary>Decline</summary>
      <Step request={request} action="decline" label="Decline request" danger confirm="Decline this request? The account stays as it is." />
    </details>
  </>;
}

export default async function AdminRecoveryRequests({ searchParams }: { searchParams: Promise<{ notice?: string; status?: string; after?: string }> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={page} context={context} />;
  const query = await searchParams, closed = query.status === 'closed';
  const params = new URLSearchParams();
  if (closed) params.set('status', 'closed');
  if (typeof query.after === 'string') params.set('after', query.after);
  const data = await getAdminData(`/v1/admin/recovery-requests${params.size ? `?${params}` : ''}`, parseAdminRecoveryRequests);
  const frame = (children: React.ReactNode) => <AdminFrame active="recovery" title="Recovery requests"
    description="People who lost their email address and used a recovery key.">{children}</AdminFrame>;
  if (!data) return frame(<AvailabilityPanel title="Recovery requests unavailable" description="Try loading this page again." action={<RetryButton />} />);
  const notice = typeof query.notice === 'string' && Object.hasOwn(recoveryDecisionNotices, query.notice) ? recoveryDecisionNotices[query.notice] : null;
  const now = Date.now();
  return frame(<>
    <div className="context-actions">
      <Link className={`button button-secondary button-compact${closed ? '' : ' admin-section-active'}`} href={page} aria-current={closed ? undefined : 'page'}>Open</Link>
      <Link className={`button button-secondary button-compact${closed ? ' admin-section-active' : ''}`} href={`${page}?status=closed`} aria-current={closed ? 'page' : undefined}>Closed</Link>
      <a className="text-link" href={runbook} rel="noopener noreferrer">Recovery runbook ↗</a>
      <Link className="text-link" href={auditPageHref({ targetType: 'recovery_request' })}>Recovery history</Link>
    </div>
    {notice && <p className="context-alert" role={notice.role}>{notice.text}</p>}
    <p>{data.policy.approvals} different identity operators must approve each request, at least {data.policy.waitDays} days after the notice. Never accept a request without a recovery key.</p>
    {!data.canManage && !closed && <p>Acting on a request requires an identity operator grant.</p>}
    {!data.requests.length ? <AvailabilityPanel title={closed ? 'No closed requests' : 'No open requests'}
      description={closed ? 'Completed, declined, stopped and expired requests appear here.' : 'A request appears here when someone uses their recovery key.'} /> :
      <section className="context-grid" aria-label={closed ? 'Closed recovery requests' : 'Open recovery requests'}>
        {data.requests.map(request => <SurfaceCard key={request.id} title={titles[request.status]}><dl className="admin-detail">
          <DataRow label="Request number" mono>{request.id}</DataRow>
          <DataRow label="Person"><OperatorPerson id={request.personId} /></DataRow>
          {request.signInIds.map(id => <DataRow key={id} label="Sign-in account ID" mono>{id}</DataRow>)}
          <DataRow label="Asked"><AdminDate value={request.requestedAt} /></DataRow>
          <DataRow label="Key created"><AdminDate value={request.keySavedAt} /></DataRow>
          {request.notifiedAt && <DataRow label="Notice sent"><AdminDate value={request.notifiedAt} /></DataRow>}
          <DataRow label="Approvals">{request.approvals.length} of {data.policy.approvals}</DataRow>
          {request.approvals.map(item => <DataRow key={item.by} label="Approved by"><OperatorPerson id={item.by} /> · <AdminDate value={item.at} /> · {item.reference}</DataRow>)}
          {recoveryIsOpen(request) ? <DataRow label="Closes if unfinished"><AdminDate value={request.expiresAt} /></DataRow>
            : request.closedAt && <DataRow label="Closed"><AdminDate value={request.closedAt} /></DataRow>}
          {request.closedBy && <DataRow label="Closed by"><OperatorPerson id={request.closedBy} /></DataRow>}
          {request.reference && <DataRow label="Change reference" mono>{request.reference}</DataRow>}
        </dl>
        {recoveryIsOpen(request) && data.canManage && <NextStep request={request} policy={data.policy} now={now} />}
        </SurfaceCard>)}
      </section>}
    {data.nextCursor && <Link className="button button-secondary" href={`${page}?${new URLSearchParams({ ...(closed ? { status: 'closed' } : {}), after: data.nextCursor })}`}>Next page</Link>}
  </>);
}
