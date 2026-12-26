import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { MemberName } from '@/components/member-name';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { capabilityLabels, companyAccessNotices, loadCompanyApps, sourceLabels } from '@/lib/company-access';
import { loadReviewDetail, loadReviews, type ReviewDetail, type ReviewSchedule, type ReviewSummary } from '@/lib/company-governance';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { workspacePath, workspaceUuid } from '@/lib/organization-workspace';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Access reviews', robots: { index: false, follow: false } };
const successNotices = ['review_started', 'review_item_kept', 'review_item_ended', 'review_closed', 'schedule_set', 'schedule_ended'];
const itemSource = (kind: string) => Object.hasOwn(sourceLabels, kind) ? sourceLabels[kind as keyof typeof sourceLabels] : 'Other';

/** AREV-001: start a review, keep or end each line, close it. */
function Start({ action }: { action: string }) {
  return <SurfaceCard title="Start a review" id="start">
    <p>A review lists everyone’s access in this app as it is now. Keep or end each line by the due date. You can’t decide on your own access.</p>
    <ActionForm className="context-form" action={action} method="post" pendingLabel="Starting review…">
      <input type="hidden" name="intent" value="start-review" />
      <label htmlFor="review-title">Name</label>
      <input id="review-title" name="title" required minLength={2} maxLength={100} defaultValue="Quarterly access review" />
      <label htmlFor="review-due">Due in how many days</label>
      <input id="review-due" name="dueInDays" type="number" inputMode="numeric" required min={1} max={90} defaultValue={14} />
      <fieldset className="choice-group">
        <legend>Lines nobody decided by the due date</legend>
        <label><input type="radio" name="onMissed" value="keep" defaultChecked /> Keep them</label>
        <label><input type="radio" name="onMissed" value="end" /> End them</label>
      </fieldset>
      <button className="button button-primary" type="submit">Start review</button>
    </ActionForm>
  </SurfaceCard>;
}

/** AREV-002: a review starts by itself every N days; one past its due date closes by itself and applies its rule. */
function Schedule({ action, schedule }: { action: string; schedule: ReviewSchedule | null }) {
  return <SurfaceCard title="Regular reviews" id="schedule">
    {schedule ? <>
      <p><strong>{schedule.title}</strong> starts by itself every {schedule.everyDays} days. Reviewers have {schedule.dueInDays} days; lines nobody decided are
        {schedule.onMissed === 'keep' ? ' kept' : ' ended'}. Next one: <LocalTime value={schedule.nextStartAt} />.</p>
      <ActionForm action={action} method="post" pendingLabel="Turning off…">
        <input type="hidden" name="intent" value="end-schedule" />
        <button className="button button-secondary" type="submit" data-confirm="Turn off regular reviews? A review already open carries on.">Turn off regular reviews</button>
      </ActionForm>
    </> : <p>Reviews start only when someone starts one. You can have them start by themselves.</p>}
    <p>Every review closes by itself at its due date, and lines nobody decided follow its rule.</p>
    <ActionForm className="context-form" action={action} method="post" pendingLabel="Saving…">
      <input type="hidden" name="intent" value="set-schedule" />
      <label htmlFor="schedule-title">Name</label>
      <input id="schedule-title" name="title" required minLength={2} maxLength={100} defaultValue={schedule?.title ?? 'Quarterly access review'} />
      <label htmlFor="schedule-every">Start one every how many days</label>
      <input id="schedule-every" name="everyDays" type="number" inputMode="numeric" required min={30} max={365} defaultValue={schedule?.everyDays ?? 90}
        aria-describedby="schedule-every-help" />
      <small id="schedule-every-help">30 to 365. 90 is about once a quarter.</small>
      <label htmlFor="schedule-due">Reviewers have how many days</label>
      <input id="schedule-due" name="dueInDays" type="number" inputMode="numeric" required min={1} max={90} defaultValue={schedule?.dueInDays ?? 14} />
      <fieldset className="choice-group">
        <legend>Lines nobody decided by the due date</legend>
        <label><input type="radio" name="onMissed" value="keep" defaultChecked={schedule?.onMissed !== 'end'} /> Keep them</label>
        <label><input type="radio" name="onMissed" value="end" defaultChecked={schedule?.onMissed === 'end'} /> End them</label>
      </fieldset>
      <button className="button button-primary" type="submit">{schedule ? 'Change regular reviews' : 'Start regular reviews'}</button>
    </ActionForm>
  </SurfaceCard>;
}

function History({ page, reviews }: { page: string; reviews: ReviewSummary[] }) {
  return <SurfaceCard title="Reviews" id="reviews">
    {reviews.length === 0 ? <p>No reviews yet for this app.</p> :
      <ul className="context-list">{reviews.map(item => <li key={item.id}>
        <div><Link className="text-link" href={`${page}?review=${item.id}`}>{item.title}</Link> ·{' '}
          <StatusBadge tone={item.state === 'open' ? 'warning' : 'neutral'}>{item.state === 'open' ? 'Open' : 'Closed'}</StatusBadge></div>
        <p>{item.scheduled ? 'Started by itself' : 'Started'} <LocalTime value={item.createdAt} /> · Due <LocalTime value={item.dueAt} />
          {item.closedAt && <> · {item.closedAutomatically ? 'Closed by itself at the due date' : 'Closed'} <LocalTime value={item.closedAt} /></>}</p>
      </li>)}</ul>}
  </SurfaceCard>;
}

function Detail({ org, action, self, detail }: { org: string; action: string; self: string; detail: ReviewDetail }) {
  const { review, items } = detail, open = review.state === 'open';
  return <SurfaceCard title={review.title} id="review">
    <p>{review.decided} of {review.itemCount} decided · Due <LocalTime value={review.dueAt} /> · Undecided lines are {review.onMissed === 'keep' ? 'kept' : 'ended'} at the due date.</p>
    {items.length === 0 ? <p>Nobody had access when this review started.</p> :
      <ul className="context-list">{items.map(item => <li key={item.assignmentId}>
        <div><MemberName organizationId={org} id={item.personId} />{item.personId === self ? ' · You' : ''}<br />
          <strong>{capabilityLabels[item.capability]}</strong> · {itemSource(item.sourceKind)} · until <LocalTime value={item.expiresAt} /></div>
        {item.decision ? <p><StatusBadge tone={item.decision === 'keep' ? 'success' : 'neutral'}>{item.decision === 'keep' ? 'Kept' : 'Ended'}</StatusBadge>
          {item.missed && ' · decided by the due date rule'}</p> :
          !item.stillOpen ? <p>Already ended outside this review.</p> :
          !open ? <p>Not decided.</p> :
          item.personId === self ? <p>Another owner or administrator decides on your own access.</p> :
          <ActionForm className="inline-form" action={action} method="post" pendingLabel="Saving…">
            <input type="hidden" name="intent" value="review-item" /><input type="hidden" name="reviewId" value={review.id} />
            <input type="hidden" name="assignmentId" value={item.assignmentId} />
            <button className="button button-secondary button-compact" name="decision" value="keep" type="submit">Keep</button>
            <button className="button button-secondary button-compact" name="decision" value="end" type="submit"
              data-confirm={`End ${capabilityLabels[item.capability]} for this person? The app is told straight away.`}>End</button>
          </ActionForm>}
      </li>)}</ul>}
    {open && <ActionForm action={action} method="post" pendingLabel="Closing…">
      <input type="hidden" name="intent" value="close-review" /><input type="hidden" name="reviewId" value={review.id} />
      <button className="button button-primary" type="submit"
        data-confirm="Close this review? Before the due date, every line needs a decision first.">Close review</button>
    </ActionForm>}
  </SurfaceCard>;
}

export default async function AccessReviewsPage({ params, searchParams }: {
  params: Promise<{ id: string; installationId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id: source, installationId: installationSource } = await params;
  if (!workspaceUuid(source) || !workspaceUuid(installationSource)) notFound();
  const id = source.toLowerCase(), installationId = installationSource.toLowerCase();
  const path = workspacePath(id)!, app = `${path}/apps/${installationId}`, page = `${app}/reviews`, action = `${app}/governance`;
  const query = await searchParams;
  const chosen = typeof query.review === 'string' && workspaceUuid(query.review) ? query.review.toLowerCase() : null;
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={page} />;
  const [apps, reviews] = await Promise.all([loadCompanyApps(id, identityApi), loadReviews(installationId, identityApi)]);
  if ([apps, reviews].some(result => result.state === 'signed-out')) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={page} />;
  const openId = reviews.state === 'ready' ? chosen ?? reviews.data.reviews.find(item => item.state === 'open')?.id ?? null : null;
  const detail = openId ? await loadReviewDetail(installationId, openId, identityApi) : null;
  if (detail?.state === 'signed-out') return <AccountAccessState result={{ state: 'signed-out' }} returnTo={page} />;
  const installation = apps.state === 'ready' ? apps.data.installations.find(item => item.id === installationId && item.state === 'confirmed') : undefined;
  const back = <Link className="button button-secondary button-compact" href={app}>App access</Link>;
  if (apps.state !== 'ready' || reviews.state === 'unavailable' || detail?.state === 'unavailable') {
    return <AppShell active="contexts" title="Access reviews" description="Check who still needs access." actions={back}>
      <AvailabilityPanel title="Reviews could not be checked" description="Nothing has changed. Please try again." action={<RetryButton />} />
    </AppShell>;
  }
  if (!installation || !apps.data.canManage || reviews.state !== 'ready') {
    return <AppShell active="contexts" title="Access reviews" description="Check who still needs access." actions={back}>
      <AvailabilityPanel title="You cannot review this app here" description="Only the organization’s owners and administrators review access." />
    </AppShell>;
  }
  const key = typeof query.notice === 'string' && Object.hasOwn(companyAccessNotices, query.notice) ? query.notice : null;
  const success = key !== null && successNotices.includes(key);
  const hasOpen = reviews.data.reviews.some(item => item.state === 'open');
  return <AppShell active="contexts" title={`${installation.applicationName} access reviews`}
    description="Check regularly that everyone still needs what they have." personStatus={identity.person.status} actions={back}>
    {key && <p className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>{companyAccessNotices[key]}</p>}
    <section className="context-grid">
      {detail?.state === 'ready' && <Detail org={id} action={action} self={identity.person.id} detail={detail.data} />}
      {detail?.state === 'not-found' && <AvailabilityPanel title="This review is not available" description="It may belong to another app." />}
      {!hasOpen && <Start action={action} />}
      <Schedule action={action} schedule={reviews.data.schedule} />
      <History page={page} reviews={reviews.data.reviews} />
    </section>
  </AppShell>;
}
