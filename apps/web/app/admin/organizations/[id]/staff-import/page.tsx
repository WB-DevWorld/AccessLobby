import { OperatorPerson } from '@/components/person-name';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { OperatorVerificationAction } from '@/components/operator-verification-action';
import { DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { getAdminContext, getAdminRecord } from '@/lib/admin';
import { adminUuid } from '@/lib/admin-model';
import { adminStaffImportNotices, parseAdminStaffImport } from '@/lib/staff-import';
import { AdminAccessState, AdminDate, AdminFrame, AdminRecordUnavailable, adminMetadata } from '../../../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Staff import · Operator console' };
const description = 'Whether this organization’s own staff directory can add and stop its people.';

function Reference({ id }: { id: string }) {
  return <><label htmlFor={id}>Change reference</label>
    <input id={id} name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} aria-describedby={`${id}-help`} />
    <small id={`${id}-help`}>Use an issue or agreement reference. Needs a fresh second sign-in step.</small></>;
}

/** SCIM-001: identity operators turn staff import on for one organization, with the company's own email domains. */
export default async function AdminStaffImportPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string | string[] }>;
}) {
  const { id: source } = await params, context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={`/admin/organizations/${source}/staff-import`} context={context} />;
  if (!adminUuid(source)) notFound();
  const id = source.toLowerCase();
  const { data, missing } = await getAdminRecord(`/v1/admin/organizations/${id}/staff-import`, value => parseAdminStaffImport(value, id));
  if (!data) return <AdminFrame active="organizations" title="Staff import" description={description}><AdminRecordUnavailable name="organization" missing={missing} /></AdminFrame>;
  const on = data.status === 'on', action = `/admin/organizations/${id}/staff-import/action`, noticeKey = (await searchParams).notice;
  // A copied address is never evidence that the change was saved.
  const notice = typeof noticeKey === 'string' && Object.hasOwn(adminStaffImportNotices, noticeKey) &&
    (!['on', 'off'].includes(noticeKey) || noticeKey === data.status) ? adminStaffImportNotices[noticeKey] : null;
  const success = noticeKey === data.status;
  return <AdminFrame active="organizations" title="Staff import" description={description}>
    <Link className="text-link" href={`/admin/organizations/${id}`}>Back to organization</Link>
    {notice && <div className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>
      <p>{notice}</p>{noticeKey === 'operator_step_up_required' && <OperatorVerificationAction />}</div>}
    <section className="context-grid" aria-label="Staff import">
      <SurfaceCard title="Current setting">
        <p><StatusBadge tone={on && data.available ? 'success' : 'neutral'}>{on ? data.available ? 'On' : 'Paused' : 'Off'}</StatusBadge></p>
        {!data.available && <p>Staff import is switched off for all of AccessLobby here{on ? ', so nothing is added or stopped until it is back on.' : '.'}</p>}
        <dl className="admin-detail">
          <DataRow label="Organization ID" mono>{id}</DataRow>
          {data.domains.length > 0 && <DataRow label={on ? 'Email domains' : 'Last email domains'}>{data.domains.join(', ')}</DataRow>}
          <DataRow label="Working keys">{data.liveKeys}</DataRow>
          <DataRow label="People in the list">{data.people}</DataRow>
          {data.changedAt && <DataRow label="Last changed"><AdminDate value={data.changedAt} /></DataRow>}
          {data.changedBy && <DataRow label="Changed by"><OperatorPerson id={data.changedBy} /></DataRow>}
          {data.reference && <DataRow label="Reference" mono>{data.reference}</DataRow>}
        </dl>
      </SurfaceCard>
      {!data.canManage ? <SurfaceCard title="Change the setting"><p>Only an identity operator can change this.</p></SurfaceCard> : <>
        {data.available && <SurfaceCard title={on ? 'Change the email domains' : 'Turn on'}>
          <p>Turn this on only for a company that has an agreement with AccessLobby and has shown that it controls these domains.</p>
          <ActionForm className="context-form" method="post" action={action} pendingLabel="Saving…">
            <input type="hidden" name="status" value="on" /><input type="hidden" name="expectedVersion" value={data.version} />
            <label htmlFor="staff-domains">Company email domains</label>
            <textarea id="staff-domains" name="domains" required rows={4} maxLength={2000} defaultValue={data.domains.join('\n')} autoCapitalize="none" spellCheck={false} aria-describedby="staff-domains-help" />
            <small id="staff-domains-help">One on each line, such as example.com. Only people with an address at one of these are invited. Never use a public email service.</small>
            <Reference id="staff-on-reference" />
            <button className="button button-primary" type="submit" data-confirm={on ? 'Save these email domains? They apply to the next change from the directory.' :
              'Turn on staff import for this organization? Its owners can then connect their directory.'}>{on ? 'Save domains' : 'Turn on staff import'}</button>
          </ActionForm>
        </SurfaceCard>}
        {on && <SurfaceCard title="Turn off">
          <p>Every key ends at once. People who joined stay members, and the list of people is deleted after 30 days.</p>
          <ActionForm className="context-form" method="post" action={action} pendingLabel="Turning off…">
            <input type="hidden" name="status" value="off" /><input type="hidden" name="expectedVersion" value={data.version} />
            <Reference id="staff-off-reference" />
            <button className="button button-danger" type="submit" data-confirm="Turn off staff import for this organization? Every key ends at once and must be made again.">Turn off staff import</button>
          </ActionForm>
        </SurfaceCard>}
      </>}
    </section>
  </AdminFrame>;
}
