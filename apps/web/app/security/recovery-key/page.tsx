import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { CopyIdentifier } from '@/components/copy-identifier';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { accountRecoveryPath, parseAccountRecovery, recoveryIsOpen, recoveryKeyNotices, recoveryKeyPage, type AccountRecovery, type RecoveryRequest } from '@/lib/account-recovery';
import { accountLoginHref } from '@/lib/auth-return';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { readRecoveryView } from '@/lib/recovery-view';
import { signInActionHref } from '@/lib/sign-in-actions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Recovery key', robots: { index: false, follow: false } };
const action = `${recoveryKeyPage}/action`;

async function readRecovery(): Promise<AccountRecovery | null> {
  try {
    const response = await identityApi(accountRecoveryPath);
    return response.status === 200 ? parseAccountRecovery(await response.json()) : null;
  } catch { return null; }
}

const ended: Partial<Record<RecoveryRequest['status'], string>> = { completed: 'Completed', cancelled: 'Stopped from a signed-in session', declined: 'Declined by an operator', expired: 'Ran out of time' };

export default async function RecoveryKeyPage({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  // Independent reads start together (api-style rule 3).
  const recoveryRead = readRecovery(), viewRead = readRecoveryView();
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={recoveryKeyPage} />;
  const [recovery, view, query] = await Promise.all([recoveryRead, viewRead, searchParams]);
  const notice = typeof query.notice === 'string' && Object.hasOwn(recoveryKeyNotices, query.notice) ? recoveryKeyNotices[query.notice] : null;
  const open = recovery && recoveryIsOpen(recovery.request) ? recovery.request : null;
  // Another person may use this browser: only the owner of the key sees it.
  const newKey = view?.kind === 'key' && view.personId === identity.person.id && recovery?.key && !open ? view.recoveryKey : null;
  return <AppShell active="security" title="Recovery key" description="Your way back in if you lose the email address on your account." personStatus={identity.person.status}>
    {notice && <p className="context-alert" role={notice.role}>{notice.text}</p>}
    {!recovery ? <AvailabilityPanel title="Your recovery key could not be checked" description="We do not know right now whether you have a key or an open request. Try again." action={<RetryButton />} /> : <>
      {open && <section className="surface-card" aria-labelledby="open-recovery-title">
        <h2 id="open-recovery-title">Someone asked to recover this account</h2>
        <p>They used your recovery key and want to change the email address on your account. If you did not do this, stop it now, then change your password.</p>
        <dl><DataRow label="Asked"><LocalTime value={open.requestedAt} /></DataRow>
          <DataRow label="Earliest approval">{open.waitEndsAt ? <LocalTime value={open.waitEndsAt} /> : `${recovery.policy.waitDays} days after we write to your current email address`}</DataRow></dl>
        <ActionForm action={action} method="post" className="context-form" pendingLabel="Stopping…"
          confirmMessage="Stop this recovery? Your account stays as it is, and the recovery key that was used stops working.">
          <input type="hidden" name="intent" value="cancel-request" /><input type="hidden" name="requestId" value={open.id} />
          <button className="button button-danger" type="submit">Stop this recovery</button>
        </ActionForm>
        <p><a className="text-link" href={signInActionHref('change-password')}>Change password</a></p>
      </section>}
      {newKey && <section className="surface-card" aria-labelledby="new-key-title">
        <h2 id="new-key-title">Save your recovery key</h2>
        <CopyIdentifier label="Recovery key" value={newKey} copyLabel="Copy key" description="Write it down, or keep it in a password manager you can open without this email address." />
        <p>We keep only a fingerprint of this key, so we cannot show it again later. Never send it to anyone, including AccessLobby support.</p>
        <ActionForm action={action} method="post" className="context-form" pendingLabel="Closing…">
          <input type="hidden" name="intent" value="key-saved" />
          <button className="button button-primary" type="submit">I have saved it</button>
        </ActionForm>
      </section>}
      <section className="context-grid">
        {!open && <SurfaceCard title="Your key">
          <p>{recovery.key ? <StatusBadge>Active</StatusBadge> : <StatusBadge tone="warning">Not set up</StatusBadge>}</p>
          {recovery.key ? <p>Created <LocalTime value={recovery.key.createdAt} dateOnly />. If you cannot find it, create a new one. The old one then stops working.</p>
            : <p>Without a key, nobody can give this account back to you if you lose both your email address and your other ways to sign in.</p>}
          {!recovery.recentSignIn ? <>
            <p>To {recovery.key ? 'change' : 'create'} your key, sign in again first. This stops someone who finds your screen unlocked.</p>
            {/* Document navigation: an OIDC start is never prefetched by the client router. */}
            <a className="button button-primary" href={accountLoginHref(recoveryKeyPage, true)}>Sign in again</a></> : <>
            <ActionForm action={action} method="post" className="context-form" pendingLabel="Creating…"
              confirmMessage={recovery.key ? 'Create a new recovery key? The one you have now stops working.' : undefined}>
              <input type="hidden" name="intent" value="create-key" />
              <button className={`button ${recovery.key ? 'button-secondary' : 'button-primary'}`} type="submit">{recovery.key ? 'Create a new key' : 'Create recovery key'}</button>
            </ActionForm>
            {recovery.key && <details className="information-details"><summary>Remove the key</summary>
              <ActionForm action={action} method="post" className="context-form" pendingLabel="Removing…">
                <input type="hidden" name="intent" value="remove-key" />
                <label htmlFor="confirm-remove-key" className="recorded-session-confirm">
                  <input id="confirm-remove-key" type="checkbox" name="confirm" value="yes" required /> I understand that this account may then be impossible to recover
                </label>
                <button className="button button-danger" type="submit">Remove recovery key</button>
              </ActionForm>
            </details>}
          </>}
        </SurfaceCard>}
        <SurfaceCard title="How it works">
          <ol className="recovery-steps">
            <li>You use the key and a new email address on the <Link className="text-link inline-text-link" href="/recovery/request">recovery page</Link>, without signing in.</li>
            <li>We write to your current email address and warn you wherever you are signed in.</li>
            <li>After {recovery.policy.waitDays} days, {recovery.policy.approvals} different operators must each approve.</li>
            <li>Your email address is changed, every device is signed out, and you choose a new password. Two-step sign-in stays on, so keep your recovery codes too.</li>
          </ol>
          <p>This key is not one of your two-step recovery codes. Those codes replace your phone at sign-in; this key replaces a lost email address.</p>
        </SurfaceCard>
        {!open && recovery.request && <SurfaceCard title="Last recovery request"><dl>
          <DataRow label="Asked"><LocalTime value={recovery.request.requestedAt} /></DataRow>
          <DataRow label="Result">{ended[recovery.request.status]}</DataRow></dl></SurfaceCard>}
      </section>
    </>}
    <div className="context-actions"><Link className="text-link" href="/security">Back to Security</Link></div>
  </AppShell>;
}
