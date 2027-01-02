import { ActionForm } from '@/components/action-form';
import { LocalTime } from '@/components/local-time';
import { StatusBadge } from '@/components/ui';
import { accountLoginHref } from '@/lib/auth-return';
import { applicationMoveNotices, moveTarget, type ApplicationMove, type MoveDecision } from '@/lib/application-moves';

/** OWN-005: the result of the last press, said once at the top of the card. */
export function MoveNotice({ noticeKey }: { noticeKey?: string }) {
  const notice = typeof noticeKey === 'string' && Object.hasOwn(applicationMoveNotices, noticeKey) ? applicationMoveNotices[noticeKey]! : null;
  if (!notice) return null;
  return <p className={`context-alert${notice.role === 'status' ? ' context-success' : ''}`} role={notice.role}>{notice.text}</p>;
}

/** Where the move stands, in plain words. Only recorded facts count. */
export function moveStage(move: ApplicationMove): { tone: 'success' | 'neutral' | 'warning'; label: string } {
  switch (move.status) {
    case 'agreeing': return { tone: 'warning', label: 'Waiting for agreement' };
    case 'waiting': return { tone: 'warning', label: 'Everyone agreed: waiting time' };
    case 'completed': return { tone: 'success', label: 'Moved' };
    case 'cancelled': return { tone: 'neutral', label: 'Cancelled' };
    case 'declined': return { tone: 'neutral', label: 'Declined' };
    case 'expired': return { tone: 'neutral', label: 'Expired' };
    case 'stopped': return { tone: 'neutral', label: 'Stopped' };
  }
}

const button: Record<MoveDecision, { label: string; tone: string; pending: string }> = {
  agree: { label: 'Agree to the move', tone: 'button-primary', pending: 'Recording agreement…' },
  accept: { label: 'Accept the app', tone: 'button-primary', pending: 'Accepting…' },
  decline: { label: 'Decline', tone: 'button-secondary', pending: 'Declining…' },
  cancel: { label: 'Cancel the move', tone: 'button-danger', pending: 'Cancelling…' },
};

function confirmText(move: ApplicationMove, decision: MoveDecision) {
  const app = move.application.name, to = moveTarget(move);
  if (decision === 'agree') return `Agree to move ${app} from ${move.from.name} to ${to}? It moves after the waiting time, unless an owner cancels.`;
  if (decision === 'accept') return move.to.kind === 'organization'
    ? `Accept ${app} into ${to}? After the waiting time its owners and administrators manage it.` : `Accept ${app} as your own app? After the waiting time only you manage it.`;
  if (decision === 'decline') return `Decline ${app}? It stays with ${move.from.name}.`;
  return `Cancel the move of ${app}? It stays with ${move.from.name}.`;
}

/** One move with its steps and the buttons this person may press. Agreeing and
 * accepting ask for a fresh sign-in; cancelling and declining never do. */
export function MoveDetails({ move, returnTo, recentSignIn }: { move: ApplicationMove; returnTo: string; recentSignIn: boolean }) {
  const stage = moveStage(move), to = moveTarget(move), open = move.status === 'agreeing' || move.status === 'waiting';
  const needsSignIn = !recentSignIn && move.youCan.some(item => item === 'agree' || item === 'accept');
  const shown = move.youCan.filter(item => recentSignIn || item === 'cancel' || item === 'decline');
  const accepted = move.acceptedBy !== null, second = move.secondOwner;
  return <div className="move-details">
    <p><StatusBadge tone={stage.tone}>{stage.label}</StatusBadge></p>
    <p><strong>{move.application.name}</strong> · <code>{move.application.clientId}</code><br />
      From <strong>{move.from.name}</strong> to <strong>{to}</strong>{move.to.kind === 'person' ? ' (a person)' : ''}.
      {move.requestedByName ? <> Started by {move.requestedByName}.</> : null}</p>
    {open && <ol className="step-list">
      <li data-state="done"><span className="step-mark" aria-hidden="true">✓</span><div><strong>An owner started it</strong> <small>Done</small><p>Started <LocalTime value={move.createdAt} />.</p></div></li>
      {second && <li data-state={second.agreedBy ? 'done' : 'next'}><span className="step-mark" aria-hidden="true">{second.agreedBy ? '✓' : 2}</span>
        <div><strong>A second owner of {move.from.name} agrees</strong> <small>{second.agreedBy ? 'Done' : 'Waiting'}</small></div></li>}
      <li data-state={accepted ? 'done' : 'next'}><span className="step-mark" aria-hidden="true">{accepted ? '✓' : second ? 3 : 2}</span>
        <div><strong>{move.to.kind === 'organization' ? `An owner or administrator of ${to} accepts` : `${to} accepts`}</strong> <small>{accepted ? 'Done' : 'Waiting'}</small></div></li>
      <li data-state={move.status === 'waiting' ? 'next' : 'later'}><span className="step-mark" aria-hidden="true">{second ? 4 : 3}</span>
        <div><strong>Waiting time, then the app moves</strong> <small>{move.status === 'waiting' ? 'Now' : 'Later'}</small>
          <p>{move.status === 'waiting' && move.completesAt ? <>It moves <LocalTime value={move.completesAt} />. Until then any owner of {move.from.name} can cancel.</>
            : <>If everyone has not agreed by <LocalTime value={move.expiresAt} />, the move ends and nothing changes.</>}</p></div></li>
    </ol>}
    {!open && move.closedAt && <p>{stage.label} <LocalTime value={move.closedAt} />.</p>}
    {needsSignIn && <>
      <p>To {move.youCan.includes('accept') ? 'accept' : 'agree'}, sign in again first. This stops someone who finds your screen unlocked.</p>
      {/* Document navigation: an OIDC start is never prefetched by the client router. */}
      <a className="button button-primary" href={accountLoginHref(returnTo, true)}>Sign in again</a>
    </>}
    {shown.length > 0 && <div className="context-actions">{shown.map(decision => <ActionForm key={decision} action="/apps/moves/action" method="post" pendingLabel={button[decision].pending}>
      <input type="hidden" name="moveId" value={move.id} /><input type="hidden" name="returnTo" value={returnTo} />
      <button className={`button ${button[decision].tone}`} name="decision" value={decision} type="submit" data-confirm={confirmText(move, decision)}>{button[decision].label}</button>
    </ActionForm>)}</div>}
  </div>;
}

export function MoveExplainer({ waitingDays, agreementDays }: { waitingDays: number; agreementDays: number }) {
  return <details className="information-details"><summary>What a move changes, and how to undo it</summary>
    <p>An owner starts the move. If the company has more than one owner, a second owner must agree. Then an owner or administrator of the other company accepts, or the person the app goes to accepts. Everyone who agrees or accepts signs in again first. If this is not done within {agreementDays} days, nothing changes.</p>
    <p>After everyone has agreed there is a waiting time of {waitingDays} days. Any owner of the company can cancel during it. After that the app belongs to the new owner, and the way back is a new move the same way.</p>
    <p>What stays: the client ID and secret, the web addresses, the people who may enter and their sign-ins. Companies that were given the app for their staff keep it, and the new owner manages those arrangements.</p>
    <p>What changes: the new owner manages the app. The public directory listing is taken down until the new owner lists it again. Services, AI agents and app groups of the old company stop counting for this app, and the old company’s owners and administrators no longer manage it.</p>
  </details>;
}
