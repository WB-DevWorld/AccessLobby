import { OperatorPerson } from '@/components/person-name';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { directoryOrganizationHref } from '@/components/directory-entry';
import { OperatorVerificationAction } from '@/components/operator-verification-action';
import { AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { RetryButton } from '@/components/retry-button';
import { contactLabel, organizationContactKinds } from '@/lib/organization-contacts';
import { adminApi, getAdminContext } from '@/lib/admin';
import { adminUuid } from '@/lib/admin-model';

import { listingDecisionNotices, type OrganizationDirectoryState } from '@/lib/organization-listing';
import { loadOrganizationInspection } from '@/lib/organization-inspection-data';
import { organizationEventLabels, organizationInspectionHref, parseOrganizationInspectionQuery, organizationSectionLabels,
  parseOrganizationEvents, parseOrganizationInspection, parseOrganizationInvitations, parseOrganizationMembers,
  type OrganizationEvent, type OrganizationInspectionPage, type OrganizationInvitation, type OrganizationMember, type OrganizationMemberFilters, type OrganizationSection } from '@/lib/organization-inspection';
import { AdminAccessState, AdminDate, AdminFrame, AdminTable, adminMetadata, InvalidAdminQuery } from '../../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Organization · Operator console' };
type InspectionRow = OrganizationMember | OrganizationInvitation | OrganizationEvent;

function MemberFilters({ id, filters }: { id: string; filters: OrganizationMemberFilters }) {
  return <details className="information-details"><summary>Filters</summary>
    <form className="context-form admin-search" method="get" action={`/admin/organizations/${id}`} role="search" aria-label="Filter organization members">
      <input type="hidden" name="section" value="members" />
      <label htmlFor="member-status">Membership status</label><select id="member-status" name="membershipStatus" defaultValue={filters.membershipStatus ?? ''}>
        <option value="">All statuses</option><option value="active">Active</option><option value="left">Left</option><option value="removed">Removed</option>
      </select>
      <label htmlFor="member-role">Role</label><select id="member-role" name="role" defaultValue={filters.role ?? ''}>
        <option value="">All roles</option><option value="owner">Owner</option><option value="administrator">Administrator</option><option value="member">Member</option>
      </select>
      <label htmlFor="member-name">Name contains</label><input id="member-name" name="name" minLength={2} maxLength={80} defaultValue={filters.name ?? ''} />
      <label htmlFor="member-person-prefix">Person ID starts with</label><input id="member-person-prefix" name="personIdPrefix" minLength={4} maxLength={36}
        autoCapitalize="none" spellCheck={false} defaultValue={filters.personIdPrefix ?? ''} />
      <div className="context-actions"><button className="button button-primary" type="submit">Apply filters</button>
        <Link className="button button-secondary" href={organizationInspectionHref(id, 'members')!}>Clear filters</Link></div>
    </form>
  </details>;
}
function InspectionTable({ section, page }: { section: OrganizationSection; page: OrganizationInspectionPage<InspectionRow> }) {
  if (!page.items.length) return <AvailabilityPanel title={section === 'members' ? 'No membership records' : section === 'invitations' ? 'No invitation records' : 'No recorded organization events'}
    description={section === 'members' ? 'No memberships on this page.' : section === 'invitations' ?
      'No invitations on this page.' : 'No organization events on this page.'} />;
  return <AdminTable label={organizationSectionLabels[section]}>
    <thead><tr>{(section === 'members' ? ['Person', 'Role', 'Membership status', 'Person status', 'Joined', 'Ended'] : section === 'invitations' ?
      ['Invitation / person', 'Invited by', 'Role', 'Stored status', 'Expires', 'Created / decided'] : ['Event', 'Actor', 'Target', 'Recorded']).map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
    <tbody>{page.items.map(row => 'membershipStatus' in row ? <tr key={row.personId}>
      <th scope="row" className="admin-id"><OperatorPerson id={row.personId} /></th><td>{row.role}</td><td>{row.membershipStatus}</td><td>{row.personStatus}</td>
      <td><AdminDate value={row.joinedAt} /></td><td>{row.endedAt ? <AdminDate value={row.endedAt} /> : 'No end recorded'}</td>
    </tr> : 'pendingExpired' in row ? <tr key={row.id}>
      <th scope="row" className="admin-id"><span className="data-mono">{row.id}</span><br /><OperatorPerson id={row.personId} /></th>
      <td><OperatorPerson id={row.invitedByPersonId} /></td><td>{row.role}</td>
      <td>{row.status}{row.pendingExpired && <><br /><small>Expired; no longer actionable</small></>}</td>
      <td><AdminDate value={row.expiresAt} /></td><td><AdminDate value={row.createdAt} /><br />{row.decidedAt ? <>Decision: <AdminDate value={row.decidedAt} /></> : 'No decision recorded'}</td>
    </tr> : <tr key={row.id}>
      <th scope="row">{organizationEventLabels[row.action]}<br /><small>Event {row.id}</small></th>
      <td><OperatorPerson id={row.actorPersonId} /></td><td>{row.targetPersonId ? <OperatorPerson id={row.targetPersonId} /> : 'No person target'}</td>
      <td><AdminDate value={row.occurredAt} /></td>
    </tr>)}</tbody>
  </AdminTable>;
}

/** DIR-004: the public listing, and the power to take it down. */
function DirectoryCard({ id, name, directory, canManage }: { id: string; name: string; directory: OrganizationDirectoryState | null; canManage: boolean }) {
  return <SurfaceCard title="Public directory">{!directory ? <p>The listing could not be read.</p> : <>
    <dl className="admin-detail"><DataRow label="Listing">{directory.blocked ? 'Taken down by an operator' : directory.listed ? 'Listed by an owner' : 'Not listed'}</DataRow>
      <DataRow label="Description">{directory.description ?? 'None'}</DataRow></dl>
    {directory.listed && directory.publicId && <Link className="text-link" href={directoryOrganizationHref(directory.publicId)} prefetch={false}>Open the public page</Link>}
    {canManage && directory.version !== '0' && <details className="information-details"><summary>{directory.blocked ? 'Allow listing again' : 'Take the listing down'}</summary>
      <ActionForm key={directory.version} className="context-form" action={`/admin/organizations/${id}/directory/action`} method="post" pendingLabel="Saving decision…">
        <input type="hidden" name="expectedVersion" value={directory.version} />
        <label htmlFor="listing-reference">Change reference</label>
        <input id="listing-reference" name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} aria-describedby="listing-reference-help" />
        <small id="listing-reference-help">A short note for the operator history, without spaces. Needs a fresh second sign-in step. {directory.blocked
          ? 'The owner must then choose to list the organization again.' : 'The owner sees that AccessLobby took the listing down and cannot list the organization until you allow it.'}</small>
        <div className="context-actions">{directory.blocked
          ? <button className="button button-primary" type="submit" name="blocked" value="false">Allow listing again</button>
          : <button className="button button-danger" type="submit" name="blocked" value="true" data-confirm={`Take down the public listing of ${name}?`}>Take down</button>}</div>
      </ActionForm></details>}
  </>}</SurfaceCard>;
}

export default async function AdminOrganization({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={`/admin/organizations/${(await params).id}`} context={context} />;
  const { id } = await params;
  if (!adminUuid(id)) notFound();
  const { notice: key, ...search } = await searchParams, query = parseOrganizationInspectionQuery(search);
  const notice = typeof key === 'string' && Object.hasOwn(listingDecisionNotices, key) ? key : null;
  if (!query) return <AdminFrame active="organizations" title="Organization record" description="View members, invitations and history.">
    <InvalidAdminQuery /><Link className="text-link" href={`/admin/organizations/${id}`}>Start with this organization</Link>
  </AdminFrame>;
  const { section, after } = query;
  const memberFilters = section === 'members' ? query.filters : undefined;
  const parser = (value: unknown): OrganizationInspectionPage<InspectionRow> | null => section === 'members' ? parseOrganizationMembers(value, id, memberFilters, after) :
    section === 'invitations' ? parseOrganizationInvitations(value, id) : parseOrganizationEvents(value, id);
  const [detail, records] = await Promise.all([
    loadOrganizationInspection(id, 'detail', undefined, value => parseOrganizationInspection(value, id), adminApi),
    loadOrganizationInspection(id, section, after, parser, adminApi, memberFilters),
  ]);
  // A revoked grant or ended session between requests must replace the whole inspection view.
  for (const result of [detail, records]) {
    if (result.state === 'signed-out' || result.state === 'forbidden') return <AdminAccessState returnTo={`/admin/organizations/${(await params).id}`} context={{ state: result.state }} />;
    if (result.state === 'not-found') notFound();
  }
  if (detail.state !== 'ready') return <AdminFrame active="organizations" title="Organization record" description="View members, invitations and history.">
    <AvailabilityPanel title="Organization details could not be loaded" description="Try again when the service is available." action={<RetryButton />} />
    <Link className="text-link" href="/admin/organizations">Back to organizations</Link>
  </AdminFrame>;
  const organization = detail.data;
  return <AdminFrame active="organizations" title="Organization record" description="View members, invitations and history.">
    <Link className="text-link" href="/admin/organizations">Back to organizations</Link>
    {notice && <div className={`context-alert${['blocked', 'allowed', 'unchanged'].includes(notice) ? ' context-success' : ''}`} role={['blocked', 'allowed', 'unchanged'].includes(notice) ? 'status' : 'alert'}>
      <p>{listingDecisionNotices[notice]}</p>{notice === 'operator_step_up_required' && <OperatorVerificationAction />}</div>}
    <section className="context-grid" aria-label="Organization details">
      <SurfaceCard title={organization.name}><dl className="admin-detail">
        <DataRow label="Organization ID" mono>{organization.id}</DataRow>
        <DataRow label="Status">{organization.status === 'active' ? 'Active' : 'Suspended'}</DataRow>
        <DataRow label="Created"><AdminDate value={organization.createdAt} /></DataRow>
        <DataRow label="Created by"><OperatorPerson id={organization.createdByPersonId} /></DataRow>
      </dl><details className="information-details"><summary>About this organization</summary><p>The name is self-asserted; this record does not verify company status or legal ownership.</p></details>
        <Link className="text-link" href={`/admin/organizations/${organization.id}/staff-import`}>Staff import</Link>{' · '}
        <Link className="text-link" href={`/admin/organizations/${organization.id}/suspension`}>{organization.status === 'active' ? 'Suspend' : 'Suspension'}</Link></SurfaceCard>
      <SurfaceCard title="Participation"><dl className="admin-detail">
        <DataRow label="Active members">{organization.activeMemberCount}</DataRow>
        <DataRow label="Active owners">{organization.activeOwnerCount}</DataRow>
        <DataRow label="All membership records">{organization.totalMembershipCount}</DataRow>
        <DataRow label="All invitation records">{organization.totalInvitationCount}</DataRow>
      </dl><details className="information-details"><summary>Count details</summary><p>Active counts require an active membership and person. Historical and suspended-person records remain in the tables.</p></details></SurfaceCard>
      <SurfaceCard title="Contacts">{!organization.contacts ? <p>Contacts could not be read.</p> : <><dl className="admin-detail">
        {organizationContactKinds.map(({ kind, label }) => {
          const contact = organization.contacts!.find(item => item.kind === kind);
          return <DataRow key={kind} label={label}>{contact ? contactLabel(contact) : 'Not set'}</DataRow>;
        })}</dl><p className="hero-note">Typed by an owner or administrator. The addresses are not confirmed.</p></>}</SurfaceCard>
      <DirectoryCard id={organization.id} name={organization.name} directory={organization.directory} canManage={context.access.capabilities.manageRegistration === true} />
    </section>
    <SurfaceCard title="Organization investigation">
      <p>Read-only records.</p>
      <nav className="admin-sections" aria-label="Organization record sections">
        {(Object.keys(organizationSectionLabels) as OrganizationSection[]).map(key => <Link key={key}
          href={organizationInspectionHref(id, key)!} className={`button button-secondary button-compact${key === section ? ' admin-section-active' : ''}`}
          aria-current={key === section ? 'page' : undefined}>{organizationSectionLabels[key]}</Link>)}
      </nav>
      <h3>{organizationSectionLabels[section]}</h3>
      {section === 'members' && <><MemberFilters id={id} filters={query.filters} />{Object.keys(query.filters).length > 0 && <p className="hero-note">Filters applied.</p>}</>}
      {section === 'invitations' && <p className="hero-note">Expired invitations cannot be accepted.</p>}
      {records.state === 'ready' ? <>
        <InspectionTable section={section} page={records.data} />
        <div className="context-actions" role="group" aria-label="Organization results pagination">
          {records.data.nextCursor ? <Link className="button button-secondary" href={organizationInspectionHref(id, section, records.data.nextCursor, memberFilters)!}>Next page</Link> : <p className="hero-note">End of these results.</p>}
          <Link className="text-link" href={organizationInspectionHref(id, section, undefined, memberFilters)!}>First page</Link>
        </div>
      </> : records.state === 'invalid-query' ? <InvalidAdminQuery /> : <AvailabilityPanel title="These records could not be loaded"
        description="This section is unavailable. Try again." action={<RetryButton />} />}
      <details className="information-details"><summary>About these records</summary>
        <p>Manage ownership and memberships from the organization’s account. Membership does not grant application permissions.</p>
        {section === 'members' ? <p>Membership and person status are shown separately.</p> : section === 'invitations' ?
          <p>Invitation status and expiry are shown separately. Acceptance links are not included.</p> :
          <p>Newest organization events appear first. Keycloak and apps keep separate histories.</p>}
      </details>
    </SurfaceCard>
  </AdminFrame>;
}
