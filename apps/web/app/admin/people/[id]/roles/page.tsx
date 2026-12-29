import { OperatorPerson } from '@/components/person-name';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { OperatorVerificationAction } from '@/components/operator-verification-action';
import { DataRow, SurfaceCard } from '@/components/ui';
import { getAdminContext, getAdminRecord } from '@/lib/admin';
import { adminUuid } from '@/lib/admin-model';
import { lastDayOf, parsePersonRoles, parseRoleQuery, personRolesPath, roleConsequences, roleCopy, roleName, type PersonRoles, type RolePreview } from '@/lib/person-roles';
import { assignableRoles, roleChangeNotices, roleChangeSucceeded } from '@/lib/platform-governance-action';
import { AdminAccessState, AdminDate, AdminFrame, AdminRecordUnavailable, AdminTable, adminMetadata } from '../../../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Operator roles · Operator console' };

const day = (value: string) => new Date(`${value}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
const ends = (expiresAt: string | null) => expiresAt ? `End of ${day(lastDayOf(expiresAt))} (UTC)` : 'No end date';
const hasRole = (expiresAt: string | null) => expiresAt ? `Has the role until the end of ${day(lastDayOf(expiresAt))} (UTC)` : 'Has the role, with no end date';
const headline = (preview: RolePreview) => ({ grant: `Grant ${roleName(preview.role)}`, revoke: `Remove ${roleName(preview.role)}`,
  change_end: `Change when ${roleName(preview.role)} ends`, none: 'Nothing would change' })[preview.effect];

/** The words for the button and the note above it, from who else must agree. */
function approval(preview: RolePreview) {
  const action = { grant: 'grant role', revoke: 'remove role', change_end: 'save end date', none: '' }[preview.effect], second = preview.secondPerson;
  const plain = action.charAt(0).toUpperCase() + action.slice(1), wait = second?.waiting;
  if (wait && !wait.yours && wait.same) return { button: `Approve and ${action}`, note: <>Asked for by <OperatorPerson id={wait.requestedBy} /> on <AdminDate value={wait.requestedAt} />, reference {wait.reference}. You are the second operator: saving makes the change now.</> };
  if (!second?.required) return { button: plain, note: null };
  if (wait?.yours && wait.same) return { button: null, note: <>You asked for this on <AdminDate value={wait.requestedAt} />. Another operator must approve it before <AdminDate value={wait.expiresAt} />. You can withdraw it under <Link className="inline-text-link" href="/admin/approvals">Approvals</Link>.</> };
  return { button: 'Ask for approval', note: wait ? <>A different change to this role is waiting for approval. Asking for this one replaces it.</> : <>This needs a second operator. Nothing changes until they approve it.</> };
}

function Preview({ data, preview }: { data: PersonRoles; preview: RolePreview }) {
  const held = data.roles.find(item => item.role === preview.role), copy = roleCopy[preview.role], notes = roleConsequences(preview);
  const back = personRolesPath(data.personId, null, true), { button, note } = approval(preview);
  if (preview.refusal) return <SurfaceCard title="This change is not possible">
    <p className="context-alert" role="alert">{roleChangeNotices[preview.refusal] ?? 'You cannot make this change.'}</p>
    <Link className="button button-secondary" href={back}>Choose a different change</Link>
  </SurfaceCard>;
  return <SurfaceCard title={headline(preview)}>
    {preview.effect === 'none' ? <p>{held ? 'This person already has the role with that end date.' : 'This person does not have the role.'}</p> : <>
      <dl className="admin-detail">
        <DataRow label="Person"><OperatorPerson id={data.personId} /></DataRow>
        <DataRow label="Now">{held ? hasRole(held.expiresAt) : 'Does not have the role'}</DataRow>
        <DataRow label="After">{preview.effect === 'revoke' ? 'Does not have the role' : hasRole(preview.expiresAt)}</DataRow>
        <DataRow label="Others with this role">{preview.otherHolders}</DataRow>
      </dl>
      <h3>{preview.effect === 'revoke' ? 'They will no longer be able to' : 'It lets them'}</h3>
      {preview.effect === 'revoke' && data.roles.length > 1 && <p>Their other roles may still allow some of these.</p>}
      <ul>{copy.allows.filter(item => preview.effect !== 'revoke' || item !== 'Change nothing').map(item => <li key={item}>{item}</li>)}</ul>
      <h3>What happens</h3>
      <ul>{notes.map(note => <li key={note}>{note}</li>)}</ul>
      {note && <p className="context-alert" role="note">{note}</p>}
      {!button ? <Link className="button button-secondary" href={back}>Choose a different change</Link> : <ActionForm className="context-form" action="/admin/operators/action" method="post" pendingLabel="Saving role change…">
        <input type="hidden" name="intent" value="change-role" /><input type="hidden" name="personId" value={data.personId} />
        <input type="hidden" name="role" value={preview.role} /><input type="hidden" name="lastDay" value={preview.lastDay ?? ''} />
        <input type="hidden" name="expectedState" value={preview.state} />
        <label htmlFor="role-reference">Change reference</label>
        <input id="role-reference" name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} aria-describedby="role-reference-help" />
        <small id="role-reference-help">A ticket or decision reference. No credentials or personal information. Saving needs a fresh second sign-in step.</small>
        <div className="context-actions">
          <button className={`button ${preview.effect === 'revoke' ? 'button-danger' : 'button-primary'}`} type="submit" name="operation" value={preview.operation}>
            {button}</button>
          <Link className="button button-secondary" href={back}>Choose a different change</Link>
        </div>
      </ActionForm>}</>}
    {preview.effect === 'none' && <Link className="button button-secondary" href={back}>Choose a different change</Link>}
  </SurfaceCard>;
}

export default async function PersonRolesPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={`/admin/people/${id}/roles`} context={context} />;
  if (!adminUuid(id)) notFound();
  const query = await searchParams, change = parseRoleQuery(query);
  const notice = typeof query.notice === 'string' && Object.hasOwn(roleChangeNotices, query.notice) ? query.notice : null;
  const frame = { active: 'operators' as const, title: 'Operator roles', description: 'What this person can do in the operator console, and until when.' };
  if (context.access.capabilities.manageRoles !== true) return <AdminFrame {...frame}>
    <p className="context-alert">Only a platform administrator or owner can see and change roles here. <Link className="text-link" href="/admin/operators">Operator access</Link> lists every grant.</p>
  </AdminFrame>;
  const { data, missing } = await getAdminRecord(personRolesPath(id.toLowerCase(), change || null), parsePersonRoles);
  if (!data) return <AdminFrame {...frame}><AdminRecordUnavailable name="person" missing={missing} /></AdminFrame>;
  const today = new Date().toISOString().slice(0, 10), latest = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);
  const roles = assignableRoles(context.access);
  return <AdminFrame {...frame}>
    <div className="context-actions">
      <Link className="text-link" href="/admin/operators">Back to operator access</Link>
      <Link className="text-link" href={`/admin/people/${data.personId}`}>Person record</Link>
    </div>
    {notice && <div className="context-alert" role={roleChangeSucceeded(notice) ? 'status' : 'alert'}>
      <p>{roleChangeNotices[notice]}</p>{notice === 'operator_step_up_required' && <OperatorVerificationAction />}</div>}
    {change === false && <p className="context-alert" role="alert">{roleChangeNotices.invalid_role_change}</p>}
    {data.preview ? <Preview data={data} preview={data.preview} /> : <>
      <p><OperatorPerson id={data.personId} />{data.personStatus === 'suspended' && ' · This person is suspended, so none of their roles work.'}</p>
      {data.roles.length === 0 ? <p>This person has no operator role.</p> :
        <AdminTable label="Current operator roles"><thead><tr><th scope="col">Role</th><th scope="col">Ends</th><th scope="col">Granted</th>{!data.self && <th scope="col">Change</th>}</tr></thead>
          <tbody>{data.roles.map(item => <tr key={item.role}><td>{roleName(item.role)}</td><td>{ends(item.expiresAt)}</td>
            <td><AdminDate value={item.grantedAt} /> · {item.grantReference}</td>
            {!data.self && <td>{roles.includes(item.role) ? <Link className="text-link" href={personRolesPath(data.personId, { operation: 'revoke', role: item.role, lastDay: null }, true)}
              aria-label={`Remove ${roleName(item.role)}`}>Remove…</Link> : 'Owners only'}</td>}</tr>)}</tbody></AdminTable>}
      {data.self ? <p>You cannot change your own roles. Ask another administrator or owner.</p> :
        <section aria-labelledby="grant-heading"><h2 id="grant-heading">Grant a role or change when it ends</h2>
          <p>You will see exactly what changes before anything is saved.</p>
          <form className="context-form" method="get" action={personRolesPath(data.personId, null, true)}>
            <input type="hidden" name="operation" value="grant" />
            <label htmlFor="role-name">Role</label>
            <select id="role-name" name="role" required>{roles.map(role => <option key={role} value={role}>{roleName(role)}</option>)}</select>
            <label htmlFor="role-last-day">Last day (optional)</label>
            <input id="role-last-day" name="lastDay" type="date" min={today} max={latest} aria-describedby="role-last-day-help" />
            <small id="role-last-day-help">The role stops by itself at the end of this day, UTC. Leave it empty for no end date. {roles.includes('platform_owner') && 'The owner role cannot have one.'}</small>
            <div className="context-actions"><button className="button button-primary" type="submit">Preview change</button></div>
          </form></section>}
    </>}
  </AdminFrame>;
}
