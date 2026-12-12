import { ActionForm } from '@/components/action-form';
import { OperatorVerificationAction } from '@/components/operator-verification-action';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { isPublicRegistrationEnabled } from '@/lib/features';
import { parseRegistration, registrationNotices } from '@/lib/platform-governance-action';
import { AdminAccessState, AdminDate, AdminFrame, adminMetadata } from '../_components';
export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Sign-up · AccessLobby' };

/** ADR 031: the sign-in gateway checks the saved choice before any new account,
 * so it takes effect at once, within what this deployment allows. */
export default async function Registration({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo="/admin/registration" context={context} />;
  const noticeKey = (await searchParams).notice;
  const notice = typeof noticeKey === 'string' && Object.hasOwn(registrationNotices, noticeKey) ? noticeKey : null;
  const data = await getAdminData('/v1/admin/registration', parseRegistration);
  const deployDefault = isPublicRegistrationEnabled();
  const open = deployDefault && data !== null && data.enabled !== false;
  const canManage = context.access.capabilities.manageRegistration === true;
  return <AdminFrame active="registration" title="Sign-up" description="Whether anyone can create an AccessLobby account.">
    {notice && <div className="context-alert" role={['saved', 'unchanged'].includes(notice) ? 'status' : 'alert'}>
      <p>{registrationNotices[notice]}</p>{notice === 'operator_step_up_required' && <OperatorVerificationAction />}</div>}
    {!data ? <p role="alert">The sign-up setting could not be checked. Try again.</p> : <>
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
      </ActionForm> : <p>Only a platform administrator or owner can change sign-up.</p>}
    </>}
  </AdminFrame>;
}
