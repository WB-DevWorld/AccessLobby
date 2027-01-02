import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { CopyIdentifier } from '@/components/copy-identifier';
import { SupportContact } from '@/components/public-shell';
import { getLegalLinks } from '@/lib/legal-links';
import { AccountAccessState, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { signInServiceAccountUrl } from '@/lib/sign-in-settings';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { accountMergeEnabled, accountMergePage } from '@/lib/account-merge';
import { OwnerRequestAlert } from '@/components/owner-request-alert';
import { MergeAlert, RecoveryAlert } from '@/components/recovery-alert';
import { TermsNotice } from '@/components/terms-notice';
import { readAccountTerms } from '@/lib/account-terms';
import { termsPage } from '@/lib/terms-acceptance';
import { ActionForm } from '@/components/action-form';
import { LocalTime } from '@/components/local-time';
import { accountDeletionNotices, accountDeletionPath, parseAccountDeletion, type AccountDeletion } from '@/lib/account-deletion';
import { accountVerificationPath, identityCheckText, parseAccountVerification, type AccountVerification } from '@/lib/account-verification';
import { formatIdentityStatus } from '@/lib/current-identity-model';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Your identity', robots: { index: false, follow: false } };

async function readDeletion(): Promise<AccountDeletion | null> {
  try {
    const response = await identityApi(accountDeletionPath);
    return response.status === 200 ? parseAccountDeletion(await response.json()) : null;
  } catch { return null; }
}

async function readVerification(): Promise<AccountVerification> {
  try {
    const response = await identityApi(accountVerificationPath);
    return response.status === 200 ? parseAccountVerification(await response.json()) : { state: 'unavailable' };
  } catch { return { state: 'unavailable' }; }
}

/** Nothing for someone who never asked for a check. */
function IdentityCheckRow({ verification }: { verification: AccountVerification }) {
  if (verification.state === 'none') return null;
  return <DataRow label="Identity check">{verification.state === 'unavailable' ? 'Could not be loaded right now. Reload the page.'
    : <>{identityCheckText[verification.check.outcome]} <LocalTime value={verification.check.decidedAt} dateOnly />. AccessLobby does not pass this on to your apps.</>}</DataRow>;
}

function DeletionControl({ deletion }: { deletion: AccountDeletion | null }) {
  if (!deletion) return <span>Could not be checked right now. Reload the page, or <Link className="text-link inline-text-link" href="/help#support">contact support</Link>.</span>;
  const open = deletion.request?.status === 'requested' ? deletion.request : null;
  if (open) return <div>
    <p>Requested <LocalTime value={open.requestedAt} dateOnly />. An operator completes it by <LocalTime value={open.dueAt} dateOnly />. Until then your account works as usual.</p>
    <ActionForm action="/identity/deletion/action" method="post" className="context-form" pendingLabel="Cancelling…">
      <input type="hidden" name="intent" value="cancel-deletion" /><input type="hidden" name="requestId" value={open.id} />
      <button className="button button-secondary" type="submit">Cancel deletion request</button>
    </ActionForm>
  </div>;
  return <details className="information-details"><summary>Request deletion</summary>
    <p id="deletion-scope">An operator deletes your AccessLobby account within {deletion.dueDays} days. You will no longer be able to sign in to any app with it, and your organizations will need another owner. <Link className="text-link inline-text-link" href="/identity/responsibilities">Check what depends on you</Link> first. Each app keeps its own data: delete your account inside an app to remove that data. You can cancel until the operator completes the request.</p>
    {deletion.request?.status === 'declined' && <p>Your last request was declined. If you still want your account deleted, <Link className="text-link inline-text-link" href="/help#support">contact support</Link> and ask what has to happen first.</p>}
    <ActionForm action="/identity/deletion/action" method="post" className="context-form" pendingLabel="Sending request…"
      confirmMessage="Ask for your AccessLobby account to be deleted? You can cancel until an operator completes it.">
      <input type="hidden" name="intent" value="request-deletion" />
      <label htmlFor="confirm-deletion" className="recorded-session-confirm">
        <input id="confirm-deletion" type="checkbox" name="confirmDeletion" value="yes" required aria-describedby="deletion-scope" /> I understand that I will lose access to my AccessLobby account
      </label>
      <button className="button button-danger" type="submit">Request account deletion</button>
    </ActionForm>
  </details>;
}

export default async function IdentityProfile({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  // Independent reads start together (api-style rule 3).
  const deletionRead = readDeletion(), verificationRead = readVerification(), legalRead = getLegalLinks(), termsRead = readAccountTerms();
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo="/identity" />;
  const [deletion, verification, query, legal, terms] = await Promise.all([deletionRead, verificationRead, searchParams, legalRead, termsRead]);
  const notice = typeof query.notice === 'string' && Object.hasOwn(accountDeletionNotices, query.notice) ? query.notice : null;
  const accountUrl = signInServiceAccountUrl();
  const manage = accountUrl
    ? <a className="text-link" href={accountUrl} rel="noopener">Open sign-in settings <span aria-hidden="true">↗</span></a>
    : <span>Unavailable right now. <Link className="text-link inline-text-link" href="/recovery">Recovery &amp; help</Link></span>;
  return <AppShell active="identity" title="Your identity" description="Your AccessLobby ID, status and account settings." personStatus={identity.person.status}>
    <RecoveryAlert person={identity.person} />
    <MergeAlert person={identity.person} />
    <OwnerRequestAlert person={identity.person} />
    <TermsNotice terms={terms} />
    <section className="identity-hero compact-identity"><div className="identity-avatar" aria-hidden="true">AL</div><div className="identity-hero-copy"><h2>Your personal identity</h2><StatusBadge>{formatIdentityStatus(identity.person.status)}</StatusBadge></div><CopyIdentifier label="AccessLobby ID" value={identity.person.id} description="Your lasting ID, separate from app account IDs." /></section>
    <section className="context-grid">
      <SurfaceCard title="Identity details"><dl className="data-list"><DataRow label="Identity type">Individual</DataRow><DataRow label="Managed by">AccessLobby</DataRow><IdentityCheckRow verification={verification} /><DataRow label="What you look after"><Link className="text-link" href="/identity/responsibilities">My responsibilities →</Link></DataRow></dl></SurfaceCard>
    </section>
    <section id="account-settings" className="context-grid" aria-labelledby="account-settings-heading">
      <h2 id="account-settings-heading" className="sr-only">Account settings</h2>
      <SurfaceCard title="Sign-in and security">
        <p>Name, email address, password, two-step sign-in and signed-in devices are managed on the AccessLobby sign-in service. It may ask for your password again before a change.</p>
        <dl className="data-list">
          <DataRow label="Name and email">{manage}</DataRow>
          <DataRow label="If you lose your email"><Link className="text-link" href="/security/recovery-key">Set up a recovery key →</Link></DataRow>
          <DataRow label="Password">{manage}</DataRow>
          <DataRow label="Two-step sign-in and passkeys"><Link className="text-link" href="/security#sign-in-methods">Check or set up sign-in methods →</Link></DataRow>
          <DataRow label="Signed-in devices">{manage}</DataRow>
        </dl>
        <p>Changing your email or password keeps your AccessLobby ID. A new email counts once you open the link sent to it. Until then, your current email stays.</p>
      </SurfaceCard>
      <SurfaceCard title="Staying signed in">
        <p>“Keep me signed in on this device for 30 days” is chosen on the sign-in page each time you sign in. It is off unless you tick it, and it applies only to the browser you used.</p>
        <p>Without it, a sign-in ends after 30 minutes without use, after 10 hours at most, or when you close the browser.</p>
        <p><strong>To undo it on this device:</strong> sign out of AccessLobby. Your next sign-in starts with the box unticked.</p>
        <Link className="text-link" href="/sign-out">Choose how to sign out →</Link>
      </SurfaceCard>
      <SurfaceCard title="Apps and sessions">
        <p>See the apps you use with AccessLobby, disconnect one, and end an app’s recorded session.</p>
        <div className="action-list"><Link className="text-link" href="/apps/connected">Connected apps →</Link><Link className="text-link" href="/apps/access">My app access →</Link><Link className="text-link" href="/security">Recorded app sessions →</Link></div>
      </SurfaceCard>
      <SurfaceCard id="your-data" title="Your data">
        {notice && <p className="context-alert" role={['deletion_requested', 'deletion_unchanged', 'deletion_cancelled'].includes(notice) ? 'status' : 'alert'}>{accountDeletionNotices[notice]}</p>}
        <p>Download everything AccessLobby holds about you as one file: your ID, organizations, invitations, connected apps, app access and security history. Your email address is kept in your sign-in settings.</p>
        <p>Each list in the file holds up to 1,000 entries. If a list was cut short, the file says <code>&quot;truncated&quot;: true</code> near the top. To get the rest, <SupportContact legal={legal} lowercase fallback={<Link className="text-link inline-text-link" href="/help#support">see account help</Link>} />.</p>
        <dl className="data-list">
          <DataRow label="Download my data"><a className="text-link" href="/identity/export" download>Download (JSON file)</a></DataRow>
          {(terms?.current || Boolean(terms?.accepted.length)) && <DataRow label="Terms of service"><Link className="text-link" href={termsPage}>{terms!.acceptedAt ? 'See what you agreed to' : 'Read and answer'} →</Link></DataRow>}
        </dl>
        {accountMergeEnabled() && <><h3>Two accounts?</h3>
        <p>If you have two AccessLobby accounts, you can bring them together. <Link className="text-link inline-text-link" href={accountMergePage}>Join two accounts</Link></p></>}
        <h3>Delete my AccessLobby account</h3>
        <DeletionControl deletion={deletion} />
        <p>Each app keeps its own data. Deleting your account in one app removes only that app’s data and does not change your AccessLobby account or your other apps.</p>
      </SurfaceCard>
    </section>
    <details className="information-details"><summary>About your ID and profile</summary><p>Your ID stays the same when contact details or sign-in methods change. Apps keep their own accounts and permissions.</p><p>AccessLobby does not check who people are.</p></details>
  </AppShell>;
}
