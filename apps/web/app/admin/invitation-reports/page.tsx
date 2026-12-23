import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { RetryButton } from '@/components/retry-button';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { parseInvitationReports, reportDecisionNotices, type InvitationReport } from '@/lib/admin-invitation-reports';
import { auditPageHref } from '@/lib/audit-tools';
import { invitationReportReasons } from '@/lib/invitation-links';
import { AdminAccessState, AdminDate, AdminFrame, adminMetadata } from '../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Reported invitations · Operator console' };
const path = '/admin/invitation-reports';
const statusLabel: Record<InvitationReport['status'], string> = { open: 'Waiting', no_action: 'No action needed', action_taken: 'Action taken' };
const reports = (count: number, days: number) => `${count} report${count === 1 ? '' : 's'} in ${days} days`;

function Decision({ report }: { report: InvitationReport }) {
  const scope = `report-${report.id}`;
  return <details className="information-details"><summary>Close this report</summary>
    <p id={scope}>Closing records your decision and changes nothing else. To stop an inviter, suspend them on their person page first. Never tell the organization or the inviter who reported them.</p>
    <ActionForm className="context-form" method="post" action={`${path}/action`} pendingLabel="Saving decision…">
      <input type="hidden" name="reportId" value={report.id} />
      <label htmlFor={`${scope}-reference`}>Change reference</label>
      <input id={`${scope}-reference`} name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}"
        autoCapitalize="none" spellCheck={false} aria-describedby={scope} placeholder="ticket:123" />
      <div className="context-actions">
        <button className="button button-primary" type="submit" name="outcome" value="action_taken">Close: action taken</button>
        <button className="button button-secondary" type="submit" name="outcome" value="no_action">Close: no action needed</button>
      </div>
    </ActionForm>
  </details>;
}

export default async function AdminInvitationReports({ searchParams }: { searchParams: Promise<{ notice?: string; status?: string; after?: string }> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={path} context={context} />;
  const query = await searchParams, closed = query.status === 'closed', params = new URLSearchParams();
  if (closed) params.set('status', 'closed');
  if (typeof query.after === 'string') params.set('after', query.after);
  const data = await getAdminData(`/v1/admin/invitation-reports${params.size ? `?${params}` : ''}`, parseInvitationReports);
  const frame = (children: React.ReactNode) => <AdminFrame active="reports" title="Reported invitations"
    description="Organization invitations that people reported.">{children}</AdminFrame>;
  if (!data) return frame(<AvailabilityPanel title="Reports unavailable" description="Try loading this page again." action={<RetryButton />} />);
  const notice = typeof query.notice === 'string' && Object.hasOwn(reportDecisionNotices, query.notice) ? query.notice : null;
  return frame(<>
    <div className="context-actions">
      <Link className={`button button-secondary button-compact${closed ? '' : ' admin-section-active'}`} href={path} aria-current={closed ? undefined : 'page'}>Waiting</Link>
      <Link className={`button button-secondary button-compact${closed ? ' admin-section-active' : ''}`} href={`${path}?status=closed`} aria-current={closed ? 'page' : undefined}>Closed</Link>
      <Link className="text-link" href={auditPageHref({ targetType: 'invitation_report' })}>Decision history</Link>
    </div>
    {notice && <p className="context-alert" role={['no_action', 'action_taken', 'unchanged'].includes(notice) ? 'status' : 'alert'}>{reportDecisionNotices[notice]}</p>}
    {!data.canManage && !closed && <p>Closing a report requires an identity operator grant.</p>}
    {!data.reports.length ? <AvailabilityPanel title={closed ? 'No closed reports' : 'No reports waiting'}
      description={closed ? 'Reports appear here after an operator closes them.' : 'Invitations that people report appear here.'} /> :
      <section className="context-grid" aria-label={closed ? 'Closed invitation reports' : 'Invitation reports waiting'}>
        {data.reports.map(report => <SurfaceCard key={report.id} title={invitationReportReasons[report.reason]}><dl className="admin-detail">
          <DataRow label="Status">{statusLabel[report.status]}</DataRow>
          <DataRow label="Reported"><AdminDate value={report.createdAt} /></DataRow>
          <DataRow label="Organization"><Link className="text-link" href={`/admin/organizations/${report.organization.id}`}>{report.organization.name}</Link>
            {report.organization.status === 'suspended' && ' · Suspended'}<br />Created <AdminDate value={report.organization.createdAt} /> · {reports(report.organization.reports, data.historyDays)}</DataRow>
          <DataRow label="Name the inviter gave">{report.inviter.name ?? 'None, or already erased'}</DataRow>
          <DataRow label="Inviter"><Link className="text-link" href={`/admin/people/${report.inviter.personId}`}><code>{report.inviter.personId}</code></Link>
            {report.inviter.status === 'suspended' && ' · Suspended'}<br />{reports(report.inviter.reports, data.historyDays)}</DataRow>
          <DataRow label="Reported by"><Link className="text-link" href={`/admin/people/${report.reporterPersonId}`}><code>{report.reporterPersonId}</code></Link></DataRow>
          {report.closedAt && <DataRow label="Closed"><AdminDate value={report.closedAt} /></DataRow>}
          {report.reference && <DataRow label="Change reference" mono>{report.reference}</DataRow>}
        </dl>
        {report.status === 'open' && data.canManage && <Decision report={report} />}
        </SurfaceCard>)}
      </section>}
    {data.nextCursor && <Link className="button button-secondary" href={`${path}?${new URLSearchParams({ ...(closed ? { status: 'closed' } : {}), after: data.nextCursor })}`}>Next page</Link>}
  </>);
}
