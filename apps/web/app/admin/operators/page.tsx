import Link from 'next/link';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { directoryRoles, operatorDirectoryPath, parseOperatorDirectory } from '@/lib/operator-access-directory';
import { AdminAccessState, AdminDate, AdminFrame, AdminTable, InvalidAdminQuery, adminMetadata } from '../_components';
export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Operator access · AccessLobby' };
export default async function Operators({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={'/admin/operators'} context={context} />;
  const query = await searchParams, path = operatorDirectoryPath(query);
  const data = path ? await getAdminData(path, parseOperatorDirectory) : null;
  const next = data?.nextCursor ? operatorDirectoryPath(query, true, data.nextCursor) : null;
  const first = operatorDirectoryPath({ ...query, after: undefined }, true);
  return <AdminFrame active="operators" title="Operator access" description="Platform grants and their current status.">
    <form method="get" className="context-form" action="/admin/operators" role="search">
      <label htmlFor="operator-id">AccessLobby ID prefix</label><input id="operator-id" name="q" type="search" maxLength={36} defaultValue={typeof query.q === 'string' ? query.q : ''} />
      <label htmlFor="operator-role">Role</label><select id="operator-role" name="role" defaultValue={typeof query.role === 'string' ? query.role : ''}>
        <option value="">All roles</option>{directoryRoles.map(role => <option key={role} value={role}>{role.replaceAll('_', ' ')}</option>)}</select>
      <label htmlFor="operator-state">Grant status</label><select id="operator-state" name="state" defaultValue={typeof query.state === 'string' ? query.state : 'active'}>
        <option value="active">Active grants</option><option value="revoked">Revoked grants</option><option value="all">All grants</option></select>
      <div className="context-actions"><button className="button button-primary">Filter</button><Link className="button button-secondary" href="/admin/operators">Clear</Link></div>
    </form>
    {!path ? <InvalidAdminQuery /> : !data ? <p role="alert">Operator grants could not be checked. Try again.</p> : <>
      <AdminTable label="Operator grants"><thead><tr><th>Person</th><th>Person status</th><th>Matching grants</th></tr></thead><tbody>
        {data.operators.map(person => <tr key={person.personId}><td><Link href={`/admin/people/${person.personId}`}>{person.personId}</Link></td><td>{person.personStatus}</td><td>
          {person.grants.map(grant => <details key={grant.role}><summary>{grant.role.replaceAll('_', ' ')} · {grant.effective ? 'Effective' : grant.revokedAt ? 'Revoked' : 'Person suspended'}</summary>
            <p>Granted <AdminDate value={grant.grantedAt} /> · {grant.grantReference}</p>{grant.revokedAt && <p>Revoked <AdminDate value={grant.revokedAt} /> · {grant.revokeReference}</p>}</details>)}
        </td></tr>)}
        {!data.operators.length && <tr><td colSpan={3}>No matching operator grants.</td></tr>}
      </tbody></AdminTable>
      <div className="context-actions">{next && <Link className="button button-secondary" href={next}>Next page</Link>}{first && <Link href={first}>First page</Link>}</div>
    </>}
    <details><summary>Managing grants</summary><p>Grant and revoke roles through the protected operator tooling. Organization and application ownership do not grant platform authority.</p></details>
  </AdminFrame>;
}
