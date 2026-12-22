import Link from 'next/link';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { directoryRoles, operatorDirectoryPath, parseOperatorDirectory } from '@/lib/operator-access-directory';
import { ActionForm } from '@/components/action-form';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel } from '@/components/ui';
import { OperatorVerificationAction } from '@/components/operator-verification-action';
import { assignableRoles, roleChangeNotices } from '@/lib/platform-governance-action';
import { AdminAccessState, AdminDate, AdminFrame, AdminTable, InvalidAdminQuery, adminMetadata } from '../_components';
export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Operator access · AccessLobby' };
export default async function Operators({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={'/admin/operators'} context={context} />;
  const { notice: noticeKey, ...query } = await searchParams, path = operatorDirectoryPath(query);
  const notice = typeof noticeKey === 'string' && Object.hasOwn(roleChangeNotices, noticeKey) ? noticeKey : null;
  const canManage = context.access.capabilities.manageRoles === true;
  const data = path ? await getAdminData(path, parseOperatorDirectory) : null;
  const next = data?.nextCursor ? operatorDirectoryPath(query, true, data.nextCursor) : null;
  const first = operatorDirectoryPath({ ...query, after: undefined }, true);
  return <AdminFrame active="operators" title="Operator access" description="Platform grants and their current status.">
    {notice && <div className="context-alert" role={['granted', 'revoked', 'unchanged'].includes(notice) ? 'status' : 'alert'}>
      <p>{roleChangeNotices[notice]}</p>{notice === 'operator_step_up_required' && <OperatorVerificationAction />}</div>}
    <form method="get" className="context-form" action="/admin/operators" role="search">
      <label htmlFor="operator-id">AccessLobby ID prefix</label><input id="operator-id" name="q" type="search" maxLength={36} defaultValue={typeof query.q === 'string' ? query.q : ''} />
      <label htmlFor="operator-role">Role</label><select id="operator-role" name="role" defaultValue={typeof query.role === 'string' ? query.role : ''}>
        <option value="">All roles</option>{directoryRoles.map(role => <option key={role} value={role}>{role.replaceAll('_', ' ')}</option>)}</select>
      <label htmlFor="operator-state">Grant status</label><select id="operator-state" name="state" defaultValue={typeof query.state === 'string' ? query.state : 'active'}>
        <option value="active">Active grants</option><option value="revoked">Revoked grants</option><option value="all">All grants</option></select>
      <div className="context-actions"><button className="button button-primary">Filter</button><Link className="button button-secondary" href="/admin/operators">Clear</Link></div>
    </form>
    {!path ? <InvalidAdminQuery /> : !data ? <AvailabilityPanel title="Operator grants could not be checked" description="Nothing has changed. Please try again." action={<RetryButton />} /> : <>
      <AdminTable label="Operator grants"><thead><tr><th>Person</th><th>Person status</th><th>Matching grants</th></tr></thead><tbody>
        {data.operators.map(person => <tr key={person.personId}><td><Link href={`/admin/people/${person.personId}`}>{person.personId}</Link></td><td>{person.personStatus}</td><td>
          {person.grants.map(grant => <details key={grant.role}><summary>{grant.role.replaceAll('_', ' ')} · {grant.effective ? 'Effective' : grant.revokedAt ? 'Revoked' : 'Person suspended'}</summary>
            <p>Granted <AdminDate value={grant.grantedAt} /> · {grant.grantReference}</p>{grant.revokedAt && <p>Revoked <AdminDate value={grant.revokedAt} /> · {grant.revokeReference}</p>}</details>)}
        </td></tr>)}
        {!data.operators.length && <tr><td colSpan={3}>No matching operator grants.</td></tr>}
      </tbody></AdminTable>
      <div className="context-actions">{next && <Link className="button button-secondary" href={next}>Next page</Link>}{first && <Link href={first}>First page</Link>}</div>
    </>}
    {canManage ? <section aria-labelledby="role-change-heading">
      <h2 id="role-change-heading">Grant or revoke a role</h2>
      <p>Each change needs a fresh second sign-in step and is recorded in operator history. You cannot change your own roles.
        {context.access.capabilities.manageGovernanceRoles ? ' As a platform owner you can also grant administrator and owner roles. The last owner cannot be removed.' :
          ' Only a platform owner can grant administrator or owner roles, or change an administrator’s or owner’s roles.'}</p>
      <ActionForm className="context-form" action="/admin/operators/action" method="post" pendingLabel="Saving role change…">
        <input type="hidden" name="intent" value="change-role" />
        <label htmlFor="role-person">AccessLobby ID of the person</label>
        <input id="role-person" name="personId" required pattern="[0-9a-fA-F\-]{36}" maxLength={36} autoCapitalize="none" spellCheck={false} />
        <label htmlFor="role-name">Role</label>
        <select id="role-name" name="role" required>{assignableRoles(context.access).map(role => <option key={role} value={role}>{role.replaceAll('_', ' ')}</option>)}</select>
        <label htmlFor="role-reference">Change reference</label>
        <input id="role-reference" name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} aria-describedby="role-reference-help" />
        <small id="role-reference-help">A ticket or decision reference. No credentials or personal information.</small>
        <div className="context-actions">
          <button className="button button-primary" type="submit" name="operation" value="grant" data-confirm="Grant this role to the person?">Grant role</button>
          <button className="button button-danger" type="submit" name="operation" value="revoke" data-confirm="Revoke this role from the person?">Revoke role</button>
        </div>
      </ActionForm>
    </section> : <details><summary>Managing grants</summary><p>A platform administrator or owner grants and revokes roles here. Organization and application ownership do not grant platform authority.</p></details>}
  </AdminFrame>;
}
