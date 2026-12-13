import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { CopyIdentifier } from '@/components/copy-identifier';
import { AccountAccessState, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { getCurrentIdentity } from '@/lib/current-identity';
import { formatIdentityStatus } from '@/lib/current-identity-model';
import { issuer } from '@/lib/oidc';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Your identity', robots: { index: false, follow: false } };

/** The sign-in service's own account page, on the public issuer origin. Interim until AccessLobby's own pages replace it. */
function signInServiceAccountUrl(): string | null {
  try { const url = new URL(`${issuer().replace(/\/+$/, '')}/account/`); return url.protocol === 'https:' || url.hostname === 'localhost' ? url.href : null; }
  catch { return null; }
}

export default async function IdentityProfile() {
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo="/identity" />;
  const accountUrl = signInServiceAccountUrl();
  const manage = accountUrl
    ? <a className="text-link" href={accountUrl} rel="noopener">Open sign-in settings <span aria-hidden="true">↗</span></a>
    : <span>Unavailable right now. <Link className="text-link inline-text-link" href="/recovery">Recovery &amp; help</Link></span>;
  return <AppShell active="identity" title="Your identity" description="Your AccessLobby ID, status and account settings." personStatus={identity.person.status}>
    <section className="identity-hero compact-identity"><div className="identity-avatar" aria-hidden="true">AL</div><div className="identity-hero-copy"><h2>Your personal identity</h2><StatusBadge>{formatIdentityStatus(identity.person.status)}</StatusBadge></div><CopyIdentifier label="AccessLobby ID" value={identity.person.id} description="Your lasting ID, separate from app account IDs." /></section>
    <section className="context-grid">
      <SurfaceCard title="Identity details"><dl className="data-list"><DataRow label="Identity type">Individual</DataRow><DataRow label="Identity owner">AccessLobby</DataRow></dl></SurfaceCard>
    </section>
    <section id="account-settings" className="context-grid" aria-labelledby="account-settings-heading">
      <h2 id="account-settings-heading" className="sr-only">Account settings</h2>
      <SurfaceCard title="Sign-in and security">
        <p>Name, email address, password, two-step sign-in and signed-in devices are managed on the AccessLobby sign-in service. It may ask for your password again before a change.</p>
        <dl className="data-list">
          <DataRow label="Name and email">{manage}</DataRow>
          <DataRow label="Password">{manage}</DataRow>
          <DataRow label="Two-step sign-in (authenticator app)">{manage}</DataRow>
          <DataRow label="Signed-in devices">{manage}</DataRow>
        </dl>
        <p>Passkeys are not offered yet. Changing your email or password keeps your AccessLobby ID. A changed email may need verifying before some apps accept it.</p>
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
      <SurfaceCard title="Your data">
        <dl className="data-list">
          <DataRow label="Download my data">Not available yet</DataRow>
          <DataRow label="Delete my AccessLobby account">Not available yet</DataRow>
        </dl>
        <p>Each app keeps its own data. Deleting your account in one app removes only that app’s data and does not change your AccessLobby account or your other apps. To ask about your AccessLobby data now, <Link className="text-link" href="/help#support">contact support</Link>.</p>
      </SurfaceCard>
    </section>
    <details className="information-details"><summary>About your ID and profile</summary><p>Your ID stays the same when contact details or sign-in methods change. Apps keep their own accounts and permissions.</p><p>Identity-check results are not shown here.</p></details>
  </AppShell>;
}
