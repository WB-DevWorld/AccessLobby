import { OperatorPerson } from '@/components/person-name';
import { ActionForm } from '@/components/action-form';
import { AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { RetryButton } from '@/components/retry-button';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { parseAdminPeople } from '@/lib/admin-model';
import { adminDirectoryQuery, type AdminDirectoryQuery } from '@/lib/admin-directory-model';
import { personEmailNotices } from '@/lib/person-email-action';
import { AdminDirectoryPagination, AdminDirectorySearch } from '../_directory-components';
import { AdminAccessState, AdminDate, AdminFrame, AdminTable, InvalidAdminQuery, adminMetadata } from '../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'People · Operator console' };
export default async function AdminPeople({ searchParams }: { searchParams: Promise<AdminDirectoryQuery> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={'/admin/people'} context={context} />;
  const { notice: noticeKey, ...query } = await searchParams;
  const notice = typeof noticeKey === 'string' && Object.hasOwn(personEmailNotices, noticeKey) ? personEmailNotices[noticeKey] : null;
  const path = adminDirectoryQuery('people', query)?.path;
  const page = path ? await getAdminData(path, parseAdminPeople) : null;
  return <AdminFrame active="people" title="People" description="Find people by name, email address or AccessLobby ID.">
    {notice && <p className="context-alert" role={noticeKey === 'no_match' ? 'status' : 'alert'}>{notice}</p>}
    {context.access.capabilities.managePeople && <SurfaceCard title="Find by email address">
      <ActionForm className="context-form" method="post" action="/admin/people/email" pendingLabel="Searching…">
        <label htmlFor="person-email">Whole email address</label>
        <input id="person-email" name="email" type="email" required maxLength={254} autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby="person-email-note" />
        <small id="person-email-note">Only search for someone who asked for help. Your search is recorded, without the address.</small>
        <button className="button button-primary" type="submit">Find this person</button>
      </ActionForm>
    </SurfaceCard>}
    <AdminDirectorySearch kind="people" q={query.q} status={query.status} />
    {!path ? <InvalidAdminQuery /> : !page ? <AvailabilityPanel title="People could not be loaded" description="Check your search or try again when the directory is available." action={<RetryButton />} /> : <>
      {page.items.length === 0 ? <p>No people match this search.</p> : <AdminTable label="People results"><thead><tr><th scope="col">Person</th><th scope="col">Status</th><th scope="col">Created</th><th scope="col">Organizations</th><th scope="col">Applications owned</th></tr></thead>
        <tbody>{page.items.map(person => <tr key={person.id}><td className="admin-id"><OperatorPerson id={person.id} /></td><td>{person.status === 'active' ? 'Active' : 'Suspended'}</td><td><AdminDate value={person.createdAt} /></td><td>{person.organizationCount}</td><td>{person.applicationCount}</td></tr>)}</tbody></AdminTable>}
      <AdminDirectoryPagination kind="people" q={query.q} status={query.status} nextCursor={page.nextCursor} />
    </>}
    <details className="information-details"><summary>About this directory</summary><p>The list shows the name on each account, in alphabetical order. A name appears once its owner has used AccessLobby since this was added; until then you see part of their ID. People choose their own name and AccessLobby does not check it. Email addresses stay in the sign-in service and are never shown here. An identity operator who already knows a whole email address can find its account.</p></details>
  </AdminFrame>;
}
