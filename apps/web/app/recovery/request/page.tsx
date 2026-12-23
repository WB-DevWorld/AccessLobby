import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { CopyIdentifier } from '@/components/copy-identifier';
import { LocalTime } from '@/components/local-time';
import { PublicShell, SupportContact } from '@/components/public-shell';
import { DataRow, SurfaceCard } from '@/components/ui';
import { recoveryIsOpen, recoveryRequestNotices, recoveryRequestPage, type RecoveryAnswer } from '@/lib/account-recovery';
import type { LegalLinks } from '@/lib/legal-links';
import { getLegalLinks } from '@/lib/legal-links';
import { readRecoveryView } from '@/lib/recovery-view';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Recover your account', robots: { index: false, follow: false } };
const action = `${recoveryRequestPage}/action`;

function KeyField({ id }: { id: string }) {
  return <><label htmlFor={id}>Recovery key</label>
    <input id={id} name="recoveryKey" required maxLength={60} autoComplete="off" autoCapitalize="characters" spellCheck={false} aria-describedby={`${id}-hint`} />
    <small id={`${id}-hint`}>32 letters and numbers in groups of four. Spaces, dashes and small letters are fine.</small></>;
}

function Answer({ answer, legal }: { answer: RecoveryAnswer; legal: LegalLinks }) {
  const { request, policy } = answer;
  const text = { requested: ['We have your request', 'Next, you write to us. Nothing has changed on the account yet.'],
    waiting: ['The waiting time has started', 'We have written to the old email address, in case someone else sent this request. Nothing has changed on the account yet.'],
    approved: ['Your request is approved', 'An operator is changing the email address. We write to your new address when it is done.'],
    completed: ['Your account is yours again', 'The email address was changed and every device was signed out. On the sign-in page, choose “Forgot your password?” and enter your new address. If you use two-step sign-in, you still need it.'],
    cancelled: ['This request was stopped', 'Someone signed in to the account stopped it, and this key no longer works. If you still have a way to sign in, use it and change your password.'],
    declined: ['This request was declined', 'The account is unchanged. If you wrote to us, the answer there says why.'],
    expired: ['This request ran out of time', 'The account is unchanged. You can send a new request with the same key.'] }[request.status];
  return <section className="surface-card recovery-answer" aria-labelledby="recovery-answer-title" role="status">
    <h2 id="recovery-answer-title">{text[0]}</h2><p>{text[1]}</p>
    {recoveryIsOpen(request) && <CopyIdentifier label="Request number" value={request.id} copyLabel="Copy number" description="Put this in every message to us about your request." />}
    <dl><DataRow label="Sent"><LocalTime value={request.requestedAt} /></DataRow>
      {recoveryIsOpen(request) && <DataRow label="Earliest approval">{request.waitEndsAt ? <LocalTime value={request.waitEndsAt} /> : `${policy.waitDays} days after we write to the old address`}</DataRow>}
      {recoveryIsOpen(request) && <DataRow label="Closes if unfinished"><LocalTime value={request.expiresAt} dateOnly /></DataRow>}</dl>
    {request.status === 'requested' && (legal.support
      ? <p><strong>Do this now:</strong> <SupportContact legal={legal} lowercase fallback={null} /> from your new email address and give the request number. We compare that address with the one you entered. Do not send your recovery key or any password.</p>
      : <p><strong>AccessLobby has not published a support address yet</strong>, so an operator cannot take the next step with you today. Keep the request number and check this page again.</p>)}
    <div className="context-actions">
      {request.status === 'completed' && <a className="button button-primary" href="/auth/login?intent=switch">Sign in</a>}
      <form action={action} method="post"><input type="hidden" name="intent" value="done" /><button className="button button-secondary" type="submit">Close this result</button></form>
    </div>
  </section>;
}

/** Works signed out. It reads only the public support contact and this browser's own sealed answer. */
export default async function RecoveryRequestPage({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const [legal, view, query] = await Promise.all([getLegalLinks(), readRecoveryView(), searchParams]);
  const notice = typeof query.notice === 'string' && Object.hasOwn(recoveryRequestNotices, query.notice) ? recoveryRequestNotices[query.notice] : null;
  const answer = view?.kind === 'request' && !notice ? view : null;
  return <PublicShell legal={legal}>
    <section className="public-hero"><div className="hero-copy"><h1>Recover your account</h1>
      <p>For when you cannot open the email address on your account and cannot sign in another way.</p></div></section>
    {notice && <p className="context-alert" role={notice.role}>{notice.text}</p>}
    {answer ? <Answer answer={answer} legal={legal} /> : <section className="context-grid" aria-label="Account recovery">
      <SurfaceCard title="Ask for your account back">
        <ActionForm action={action} method="post" className="context-form" pendingLabel="Sending…">
          <input type="hidden" name="intent" value="request" />
          <KeyField id="recovery-key" />
          <label htmlFor="recovery-email">New email address</label>
          <input id="recovery-email" name="newEmail" type="email" required maxLength={254} autoComplete="email" aria-describedby="recovery-email-hint" />
          <small id="recovery-email-hint">One you can open now, and that no other AccessLobby account uses.</small>
          <button className="button button-primary" type="submit">Send recovery request</button>
        </ActionForm>
        <p>It takes at least a week. We first warn the old email address, then wait, and then two operators check the request. This keeps other people from taking your account. If you use two-step sign-in, you still need it afterwards.</p>
      </SurfaceCard>
      <SurfaceCard title="Check a request">
        <ActionForm action={action} method="post" className="context-form" pendingLabel="Checking…">
          <input type="hidden" name="intent" value="status" />
          <KeyField id="recovery-status-key" />
          <button className="button button-secondary" type="submit">Check request</button>
        </ActionForm>
      </SurfaceCard>
      <SurfaceCard title="No recovery key?">
        <p>If any device is still signed in, or you still have your password or a passkey, use it now to <a className="text-link inline-text-link" href="/auth/login?returnTo=%2Fidentity">sign in and change your email address</a>. You do not need the old inbox.</p>
        <p>Ask your email provider too. Many can reopen a lost mailbox, and then “Forgot your password?” works again.</p>
        <p>If none of that is possible, we cannot give the account back today. We have no safe way to tell you apart from someone pretending to be you, so support will say no as well. Identity checks through ZeroTrust Verify are planned for this but are not ready.</p>
        <p>You can create a new AccessLobby account with another email address. Ask each app and organization to add the new account. Your old account is not deleted.</p>
      </SurfaceCard>
    </section>}
    <Link className="text-link" href="/recovery">Other sign-in help →</Link>
  </PublicShell>;
}
