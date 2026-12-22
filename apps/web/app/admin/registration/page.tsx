import { ActionForm } from '@/components/action-form';
import { OperatorVerificationAction } from '@/components/operator-verification-action';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { isPublicRegistrationEnabled } from '@/lib/features';
import { parseRegistration, registrationNotices } from '@/lib/platform-governance-action';
import Link from 'next/link';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel, StatusBadge } from '@/components/ui';
import { adminUuid } from '@/lib/admin-model';
import { effectiveSignup, parseApplicationSignupPage } from '@/lib/application-signup';
import { AdminAccessState, AdminDate, AdminFrame, AdminTable, adminMetadata } from '../_components';
export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Sign-up · AccessLobby' };

/** ADR 031: the sign-in gateway checks the saved choice before any new account,
 * so it takes effect at once, within what this deployment allows. */
export default async function Registration({ searchParams }: { searchParams: Promise<{ notice?: string; after?: string }> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo="/admin/registration" context={context} />;
  const query = await searchParams;
  const noticeKey = query.notice;
  const after = adminUuid(query.after) ? query.after.toLowerCase() : null;
  // Independent reads: load both at once rather than one after the other.
  const [apps, data] = await Promise.all([
    getAdminData(`/v1/admin/application-signups${after ? `?after=${after}` : ''}`, parseApplicationSignupPage),
    getAdminData('/v1/admin/registration', parseRegistration),
  ]);
  const notice = typeof noticeKey === 'string' && Object.hasOwn(registrationNotices, noticeKey) ? noticeKey : null;
  const deployDefault = isPublicRegistrationEnabled();
  const open = deployDefault && data !== null && data.enabled !== false;
  const canManage = context.access.capabilities.manageRegistration === true;
  return <AdminFrame active="registration" title="Sign-up" description="Whether anyone can create an AccessLobby account, and whether each app takes new members.">
    {notice && <div className="context-alert" role={['saved', 'unchanged'].includes(notice) ? 'status' : 'alert'}>
      <p>{registrationNotices[notice]}</p>{notice === 'operator_step_up_required' && <OperatorVerificationAction />}</div>}
    {!data ? <AvailabilityPanel title="The sign-up setting could not be checked" description="Nothing has changed. Please try again." action={<RetryButton />} /> : <>
      <dl className="admin-detail">
        <div><dt>Sign-up now</dt><dd>{open ? 'Open to everyone' : 'Closed'}</dd></div>
        <div><dt>Saved setting</dt><dd>{data.recorded ? data.enabled ? 'Open to everyone' : 'Closed' : 'None saved; this deployment decides'}</dd></div>
        {data.recorded && <div><dt>Saved</dt><dd><AdminDate value={data.changedAt!} /> · {data.reference}</dd></div>}
        <div><dt>This deployment</dt><dd>{deployDefault ? 'Allows sign-up' : 'Does not allow sign-up'}</dd></div>
      </dl>
      {!deployDefault && <p className="context-alert" role="note">
        This deployment does not allow sign-up, so the saved setting cannot open it. Turn on sign-up and email verification for the deployment first.</p>}
      {deployDefault && open && data.applied?.enabled === false && <p className="context-alert" role="note">
        Sign-up was also closed inside the sign-in service. It reopens there at the next deployment or when the protected apply step runs.</p>}
      <details className="information-details"><summary>Who can create an account</summary>
        <p>When sign-up is open, anyone can create a personal account after verifying their email. People can also arrive from a connected app and get an account the first time they sign in. No new account gets an operator role, organisation role or access to an app that requires a grant.</p>
      </details>
      {canManage ? <ActionForm className="context-form" action="/admin/registration/action" method="post" pendingLabel="Saving sign-up setting…">
        <input type="hidden" name="intent" value="change-registration" /><input type="hidden" name="expectedVersion" value={data.version} />
        <label htmlFor="registration-reference">Change reference</label>
        <input id="registration-reference" name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} aria-describedby="registration-help" />
        <small id="registration-help">Needs a fresh second sign-in step. Opening sign-up also needs email verification switched on.</small>
        <div className="context-actions">
          <button className="button button-primary" type="submit" name="enabled" value="true" data-confirm="Open sign-up to everyone?">Open sign-up</button>
          <button className="button button-danger" type="submit" name="enabled" value="false" data-confirm="Close sign-up? Existing accounts are not affected.">Close sign-up</button>
        </div>
      </ActionForm> : <p>Only a platform owner, platform administrator or application operator can change sign-up.</p>}
    </>}
    <section aria-labelledby="app-signups-heading">
      <h2 id="app-signups-heading">App sign-ups</h2>
      <p>Each app’s owner can open or close sign-up for their own app, and so can you. A closed app admits only people who have entered it before. An app that needs an entry grant admits only people with a current grant, whether sign-up is open or closed. When AccessLobby sign-up is closed, only people who already have an AccessLobby account can join any app.</p>
      {!apps ? <p className="context-alert" role="alert">App sign-ups could not be checked. <a className="text-link" href="/admin/registration">Try again</a></p> :
        apps.applications.length === 0 ? <p role="status">No apps are registered yet.</p> : <>
          <AdminTable label="App sign-ups"><thead><tr><th scope="col">App</th><th scope="col">Sign-up</th><th scope="col">Members</th><th scope="col">Last changed</th></tr></thead>
            <tbody>{apps.applications.map(app => {
              const state = effectiveSignup(app, deployDefault && apps.accessLobbySignupOpen);
              return <tr key={app.id}>
                <td><Link className="text-link" href={`/admin/applications/${app.id}/signup`}>{app.name}</Link><br /><code>{app.clientId}</code>{app.status !== 'active' && <> · {app.status}</>}</td>
                <td><StatusBadge tone={state.tone}>{state.label}</StatusBadge></td>
                <td>{app.members}</td>
                <td>{app.signup.changedAt ? <><AdminDate value={app.signup.changedAt} /> · {app.signup.changedAs === 'operator' ? 'operator' : 'owner'}</> : 'Never (open by default)'}</td>
              </tr>;
            })}</tbody>
          </AdminTable>
          {(after || apps.nextCursor) && <div className="context-actions">
            {after && <Link className="text-link" href="/admin/registration">First page</Link>}
            {apps.nextCursor && <Link className="text-link" href={`/admin/registration?after=${apps.nextCursor}`}>Next page</Link>}
          </div>}
        </>}
    </section>
  </AdminFrame>;
}
