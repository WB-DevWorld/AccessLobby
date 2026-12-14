import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { OperatorVerificationAction } from '@/components/operator-verification-action';
import { AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { RetryButton } from '@/components/retry-button';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { isPublicRegistrationEnabled } from '@/lib/features';
import { adminUuid } from '@/lib/admin-model';
import { applicationSignupNotices, effectiveSignup, parseApplicationSignupDetail } from '@/lib/application-signup';
import { AdminAccessState, AdminDate, AdminFrame, adminMetadata } from '../../../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'App sign-up · Operator console' };

/** ADR 033: platform owners, admins and application operators open or close
 * sign-up for any app. Each change needs step-up and a reference, and is audited. */
export default async function ApplicationSignup({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string }>;
}) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={`/admin/applications/${(await params).id}/signup`} context={context} />;
  const { id } = await params; if (!adminUuid(id)) notFound();
  const detail = await getAdminData(`/v1/admin/applications/${id}/signup`, parseApplicationSignupDetail);
  if (!detail || detail.application.id !== id.toLowerCase()) return <AdminFrame active="applications" title="App sign-up" description="Whether new people can join this app.">
    <AvailabilityPanel title="This app’s sign-up cannot be viewed" description="The record may be unavailable or your access may have changed." action={<RetryButton />} />
  </AdminFrame>;
  const app = detail.application, open = app.signup.open, noticeKey = (await searchParams).notice;
  const notice = typeof noticeKey === 'string' && Object.hasOwn(applicationSignupNotices, noticeKey) ? applicationSignupNotices[noticeKey] : null;
  const success = ['opened', 'closed', 'unchanged'].includes(noticeKey ?? '');
  // The deployment's upper limit (ADR 031) also closes AccessLobby sign-up.
  const accessLobbyOpen = isPublicRegistrationEnabled() && detail.accessLobbySignupOpen;
  const state = effectiveSignup(open, accessLobbyOpen);
  const core = ['accesslobby-web', 'accesslobby-api'].includes(app.clientId);
  return <AdminFrame active="applications" title="App sign-up" description="Whether new people can join this app.">
    <Link className="text-link" href={`/admin/applications/${app.id}`}>Back to application</Link>
    {notice && <div className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>
      <p>{notice}</p>{noticeKey === 'operator_step_up_required' && <OperatorVerificationAction />}</div>}
    <section className="context-grid" aria-label="App sign-up">
      <SurfaceCard title={app.name}>
        <p><StatusBadge tone={state.tone}>{state.label}</StatusBadge></p>
        <p>{state.detail}</p>
        <dl className="admin-detail">
          <DataRow label="Client ID" mono>{app.clientId}</DataRow>
          <DataRow label="App setting">{open ? 'Open' : 'Closed'}</DataRow>
          <DataRow label="AccessLobby sign-up">{accessLobbyOpen ? 'Open' : 'Closed for everyone'}</DataRow>
          <DataRow label="Members">{detail.members}</DataRow>
          <DataRow label="Entry policy">{app.admission === 'grant_required' ? 'Requires an individual grant' : 'Open to signed-in people'}</DataRow>
          {app.signup.changedAt && <DataRow label="Last changed"><AdminDate value={app.signup.changedAt} /> by {app.signup.changedAs === 'operator' ? 'an operator' : 'the app owner'}</DataRow>}
          {app.signup.changedBy && <DataRow label="Changed by AccessLobby ID" mono>{app.signup.changedBy}</DataRow>}
          {app.signup.reference && <DataRow label="Reference" mono>{app.signup.reference}</DataRow>}
          <DataRow label="Setting version" mono>{app.signup.version}</DataRow>
        </dl>
      </SurfaceCard>
      <SurfaceCard title={open ? 'Close sign-up' : 'Open sign-up'}>
        <p>{open ? 'Closing stops new people joining this app. Existing members keep signing in, and the app owner’s entry grants still work.' :
          'Opening lets anyone join this app, within the AccessLobby-wide sign-up setting.'}</p>
        {core ? <p>AccessLobby’s own sign-up is on the <Link className="text-link" href="/admin/registration">Sign-up page</Link>.</p> :
          !detail.canChange ? <p>{app.status === 'cancelled' ? 'A cancelled request has no sign-up setting.' :
            'Only a platform owner, platform administrator or application operator can change sign-up. The app owner can change it on their app page.'}</p> :
          <ActionForm className="context-form" method="post" action={`/admin/applications/${app.id}/signup/action`} pendingLabel={open ? 'Closing sign-up…' : 'Opening sign-up…'}>
            <input type="hidden" name="intent" value="change-signup" /><input type="hidden" name="expectedVersion" value={app.signup.version} />
            <input type="hidden" name="open" value={open ? 'false' : 'true'} />
            <label htmlFor="signup-reference">Change reference</label>
            <input id="signup-reference" name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} aria-describedby="signup-reference-help" />
            <small id="signup-reference-help">Use an issue or change reference. Needs a fresh second sign-in step. The app owner sees that an administrator changed it.</small>
            <button className={`button ${open ? 'button-danger' : 'button-primary'}`} type="submit"
              data-confirm={open ? `Close sign-up for ${app.clientId}? Nobody new can join. Existing members can still sign in.` : `Open sign-up for ${app.clientId}?`}>
              {open ? 'Close sign-up' : 'Open sign-up'}</button>
          </ActionForm>}
      </SurfaceCard>
    </section>
  </AdminFrame>;
}
