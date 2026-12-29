import { OperatorPerson } from '@/components/person-name';
import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { approvalNotices, parseOperatorApprovals, type OperatorApproval } from '@/lib/operator-approvals';
import { personRolesPath, roleName } from '@/lib/person-roles';
import { AdminAccessState, AdminDate, AdminFrame, adminMetadata } from '../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Approvals · Operator console' };

const title = (item: OperatorApproval) => item.kind === 'account_deletion' ? 'Complete an account deletion'
  : `${item.details.operation === 'grant' ? 'Grant' : 'Remove'} ${roleName(item.details.role)}`;
/** Reviewing opens the page where the same change is made; making it there approves it. */
const review = (item: OperatorApproval) => item.kind === 'account_deletion' ? '/admin/deletion-requests' : personRolesPath(item.details.personId, item.details, true);

export default async function Approvals({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo="/admin/approvals" context={context} />;
  const [data, query] = await Promise.all([getAdminData('/v1/admin/approvals', parseOperatorApprovals), searchParams]);
  const notice = typeof query.notice === 'string' && Object.hasOwn(approvalNotices, query.notice) ? query.notice : null;
  const frame = (children: React.ReactNode) => <AdminFrame active="approvals" title="Approvals" description="Changes one operator asked for that need a second.">
    {notice && <p className="context-alert" role={['withdrawn', 'declined'].includes(notice) ? 'status' : 'alert'}>{approvalNotices[notice]}</p>}{children}
    <details className="information-details"><summary>What needs a second operator</summary>
      <p>Giving someone the administrator, owner or identity operator role, or giving it for longer. Removing an owner. Completing an account deletion. The rule applies only while another person holds a role that could approve. With one such person, changes happen at once, so nobody is locked out.</p>
    </details></AdminFrame>;
  if (!data) return frame(<AvailabilityPanel title="Approvals could not be checked" description="Nothing has changed. Please try again." action={<RetryButton />} />);
  if (!data.requests.length) return frame(<AvailabilityPanel title="Nothing is waiting" description={`When a change needs a second operator, it waits here for up to ${data.approvalDays} days.`} />);
  return frame(<>
    {data.truncated && <p className="context-alert">Only the 100 oldest requests are shown.</p>}
    <section className="context-grid" aria-label="Waiting requests">{data.requests.map(item => <SurfaceCard key={item.id} title={title(item)}>
      <dl className="admin-detail">
        <DataRow label="Person"><OperatorPerson id={item.details.personId} /></DataRow>
        {item.kind === 'role_change' && item.details.operation === 'grant' && <DataRow label="Last day">{item.details.lastDay ?? 'No end date'}</DataRow>}
        <DataRow label="Asked by">{item.yours ? 'You' : <OperatorPerson id={item.requestedBy} />}</DataRow>
        <DataRow label="Asked"><AdminDate value={item.requestedAt} /></DataRow>
        <DataRow label="Lapses"><AdminDate value={item.expiresAt} /></DataRow>
        <DataRow label="Change reference" mono>{item.reference}</DataRow>
      </dl>
      {item.yours ? <p>Another operator must approve this. You can withdraw it.</p> : item.canClose ? <Link className="button button-primary" href={review(item)} aria-label={`Review: ${title(item)}`}>Review</Link> :
        <p>Your roles cannot approve this.</p>}
      {item.canClose && <details className="information-details"><summary>{item.yours ? 'Withdraw this request' : 'Decline this request'}</summary>
        <ActionForm className="context-form" method="post" action="/admin/approvals/action" pendingLabel="Saving…">
          <input type="hidden" name="approvalId" value={item.id} />
          <label htmlFor={`close-${item.id}`}>Change reference</label>
          <input id={`close-${item.id}`} name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} placeholder="ticket:123" />
          <div className="context-actions"><button className="button button-secondary" type="submit">{item.yours ? 'Withdraw request' : 'Decline request'}</button></div>
        </ActionForm></details>}
    </SurfaceCard>)}</section></>);
}
