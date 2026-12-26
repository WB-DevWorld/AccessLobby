import Link from 'next/link';
import { notFound } from 'next/navigation';
import { MemberName } from '@/components/member-name';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { loadAccessReport, reportSourceLabel, type AccessReportRow } from '@/lib/access-report';
import { capabilityLabels } from '@/lib/company-access';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { workspacePath, workspaceUuid } from '@/lib/organization-workspace';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Who has access', robots: { index: false, follow: false } };
const roleLabels = { owner: 'Owner', administrator: 'Administrator', member: 'Member' } as const;

function Person({ org, row }: { org: string; row: AccessReportRow }) {
  const status = row.participant ? (row.participant.kind === 'guest' ? 'Guest' : `Supplier${row.participant.supplierName ? `: ${row.participant.supplierName}` : ''}`) : null;
  return <><MemberName organizationId={org} id={row.personId} /><br />{roleLabels[row.role]}{row.job && <> · {row.job}</>}
    {status && <><br />{status} until <LocalTime value={row.participant!.endsAt} /></>}</>;
}

/** RPT-001: one page with everyone's access in every app of the organization, and a CSV of the same. */
export default async function AccessReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: source } = await params;
  if (!workspaceUuid(source)) notFound();
  const id = source.toLowerCase(), path = workspacePath(id)!, page = `${path}/apps/report`;
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={page} />;
  const report = await loadAccessReport(id, identityApi);
  if (report.state === 'signed-out') return <AccountAccessState result={{ state: 'signed-out' }} returnTo={page} />;
  const back = <Link className="button button-secondary button-compact" href={`${path}/apps`}>Organization apps</Link>;
  if (report.state === 'unavailable') {
    return <AppShell active="contexts" title="Who has access" description="Everyone’s access in your organization’s apps." actions={back}>
      <AvailabilityPanel title="The report could not be made" description="Nothing has changed. Please try again." action={<RetryButton />} />
    </AppShell>;
  }
  if (report.state !== 'ready') {
    return <AppShell active="contexts" title="Who has access" description="Everyone’s access in your organization’s apps." actions={back}>
      <AvailabilityPanel title="This report is not available to you" description="Only the organization’s owners and administrators see who has access." />
    </AppShell>;
  }
  const data = report.data;
  return <AppShell active="contexts" title={`Who has access at ${data.organizationName}`}
    description="Everyone who can use something in your organization’s apps right now, why, and until when." personStatus={identity.person.status}
    actions={<>{back}<a className="button button-primary button-compact" href={`${page}/export`} download>Download (CSV file)</a></>}>
    <section className="context-grid">
      <SurfaceCard title="Summary" id="summary">
        <p>Made <LocalTime value={data.generatedAt} />. {data.apps.length === 0 ? 'Your organization has no apps yet.' :
          `${data.apps.length} ${data.apps.length === 1 ? 'app' : 'apps'}, ${data.rows.length} ${data.rows.length === 1 ? 'line' : 'lines'} of access.`}</p>
        {data.truncated && <p className="context-alert" role="alert">This report shows the first 5,000 lines only. The download has the same lines.</p>}
        <p>Access that has ended, or a guest or supplier past their date, is not listed. To change someone’s access, open the app below.</p>
      </SurfaceCard>
      {data.apps.map(app => {
        const rows = data.rows.filter(row => row.installationId === app.installationId);
        return <SurfaceCard key={app.installationId} title={app.applicationName} id={`app-${app.installationId}`}>
          <p>{app.people === 0 && rows.length === 0 ? 'Nobody has access yet.' : `${new Set(rows.map(row => row.personId)).size} ${rows.length === 1 ? 'person' : 'people'} with access.`}{' '}
            <Link className="text-link" href={`${path}/apps/${app.installationId}`}>Manage access</Link> ·{' '}
            <Link className="text-link" href={`${path}/apps/${app.installationId}/reviews`}>Access reviews</Link></p>
          {rows.length > 0 && <div className="grant-results" role="region" aria-label={`Access in ${app.applicationName}`} tabIndex={0}>
            <table><thead><tr>{['Person', 'Access', 'Why', 'Until'].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
              <tbody>{rows.map((row, index) => <tr key={`${row.personId}-${row.capability}-${row.sourceKind}-${index}`}>
                <th scope="row"><Person org={id} row={row} /></th><td>{capabilityLabels[row.capability]}</td><td>{reportSourceLabel(row)}</td>
                <td><LocalTime value={row.expiresAt} /></td>
              </tr>)}</tbody></table>
          </div>}
        </SurfaceCard>;
      })}
    </section>
  </AppShell>;
}
