import { OperatorPerson } from '@/components/person-name';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { RetryButton } from '@/components/retry-button';
import { adminApi, getAdminContext } from '@/lib/admin';
import { adminUuid } from '@/lib/admin-model';
import { loadPersonRelationships, parsePersonRelationshipQuery, personRelationshipAuditHref, personRelationshipLabels,
  personRelationshipRecordHref, personRelationshipsHref, type PersonApplication, type PersonMembership,
  type PersonRelationshipSection, type PersonRelationshipsPage } from '@/lib/person-relationships';
import { AdminAccessState, AdminDate, AdminFrame, AdminTable, InvalidAdminQuery, adminMetadata } from '../../../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Person relationships · Operator console' };

function RelationshipsTable({ section, page }: { section: PersonRelationshipSection; page: PersonRelationshipsPage<PersonMembership | PersonApplication> }) {
  if (!page.items.length) return <p>No {section === 'memberships' ? 'membership' : 'owned application'} records on this page.</p>;
  return <AdminTable label={personRelationshipLabels[section]}>
    <thead><tr>{(section === 'memberships' ? ['Organization', 'Role', 'Membership status', 'Organization status', 'Joined', 'Ended'] :
      ['Application', 'Status', 'Trust', 'Visibility / entry', 'Created', 'Activated']).map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
    <tbody>{page.items.map(row => 'organizationId' in row ? <tr key={row.organizationId}>
      <th scope="row"><Link className="text-link" href={personRelationshipRecordHref('memberships', row.organizationId)!}>{row.organizationName}</Link>
        <br /><small className="data-mono">{row.organizationId}</small></th>
      <td>{row.role}</td><td>{row.membershipStatus}</td><td>{row.organizationStatus}</td>
      <td><AdminDate value={row.joinedAt} /></td><td>{row.endedAt ? <AdminDate value={row.endedAt} /> : 'No end recorded'}</td>
    </tr> : <tr key={row.id}>
      <th scope="row"><Link className="text-link" href={personRelationshipRecordHref('applications', row.id)!}>{row.name}</Link>
        <br /><small className="data-mono">{row.clientId}</small></th>
      <td>{row.status}</td><td>{row.trustClass === 'first_party' ? 'First party' : row.trustClass === 'external' ? 'External' : 'Unreviewed'}</td>
      <td>{row.visibility}<br /><small>{row.admission === 'grant_required' ? 'Entry grant required' : 'Open to authenticated people'}</small></td>
      <td><AdminDate value={row.createdAt} /></td><td>{row.activatedAt ? <AdminDate value={row.activatedAt} /> : 'Not activated'}</td>
    </tr>)}</tbody>
  </AdminTable>;
}

export default async function AdminPersonRelationships({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={`/admin/people/${(await params).id}/relationships`} context={context} />;
  const { id } = await params;
  if (!adminUuid(id)) notFound();
  const personId = id.toLowerCase();
  const query = parsePersonRelationshipQuery(await searchParams);
  if (!query) return <AdminFrame active="people" title="Person relationships" description="Inspect stored memberships and applications.">
    <InvalidAdminQuery /><Link className="text-link" href={`/admin/people/${personId}/relationships`}>First page</Link>
  </AdminFrame>;
  const records = await loadPersonRelationships(personId, query.section, query.after, adminApi);
  if (records.state === 'signed-out' || records.state === 'forbidden') return <AdminAccessState returnTo={`/admin/people/${(await params).id}/relationships`} context={{ state: records.state }} />;
  if (records.state === 'not-found') notFound();
  return <AdminFrame active="people" title="Person relationships" description="Inspect stored memberships and applications.">
    <div className="context-actions"><Link className="text-link" href={`/admin/people/${personId}`}>Back to person</Link>
      <Link className="text-link" href={personRelationshipAuditHref(personId)!}>Operator history targeting this person</Link></div>
    <p><OperatorPerson id={personId} link={false} /></p>
    <SurfaceCard title="Relationships">
      <nav className="admin-sections" aria-label="Person relationship sections">
        {(Object.keys(personRelationshipLabels) as PersonRelationshipSection[]).map(section => <Link key={section}
          href={personRelationshipsHref(personId, section)!} className={`button button-secondary button-compact${section === query.section ? ' admin-section-active' : ''}`}
          aria-current={section === query.section ? 'page' : undefined}>{personRelationshipLabels[section]}</Link>)}
      </nav>
      <h3>{personRelationshipLabels[query.section]}</h3>
      {records.state === 'ready' ? <>
        <RelationshipsTable section={query.section} page={records.data} />
        <div className="context-actions" role="group" aria-label="Person relationship pagination">
          {records.data.nextCursor ? <Link className="button button-secondary" href={personRelationshipsHref(personId, query.section, records.data.nextCursor)!}>Next page</Link> : <p className="hero-note">End of these results.</p>}
          <Link className="text-link" href={personRelationshipsHref(personId, query.section)!}>First page</Link>
        </div>
      </> : records.state === 'invalid-query' ? <InvalidAdminQuery /> : <AvailabilityPanel title="Relationships could not be loaded"
        description="Try again when the service is available." action={<RetryButton />} />}
      <details className="information-details"><summary>About these records</summary>
        <p>Read-only current records include ended memberships and inactive applications. Membership and application ownership do not grant platform authority or app permissions.</p>
      </details>
    </SurfaceCard>
  </AdminFrame>;
}
