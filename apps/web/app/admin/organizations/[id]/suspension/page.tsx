import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { OperatorVerificationAction } from '@/components/operator-verification-action';
import { OperatorPerson } from '@/components/person-name';
import { DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { getAdminContext, getAdminRecord } from '@/lib/admin';
import { adminUuid } from '@/lib/admin-model';
import { organizationSuspensionNotices, parseAdminOrganizationSuspension, suspensionReasons, type AdminOrganizationSuspension } from '@/lib/organization-suspension';
import { AdminAccessState, AdminDate, AdminFrame, AdminRecordUnavailable, adminMetadata } from '../../../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Suspension · Operator console' };
const description = 'Stop a whole organization that breaks the rules, or let it work again.';

function Reference() {
  return <><label htmlFor="suspension-reference">Change reference</label>
    <input id="suspension-reference" name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} aria-describedby="suspension-reference-help" />
    <small id="suspension-reference-help">A case or issue number, without spaces. No personal information. Needs a fresh second sign-in step.</small></>;
}

function Decision({ data, action }: { data: AdminOrganizationSuspension; action: string }) {
  const { organization, permission } = data;
  if (permission === 'role_required') return <SurfaceCard title="Change this"><p>Only an identity operator can suspend an organization or lift a suspension.</p></SurfaceCard>;
  if (permission === 'own_organization') return <SurfaceCard title="Change this"><p>You are a member of this organization, and a colleague suspended it. Another operator has to lift this.</p></SurfaceCard>;
  return organization.status === 'suspended' ? <SurfaceCard title="Lift the suspension">
    <p>Its members, apps and invitations work again at once, as they were. Access whose end date passed meanwhile stays ended.</p>
    <ActionForm className="context-form" method="post" action={action} pendingLabel="Lifting…">
      <input type="hidden" name="status" value="active" /><input type="hidden" name="expectedVersion" value={organization.version} />
      <Reference />
      <button className="button button-primary" type="submit" data-confirm={`Lift the suspension of ${organization.name}?`}>Lift suspension</button>
    </ActionForm>
  </SurfaceCard> : <SurfaceCard title="Suspend">
    <p>Nobody can work for this organization until an operator lifts the suspension. Nothing is deleted, and its members keep their own accounts.</p>
    <ActionForm className="context-form" method="post" action={action} pendingLabel="Suspending…">
      <input type="hidden" name="status" value="suspended" /><input type="hidden" name="expectedVersion" value={organization.version} />
      <label htmlFor="suspension-reason">Reason</label>
      <select id="suspension-reason" name="reason" required defaultValue="" aria-describedby="suspension-reason-help">
        <option value="" disabled>Choose a reason</option>
        {Object.entries(suspensionReasons).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <small id="suspension-reason-help">Its owners and administrators see this reason. For “Legal request” and “Other” they see only that it is suspended.</small>
      <Reference />
      <label htmlFor="suspension-name">Type the organization’s name</label>
      <input id="suspension-name" name="confirmationName" required maxLength={120} autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby="suspension-name-help" />
      <small id="suspension-name-help">{organization.name}</small>
      <button className="button button-danger" type="submit" data-confirm={`Suspend ${organization.name}? Its ${data.reach.members === 1 ? '1 member' : `${data.reach.members} members`} can no longer work for it.`}>Suspend organization</button>
    </ActionForm>
  </SurfaceCard>;
}

/** ORG-003: identity operators suspend an organization, or lift the suspension. */
export default async function AdminOrganizationSuspension({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string | string[] }>;
}) {
  const { id: source } = await params, context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={`/admin/organizations/${source}/suspension`} context={context} />;
  if (!adminUuid(source)) notFound();
  const id = source.toLowerCase();
  const { data, missing } = await getAdminRecord(`/v1/admin/organizations/${id}/suspension`, value => parseAdminOrganizationSuspension(value, id));
  if (!data) return <AdminFrame active="organizations" title="Suspension" description={description}><AdminRecordUnavailable name="organization" missing={missing} /></AdminFrame>;
  const { organization, reach, changes, activeApplications } = data, current = changes[0], suspended = organization.status === 'suspended', noticeKey = (await searchParams).notice;
  // A copied address is never evidence that the change was saved.
  const success = noticeKey === organization.status && current !== undefined;
  const notice = typeof noticeKey === 'string' && Object.hasOwn(organizationSuspensionNotices, noticeKey) &&
    (!['active', 'suspended'].includes(noticeKey) || success) ? organizationSuspensionNotices[noticeKey] : null;
  return <AdminFrame active="organizations" title="Suspension" description={description}>
    <Link className="text-link" href={`/admin/organizations/${id}`}>Back to organization</Link>
    {notice && <div className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>
      <p>{notice}</p>{noticeKey === 'operator_step_up_required' && <OperatorVerificationAction />}</div>}
    <section className="context-grid" aria-label="Organization suspension">
      <SurfaceCard title={organization.name}>
        <p><StatusBadge tone={suspended ? 'warning' : 'success'}>{suspended ? 'Suspended' : 'Active'}</StatusBadge></p>
        {organization.frozen && <p>This organization is also frozen, because it has no second owner. That ends by itself when it has one. Lifting a suspension does not end it.</p>}
        <dl className="admin-detail">
          <DataRow label="Organization ID" mono>{id}</DataRow>
          {suspended && current && <><DataRow label="Since"><AdminDate value={current.changedAt} /></DataRow>
            {current.reason && <DataRow label="Reason">{suspensionReasons[current.reason].label}</DataRow>}</>}
          <DataRow label="Active members">{reach.members}</DataRow>
          <DataRow label="Apps it uses">{reach.installations}</DataRow>
          <DataRow label="Services and AI agents">{reach.services}</DataRow>
        </dl>
        <details className="information-details"><summary>What a suspension does</summary>
          <p>The organization disappears from its members’ choices, and apps are told that they may not act for it. It cannot invite people, give access, or appear in the directory. Its services and AI agents stop, and AccessLobby approves no new app of it.</p>
          <p>Members can read that it is suspended, and can leave it. AccessLobby sends them no message. Access reviews wait, and people get a week to answer them after the suspension is lifted. An app may take a few minutes to notice.</p>
        </details>
      </SurfaceCard>
      <Decision key={organization.version} data={data} action={`/admin/organizations/${id}/suspension/action`} />
      {reach.applications > 0 && <SurfaceCard title="Its own apps keep running">
        <p>Other people and organizations may depend on them, so each app is suspended separately.</p>
        <ul className="context-list">{activeApplications.map(app => <li key={app.id}><Link className="text-link" href={`/admin/applications/${app.id}/suspension`}>{app.name}</Link></li>)}</ul>
        {reach.applications > activeApplications.length && <p>And {reach.applications - activeApplications.length} more. Find them under Applications.</p>}
      </SurfaceCard>}
      {changes.length > 0 && <SurfaceCard title="Decisions">
        <ul className="context-list">{changes.map(item => <li key={item.version}>
          <strong>{item.status === 'suspended' ? 'Suspended' : 'Suspension lifted'}</strong>{item.reason && <> · {suspensionReasons[item.reason].label}</>}
          <p><AdminDate value={item.changedAt} /> · <span className="data-mono">{item.reference}</span> · by <OperatorPerson id={item.changedBy} /></p>
        </li>)}</ul>
        {changes.length === 10 && <p className="hero-note">The last ten. The operator history has them all.</p>}
      </SurfaceCard>}
    </section>
  </AdminFrame>;
}
