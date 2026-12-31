import { OperatorPerson } from '@/components/person-name';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { DataRow, SurfaceCard } from '@/components/ui';
import { getAdminContext, getAdminRecord } from '@/lib/admin';
import { adminNotices, adminUuid, applicationState, parseAdminApplication } from '@/lib/admin-model';
import { activationNotices } from '@/lib/activation-model';
import { activationQueueHref } from '@/lib/activation-queue';
import { operatorTargetHistoryHref } from '@/lib/operator-investigation';
import { AdminAccessState, AdminDate, AdminFrame, AdminRecordUnavailable, adminMetadata } from '../../_components';
import { reviewReasons } from '@/lib/review-reasons';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Application request · Operator console' };

export default async function AdminApplication({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string }>;
}) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={`/admin/applications/${(await params).id}`} context={context} />;
  const { id } = await params;
  if (!adminUuid(id)) notFound();
  const { data: app, missing } = await getAdminRecord(`/v1/admin/applications/${id}`, parseAdminApplication);
  if (!app) return <AdminFrame active="applications" title="Application request" description="Review the app request.">
    <AdminRecordUnavailable name="application" missing={missing} />
  </AdminFrame>;
  const noticeKey = (await searchParams).notice;
  const notices={...adminNotices,...activationNotices};
  const notice = typeof noticeKey === 'string' && Object.hasOwn(notices, noticeKey) ? notices[noticeKey] : null;
  const currentReview = app.review?.configurationHash === app.configurationHash ? app.review : null;
  const reviewAuthorityCurrent=currentReview?.authorizationCurrent===true;
  const requested = app.status === 'requested' && app.trustClass === 'unreviewed';
  const independent = context.personId !== app.ownerPersonId;
  const canReview = requested && independent && context.access.capabilities.reviewApplications && !currentReview;
  return <AdminFrame active="applications" title={app.name} description="Review and connection settings.">
    <div className="context-actions">
      <Link className="text-link" href={`/admin/applications/${app.id}/readiness`}>Check readiness</Link>
      {app.status === 'active' && app.trustClass === 'first_party' && !['accesslobby-web', 'accesslobby-api'].includes(app.clientId) &&
        <><Link className="text-link" href={`/admin/applications/${app.id}/launch`}>Manage launch link</Link>
          <Link className="text-link" href={`/admin/applications/${app.id}/logo`}>Manage logo</Link></>}
      {!['accesslobby-web', 'accesslobby-api'].includes(app.clientId) && <Link className="text-link" href={`/admin/applications/${app.id}/pictures`}>App pictures</Link>}
      <Link className="text-link" href={`/admin/applications/${id}/suspension`}>Application suspension controls</Link>
      {!['accesslobby-web', 'accesslobby-api'].includes(app.clientId) && <Link className="text-link" href={`/admin/applications/${id}/signup`}>App sign-up</Link>}
      <Link className="text-link" href={operatorTargetHistoryHref('application',id)!}>Application operator history</Link>
      <Link className="text-link" href={activationQueueHref({applicationId:id})}>This application’s activation jobs</Link>
    </div>
    {notice && <p className={`context-alert${noticeKey === 'approved' || noticeKey === 'rejected' ? ' context-success' : ''}`} role={noticeKey === 'approved' || noticeKey === 'rejected' ? 'status' : 'alert'}>{notice}</p>}
    <section className="context-grid" aria-label="Application configuration">
      <SurfaceCard title="Registered request"><dl className="admin-detail">
        <DataRow label="State">{applicationState({ status: app.status, reviewDecision: currentReview?.decision==='approved'&&!reviewAuthorityCurrent?null:currentReview?.decision ?? null })}</DataRow>
        <DataRow label="Client ID" mono>{app.clientId}</DataRow>
        <DataRow label="Owner"><OperatorPerson id={app.ownerPersonId} /></DataRow>
        {app.requestedByService && <DataRow label="Requested by">The service {app.requestedByService.name}, for its organization</DataRow>}
        <DataRow label="Platform">{app.platform === 'wordpress' ? 'WordPress' : 'Web application'}</DataRow>
        <DataRow label="Classification">{app.trustClass === 'first_party' ? 'First party' : app.trustClass === 'external' ? 'External' : 'Unreviewed'}</DataRow>
      </dl><details className="information-details"><summary>Registration details</summary><dl className="admin-detail">
        <DataRow label="Application ID" mono>{app.id}</DataRow>
        <DataRow label="Visibility">{app.visibility === 'discoverable' ? 'Discoverable' : 'Hidden'}</DataRow>
        <DataRow label="Entry policy">{app.admission === 'grant_required' ? 'Requires an individual grant' : 'Open to authenticated people'}</DataRow>
      </dl></details></SurfaceCard>
      <SurfaceCard title="Callback, logout and domain proof"><dl className="admin-detail">
        <DataRow label="Exact callback URL"><code>{app.redirectUri}</code></DataRow>
        <DataRow label="Logout return URL"><code>{app.logoutUri}</code></DataRow>
        <DataRow label="Backchannel logout URL">{app.backchannelLogoutUri ? <code>{app.backchannelLogoutUri}</code> : 'Not registered'}</DataRow>
        <DataRow label="Verified callback host">{app.originVerifiedHost ? <code>{app.originVerifiedHost}</code> : 'Not verified'}</DataRow>
        <DataRow label="Domain proof checked">{app.originVerifiedAt ? <AdminDate value={app.originVerifiedAt} /> : 'Waiting for the app owner to verify DNS'}</DataRow>
      </dl></SurfaceCard>
    </section>
    {app.review && <SurfaceCard title={currentReview ? 'Recorded decision' : 'Earlier configuration decision'}>
      <dl className="admin-detail"><DataRow label="Decision">{app.review.decision === 'approved' ? 'Approved' : 'Rejected'}</DataRow>
        {app.review.reason && <DataRow label="Reason the owner reads">{reviewReasons[app.review.reason].owner}</DataRow>}
        <DataRow label="Review reference">{app.review.reference}</DataRow></dl>
      <details className="information-details"><summary>Decision details</summary><dl className="admin-detail">
        <DataRow label="Reviewer"><OperatorPerson id={app.review.reviewerPersonId} /></DataRow>
        <DataRow label="Recorded"><AdminDate value={app.review.reviewedAt} /></DataRow></dl></details>
      {!currentReview && <p className="context-alert">The app has changed. This earlier decision no longer applies.</p>}
      {currentReview?.decision === 'approved' && requested && (reviewAuthorityCurrent?
        <p>Approved; awaiting private activation.</p>:
        <p className="context-alert">Reviewer access has changed. The app owner must verify DNS again before a fresh independent review. This decision cannot be reused.</p>)}
    </SurfaceCard>}
    {requested&&currentReview?.decision==='approved'&&reviewAuthorityCurrent&&<SurfaceCard title="Private activation request">
      <p>Inactive until approval, DNS and connection checks pass.</p>
      {context.access.capabilities.activateApplications?<ActionForm action="/admin/activations/action" method="post" pendingLabel="Queuing activation…">
        <input type="hidden" name="intent" value="queue"/><input type="hidden" name="applicationId" value={app.id}/>
        <input type="hidden" name="configurationHash" value={app.configurationHash}/><input type="hidden" name="reviewReference" value={currentReview.reference}/>
        <button className="button button-primary" type="submit" data-confirm="Queue private activation for this exact reviewed configuration? The application stays inactive until all protected checks pass.">Queue private activation</button>
      </ActionForm>:<p>An application operator grant is required to queue activation.</p>}
      <Link className="text-link" href={activationQueueHref({applicationId:app.id})}>View this application’s activation jobs</Link>
    </SurfaceCard>}
    {requested && !currentReview && <SurfaceCard title="Independent first-party review">
      <p>Check the owner, domain and exact URLs. Approval leaves the app inactive.</p>
      {!context.access.capabilities.reviewApplications ? <p>A reviewer grant is required to record a decision.</p> :
        !independent ? <p>Another authorized reviewer must review your request.</p> : canReview &&
          <ActionForm action="/admin/action" method="post" className="context-form admin-review-reference" pendingLabel="Recording decision…">
            <input type="hidden" name="intent" value="review" /><input type="hidden" name="applicationId" value={app.id} />
            <input type="hidden" name="configurationHash" value={app.configurationHash} />
            <label htmlFor="review-reference">Review reference</label>
            <input id="review-reference" name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" aria-describedby="review-reference-help" autoCapitalize="none" spellCheck={false} />
            <small id="review-reference-help">Use a review reference; no credentials or personal information.</small>
            <label htmlFor="review-reason">If you reject it, why?</label>
            <select id="review-reason" name="reason" defaultValue="" aria-describedby="review-reason-help">
              <option value="">Choose a reason</option>
              {Object.entries(reviewReasons).map(([value, { reviewer }]) => <option key={value} value={value}>{reviewer}</option>)}
            </select>
            <small id="review-reason-help">Needed only to reject. The owner reads the reason and what to do next.</small>
            {!app.originVerifiedAt && <p className="context-alert">The app owner must verify the callback domain before approval. You can still reject this request.</p>}
            <div className="context-actions">
              <button className="button button-primary" type="submit" name="decision" value="approved" disabled={!app.originVerifiedAt}
                data-confirm="Approve this exact first-party application configuration? The application will remain inactive until private activation succeeds.">Approve first-party review</button>
              <button className="button button-danger" type="submit" name="decision" value="rejected"
                data-confirm="Reject this request? This decision will block activation of the current configuration.">Reject request</button>
            </div>
          </ActionForm>}
    </SurfaceCard>}
    <details className="information-details"><summary>How activation works</summary><ol className="admin-stage-list">
      <li>The owner proves control of the callback domain.</li>
      <li>An independent reviewer approves the exact connection settings.</li>
      <li>Private checks confirm current approval, DNS proof and Keycloak settings before activation.</li>
    </ol><p>Apps manage their own permissions. External customers and additional realms require separate setup.</p></details>
  </AdminFrame>;
}
