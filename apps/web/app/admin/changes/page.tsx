import { OperatorPerson } from '@/components/person-name';
import { ActionForm } from '@/components/action-form';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { changedSettings, changeReviewNotices, changeReviewSuccesses, parseWaitingApplicationChanges, reviewerAdmissionLabels, type WaitingApplicationChange } from '@/lib/application-changes';
import { AdminAccessState, AdminDate, AdminFrame, adminMetadata } from '../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'App changes · Operator console' };

const needsProof = (item: WaitingApplicationChange) => !!item.proof && !item.proof.checkedAt;
function state(item: WaitingApplicationChange) {
  if (item.status === 'switching') return { label: 'Switching', tone: 'neutral' as const };
  if (item.status === 'approved') return { label: 'Approved, owner switches', tone: 'success' as const };
  return needsProof(item) ? { label: 'Address not proved yet', tone: 'neutral' as const } : { label: 'Ready to review', tone: 'warning' as const };
}

function Decision({ item }: { item: WaitingApplicationChange }) {
  const shared = <><input type="hidden" name="changeId" value={item.id} /><input type="hidden" name="expectedRevision" value={item.revision} /></>;
  const reference = (id: string) => <><label htmlFor={id}>Change reference</label>
    <input id={id} name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} placeholder="ticket:123" /></>;
  const outcome = item.proof ? 'The owner can then switch whenever they are ready.' : 'The new entry rule starts at once.';
  return <>
    {needsProof(item) ? <p>You can approve this after the owner proves the new address.</p> : <ActionForm className="context-form" method="post" action="/admin/changes/action" pendingLabel="Approving…">
      <input type="hidden" name="intent" value="approve" /><input type="hidden" name="note" value="" />{shared}
      {reference(`approve-${item.id}`)}
      <div className="context-actions"><button className="button button-primary" type="submit" data-confirm={`Approve this change for ${item.application.name}? ${outcome}`}>Approve change</button></div>
    </ActionForm>}
    <details className="information-details"><summary>Decline this request</summary>
      <ActionForm className="context-form" method="post" action="/admin/changes/action" pendingLabel="Declining…">
        <input type="hidden" name="intent" value="decline" />{shared}
        {reference(`decline-${item.id}`)}
        <label htmlFor={`note-${item.id}`}>Why? The owner reads this.</label>
        <textarea id={`note-${item.id}`} className="plain-text" name="note" required minLength={10} maxLength={500} rows={3} />
        <div className="context-actions"><button className="button button-secondary" type="submit">Decline request</button></div>
      </ActionForm></details>
  </>;
}

/** CHG-001: owners of active apps ask for a new address or entry rule. */
export default async function ApplicationChanges({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo="/admin/changes" context={context} />;
  const [data, query] = await Promise.all([getAdminData('/v1/admin/application-changes', parseWaitingApplicationChanges), searchParams]);
  const notice = typeof query.notice === 'string' && Object.hasOwn(changeReviewNotices, query.notice) ? query.notice : null, success = changeReviewSuccesses.includes(notice ?? '');
  const frame = (children: React.ReactNode) => <AdminFrame active="changes" title="App changes" description="New addresses and entry rules for apps already in use.">
    {notice && <p className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>{changeReviewNotices[notice]}</p>}{children}
    <details className="information-details"><summary>What to check</summary>
      <p>Does the new address belong to the same business as the app? People will be sent there after they sign in. The DNS record proves control of the domain, not who is behind it.</p>
      <p>Opening an app to everyone lets in people its owner has not chosen. You cannot review a change you asked for, or one for an app you manage.</p>
    </details></AdminFrame>;
  if (!data) return frame(<AvailabilityPanel title="App changes could not be checked" description="Nothing has changed. Please try again." action={<RetryButton />} />);
  if (!data.changes.length) return frame(<AvailabilityPanel title="Nothing is waiting" description="When an owner asks to change an active app, the request appears here." />);
  return frame(<>
    {data.truncated && <p className="context-alert">Only the first 100 requests are shown.</p>}
    <section className="context-grid connection-columns change-requests" aria-label="Open requests">{data.changes.map(item => { const now = state(item); return <SurfaceCard key={item.id} title={item.application.name}>
      <p><StatusBadge tone={now.tone}>{now.label}</StatusBadge></p>
      <dl className="admin-detail">
        {changedSettings(item, reviewerAdmissionLabels).map(row => <DataRow key={row.label} label={row.label}>
          <span className="setting-change"><span><small>Now</small> <span>{row.from}</span></span><span><small>New</small> <strong>{row.to}</strong></span></span></DataRow>)}
        <DataRow label="Why">{item.note}</DataRow>
        {item.proof?.checkedAt && <DataRow label="Address proved"><AdminDate value={item.proof.checkedAt} /></DataRow>}
        <DataRow label="People on record">{item.application.people}</DataRow>
        <DataRow label="Client ID" mono>{item.application.clientId}</DataRow>
        {item.application.organization && <DataRow label="Organization">{item.application.organization}</DataRow>}
        <DataRow label="Asked by">{item.yours ? 'You, or an app you manage' : <OperatorPerson id={item.requestedBy} />}</DataRow>
        <DataRow label="Asked"><AdminDate value={item.requestedAt} /></DataRow>
      </dl>
      {item.status !== 'requested' ? <p>{item.problem ? 'The switch did not finish. The owner sees why and can try again.' : 'Nothing more is needed from you.'}</p>
        : item.canDecide ? <Decision item={item} /> : <p>{item.yours ? 'Another operator must review this.' : 'Your roles cannot review this.'}</p>}
    </SurfaceCard>; })}</section></>);
}
