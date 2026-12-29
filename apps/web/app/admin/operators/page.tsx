import { OperatorPerson, operatorPersonText } from '@/components/person-name';
import Link from 'next/link';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { directoryRoles, operatorDirectoryPath, parseOperatorDirectory } from '@/lib/operator-access-directory';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel } from '@/components/ui';
import { personRolesPath, roleName } from '@/lib/person-roles';
import { roleChangeNotices } from '@/lib/platform-governance-action';
import { AdminAccessState, AdminDate, AdminFrame, AdminTable, InvalidAdminQuery, adminMetadata } from '../_components';
export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Operator access · AccessLobby' };
export default async function Operators({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={'/admin/operators'} context={context} />;
  const { notice: noticeKey, ...query } = await searchParams, path = operatorDirectoryPath(query);
  const notice = noticeKey === 'invalid_person_id' ? noticeKey : null;
  const canManage = context.access.capabilities.manageRoles === true;
  const data = path ? await getAdminData(path, parseOperatorDirectory) : null;
  const next = data?.nextCursor ? operatorDirectoryPath(query, true, data.nextCursor) : null;
  const first = operatorDirectoryPath({ ...query, after: undefined }, true);
  return <AdminFrame active="operators" title="Operator access" description="Platform grants and their current status.">
    {notice && <p className="context-alert" role="alert">{roleChangeNotices[notice]}</p>}
    <form method="get" className="context-form" action="/admin/operators" role="search">
      <label htmlFor="operator-id">Name, or start of the AccessLobby ID</label><input id="operator-id" name="q" type="search" minLength={2} maxLength={80} defaultValue={typeof query.q === 'string' ? query.q : ''} />
      <label htmlFor="operator-role">Role</label><select id="operator-role" name="role" defaultValue={typeof query.role === 'string' ? query.role : ''}>
        <option value="">All roles</option>{directoryRoles.map(role => <option key={role} value={role}>{roleName(role)}</option>)}</select>
      <label htmlFor="operator-state">Grant status</label><select id="operator-state" name="state" defaultValue={typeof query.state === 'string' ? query.state : 'active'}>
        <option value="active">Active grants</option><option value="ended">Ended by date</option><option value="revoked">Revoked grants</option><option value="all">All grants</option></select>
      <div className="context-actions"><button className="button button-primary">Filter</button><Link className="button button-secondary" href="/admin/operators">Clear</Link></div>
    </form>
    {!path ? <InvalidAdminQuery /> : !data ? <AvailabilityPanel title="Operator grants could not be checked" description="Nothing has changed. Please try again." action={<RetryButton />} /> : <>
      <AdminTable label="Operator grants"><thead><tr><th>Person</th><th>Person status</th><th>Matching grants</th></tr></thead><tbody>
        {data.operators.map(person => <tr key={person.personId}><td><OperatorPerson id={person.personId} />{canManage && <><br /><Link href={personRolesPath(person.personId, null, true)} aria-label={`Roles of ${operatorPersonText(person.personId)}`}>Roles</Link></>}</td><td>{person.personStatus}</td><td>
          {person.grants.map(grant => <details key={grant.role}><summary>{roleName(grant.role)} · {grant.effective ? 'Effective' : grant.revokedAt ? 'Revoked' : grant.ended ? 'Ended' : 'Person suspended'}</summary>
            <p>Granted <AdminDate value={grant.grantedAt} /> · {grant.grantReference}</p>{grant.expiresAt && !grant.revokedAt && <p>{grant.ended ? 'Ended' : 'Ends'} <AdminDate value={grant.expiresAt} /></p>}{grant.revokedAt && <p>Revoked <AdminDate value={grant.revokedAt} /> · {grant.revokeReference}</p>}</details>)}
        </td></tr>)}
        {!data.operators.length && <tr><td colSpan={3}>No matching operator grants.</td></tr>}
      </tbody></AdminTable>
      <div className="context-actions">{next && <Link className="button button-secondary" href={next}>Next page</Link>}{first && <Link href={first}>First page</Link>}</div>
    </>}
    {canManage ? <section aria-labelledby="role-change-heading">
      <h2 id="role-change-heading">Grant, change or remove a role</h2>
      <p>Open a person’s roles to see what they can do now and preview a change. A role can end by itself on a day you choose.
        {context.access.capabilities.manageGovernanceRoles ? ' As a platform owner you can also grant administrator and owner roles. The last owner cannot be removed.' :
          ' Only a platform owner can grant administrator or owner roles, or change an administrator’s or owner’s roles.'}</p>
      <form className="context-form" method="get" action="/admin/operators/person">
        <label htmlFor="role-person">AccessLobby ID of the person</label>
        <input id="role-person" name="personId" required pattern="[0-9a-fA-F\-]{36}" title="The complete 36-character AccessLobby ID" maxLength={36} autoCapitalize="none" spellCheck={false} />
        <div className="context-actions"><button className="button button-primary" type="submit">Open roles</button></div>
      </form>
    </section> : <details><summary>Managing grants</summary><p>A platform administrator or owner grants and removes roles here. Organization and application ownership do not grant platform authority.</p></details>}
  </AdminFrame>;
}
