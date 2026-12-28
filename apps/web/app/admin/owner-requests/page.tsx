import Link from 'next/link';
import type { ReactNode } from 'react';
import { ActionForm } from '@/components/action-form';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { ownerDecisionNotices, parseAdminOwnerRequests, type AdminOwnerRequest } from '@/lib/admin-owner-requests';
import { auditPageHref } from '@/lib/audit-tools';
import { ownerContactLabels, ownerRequestIsOpen, type OwnerContactKind, type OwnerRequestPolicy } from '@/lib/owner-requests';
import { AdminAccessState, AdminDate, AdminFrame, adminMetadata } from '../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'New owner requests · Operator console' };
const page = '/admin/owner-requests';
const runbook = 'https://github.com/WB-DevWorld/AccessLobby/blob/main/docs/runbooks/company-owner-rescue.md';
const titles: Record<AdminOwnerRequest['status'], string> = { proof: 'Proof not given yet', proven: 'Proven: write to the owner', waiting: 'Waiting for the owner',
  completed: 'Completed', undone: 'Undone by the earlier owner', withdrawn: 'Withdrawn', objected: 'Stopped by another administrator', owner_active: 'Ended: an owner signed in',
  code_refused: 'Ended: wrong code too often', declined: 'Declined', expired: 'Ran out of time' };

function Step({ request, action, label, danger, confirm }: { request: AdminOwnerRequest; action: string; label: string; danger?: boolean; confirm: string }) {
  const id = `${action}-${request.id}`;
  return <ActionForm className="context-form" method="post" action={`${page}/action`} pendingLabel="Saving…" confirmMessage={confirm}>
    <input type="hidden" name="requestId" value={request.id} /><input type="hidden" name="action" value={action} />
    <label htmlFor={`${id}-reference`}>Change reference</label>
    <input id={`${id}-reference`} name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} placeholder="ticket:123" />
    <button className={`button ${danger ? 'button-danger' : 'button-primary'}`} type="submit">{label}</button>
  </ActionForm>;
}

function NextStep({ request, policy, now }: { request: AdminOwnerRequest; policy: OwnerRequestPolicy; now: number }) {
  if (request.ownCompany) return <p>You belong to this organization, so other operators must decide.</p>;
  const blocked = request.organizationStatus !== 'active' ? 'This organization is suspended. Settle that first, or decline.'
    : request.askerStatus !== 'active' || !request.administratorSince ? 'The person who asked is not an active administrator there any more. Decline the request.' : null;
  let step: ReactNode;
  if (blocked) step = <p>{blocked}</p>;
  else if (request.status === 'proof' && request.proof.kind === 'website') step = <p>Nothing to do. The administrator adds a DNS record, and AccessLobby checks it.</p>;
  else if (request.status === 'proof' && !request.contact) step = <p>The contact was changed after the request, so it proves nothing any more. Decline the request.</p>;
  else if (request.status === 'proof') step = <>
    <p>{request.codeSentAt ? <>The code was sent on <AdminDate value={request.codeSentAt} />. Send it again only to the same address.</>
      : 'Send this code to this address, with the text in the runbook. Never give it to the person who asked.'}</p>
    <dl className="admin-detail"><DataRow label="Send to">{request.contact!.email}</DataRow><DataRow label="Code" mono>{request.contact!.code}</DataRow></dl>
    {!request.codeSentAt && <Step request={request} action="code_sent" label="Code sent" confirm="Have you sent the code to that address?" />}</>;
  else if (request.status === 'proven') step = <>
    <p>In the private sign-in console, find each owner by the sign-in account ID above. Write to the email address on it, with the text in the runbook. Record it here only after the message is sent.</p>
    <Step request={request} action="notice_sent" label="Message sent, start the wait" confirm={`Have you written to every owner? The ${policy.waitDays}-day wait starts now.`} /></>;
  else if (Date.parse(request.waitEndsAt!) > now) step = <p>Nobody can approve before <AdminDate value={request.waitEndsAt!} />. If the owner answers that they are there, decline.</p>;
  else if (request.approvedByYou) step = <p>You have approved. A different operator must approve next.</p>;
  else step = <>
    <p>Check that no owner answered the message. After {policy.approvals} approvals the administrator becomes an owner at once.</p>
    <Step request={request} action="approve" label="Approve new owner" confirm="Approve making this administrator an owner? The earlier owners stay owners." /></>;
  return <>{step}
    <details className="information-details"><summary>Decline</summary>
      <Step request={request} action="decline" label="Decline request" danger confirm="Decline this request? The organization stays as it is." />
    </details></>;
}

export default async function AdminOwnerRequestsPage({ searchParams }: { searchParams: Promise<{ notice?: string; status?: string; after?: string }> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={page} context={context} />;
  const query = await searchParams, closed = query.status === 'closed', params = new URLSearchParams();
  if (closed) params.set('status', 'closed');
  if (typeof query.after === 'string') params.set('after', query.after);
  const data = await getAdminData(`/v1/admin/owner-requests${params.size ? `?${params}` : ''}`, parseAdminOwnerRequests);
  const frame = (children: ReactNode) => <AdminFrame active="owners" title="New owner requests"
    description="Organizations whose owners cannot be reached any more.">{children}</AdminFrame>;
  if (!data) return frame(<AvailabilityPanel title="New owner requests unavailable" description="Try loading this page again." action={<RetryButton />} />);
  const notice = typeof query.notice === 'string' && Object.hasOwn(ownerDecisionNotices, query.notice) ? ownerDecisionNotices[query.notice] : null;
  const now = Date.now();
  return frame(<>
    <div className="context-actions">
      <Link className={`button button-secondary button-compact${closed ? '' : ' admin-section-active'}`} href={page} aria-current={closed ? undefined : 'page'}>Open</Link>
      <Link className={`button button-secondary button-compact${closed ? ' admin-section-active' : ''}`} href={`${page}?status=closed`} aria-current={closed ? 'page' : undefined}>Closed</Link>
      <a className="text-link" href={runbook} rel="noopener noreferrer">New owner runbook ↗</a>
      <Link className="text-link" href={auditPageHref({ targetType: 'owner_request' })}>History</Link>
    </div>
    {notice && <p className="context-alert" role={notice.role}>{notice.text}</p>}
    <p>{data.policy.approvals} different identity operators must approve each request, at least {data.policy.waitDays} days after the message to the owner. Never accept papers, names or stories instead of the proof here.</p>
    {!data.canManage && !closed && <p>Acting on a request requires an identity operator grant.</p>}
    {!data.requests.length ? <AvailabilityPanel title={closed ? 'No closed requests' : 'No open requests'}
      description={closed ? 'Completed, declined, stopped and expired requests appear here.' : 'A request appears here when an administrator asks to become an owner.'} /> :
      <section className="context-grid" aria-label={closed ? 'Closed new owner requests' : 'Open new owner requests'}>
        {data.requests.map(request => <SurfaceCard key={request.id} title={`${request.organizationName}: ${request.status === 'waiting' && Date.parse(request.waitEndsAt!) <= now ? 'Ready to approve' : titles[request.status]}`}><dl className="admin-detail">
          <DataRow label="Request number" mono>{request.id}</DataRow>
          <DataRow label="Organization"><Link className="text-link" href={`/admin/organizations/${request.organizationId}`}>{request.organizationName}</Link> · {request.people} {request.people === 1 ? 'person' : 'people'}</DataRow>
          <DataRow label="Asked by"><Link className="text-link" href={`/admin/people/${request.askedBy}`}><code>{request.askedBy}</code></Link></DataRow>
          {request.administratorSince && <DataRow label="Administrator since"><AdminDate value={request.administratorSince} /></DataRow>}
          {request.owners.map(owner => <DataRow key={owner.personId} label="Owner"><Link className="text-link" href={`/admin/people/${owner.personId}`}><code>{owner.personId}</code></Link>
            {owner.status === 'suspended' && ' · Suspended'}{owner.signInIds.map(id => <span key={id}><br />Sign-in account ID <code>{id}</code></span>)}</DataRow>)}
          <DataRow label="Proof">{request.proof.kind === 'website' ? `DNS record on ${request.proof.target}` : `Code to the ${ownerContactLabels[request.proof.target as OwnerContactKind]}`}{request.provenAt && <> · accepted <AdminDate value={request.provenAt} /></>}</DataRow>
          {request.website?.addedByAsker && <DataRow label="Take care">The person who asked added the app {request.website.name} themselves. Check that the address really belongs to the organization.</DataRow>}
          <DataRow label="Asked"><AdminDate value={request.requestedAt} /></DataRow>
          {request.notifiedAt && <DataRow label="Message to the owner"><AdminDate value={request.notifiedAt} /></DataRow>}
          <DataRow label="Approvals">{request.approvals.length} of {data.policy.approvals}</DataRow>
          {request.approvals.map(item => <DataRow key={item.by} label="Approved by"><code>{item.by}</code> · <AdminDate value={item.at} /> · {item.reference}</DataRow>)}
          {ownerRequestIsOpen(request) ? <DataRow label="Closes if unfinished"><AdminDate value={request.expiresAt} /></DataRow>
            : request.closedAt && <DataRow label="Closed"><AdminDate value={request.closedAt} /></DataRow>}
          {request.closedBy && <DataRow label="Closed by" mono>{request.closedBy}</DataRow>}
          {request.reference && <DataRow label="Change reference" mono>{request.reference}</DataRow>}
        </dl>
        {ownerRequestIsOpen(request) && data.canManage && <NextStep request={request} policy={data.policy} now={now} />}
        </SurfaceCard>)}
      </section>}
    {data.nextCursor && <Link className="button button-secondary" href={`${page}?${new URLSearchParams({ ...(closed ? { status: 'closed' } : {}), after: data.nextCursor })}`}>Next page</Link>}
  </>);
}
