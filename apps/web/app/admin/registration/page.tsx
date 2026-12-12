import { ActionForm } from '@/components/action-form';
import { OperatorVerificationAction } from '@/components/operator-verification-action';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { isPublicRegistrationEnabled } from '@/lib/features';
import { parseRegistration, registrationNotices } from '@/lib/platform-governance-action';
import { AdminAccessState, AdminDate, AdminFrame, adminMetadata } from '../_components';
export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Sign-up · AccessLobby' };

/** ADR 030: the saved choice is applied to sign-in by a protected step, so the
 * page always distinguishes "saved" from "applied" and from the deploy default. */
export default async function Registration({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo="/admin/registration" context={context} />;
  const noticeKey = (await searchParams).notice;
  const notice = typeof noticeKey === 'string' && Object.hasOwn(registrationNotices, noticeKey) ? noticeKey : null;
  const data = await getAdminData('/v1/admin/registration', parseRegistration);
  const deployDefault = isPublicRegistrationEnabled();
  const canManage = context.access.capabilities.manageRegistration === true;
  return <AdminFrame active="registration" title="Sign-up" description="Whether anyone can create an AccessLobby account.">
    {notice && <div className="context-alert" role={['saved', 'unchanged'].includes(notice) ? 'status' : 'alert'}>
      <p>{registrationNotices[notice]}</p>{notice === 'operator_step_up_required' && <OperatorVerificationAction />}</div>}
    {!data ? <p role="alert">The sign-up setting could not be checked. Try again.</p> : <>
      <dl className="admin-detail">
        <div><dt>Saved setting</dt><dd>{data.recorded ? data.enabled ? 'Open to everyone' : 'Closed' : 'None saved; the deployment default applies'}</dd></div>
        {data.recorded && <div><dt>Saved</dt><dd><AdminDate value={data.changedAt!} /> · {data.reference}</dd></div>}
        <div><dt>Applied to sign-in</dt><dd>{!data.recorded ? 'Not applicable' : !data.applied ? 'Not yet applied' :
          data.applied.current ? <>Yes, <AdminDate value={data.applied.appliedAt} /></> : 'Waiting for the protected apply step'}</dd></div>
        <div><dt>Deployment default</dt><dd>{deployDefault ? 'Open' : 'Closed'} (shown on the home page and applied at each deployment)</dd></div>
      </dl>
      {data.recorded && data.enabled !== deployDefault && <p className="context-alert" role="note">
        The saved setting differs from the deployment default. Until the deployment default is changed to match, each deployment
        resets sign-up and the protected apply step must run again.</p>}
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
