import Link from 'next/link';
import { PublicShell } from '@/components/public-shell';
import { SurfaceCard } from '@/components/ui';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Recovery & help', robots: { index: false, follow: false } };
/** Recovery instructions must remain reachable without an authenticated account or identity API. */
export default function RecoveryPage() {
  return <PublicShell>
    <section className="public-hero"><div className="hero-copy"><h1>Recovery &amp; help</h1>
      <p>Choose the next step for your sign-in.</p></div></section>
    <section className="context-grid" aria-label="Sign-in recovery">
      <SurfaceCard title="Forgot your password?">
        <p>Open sign-in and choose “Forgot your password?” if offered. Use the email address or username on your account.</p>
        <p>Follow the email instructions. An expired or already used link needs a new request.</p>
        <a className="button button-primary" href="/auth/login?intent=switch">Open sign-in</a>
      </SurfaceCard>
      <SurfaceCard title="Waiting for verification?">
        <p>Check your inbox and junk folder. Use the resend option on the verification page if needed.</p>
        <p>If that page expired, start sign-in again with the same account. You do not need to create another account.</p>
      </SurfaceCard>
      <SurfaceCard title="Lost your authenticator app?">
        <p>Sign in with a passkey or one of your recovery codes instead, then remove the lost app on your Security page.</p>
        <p>Without either, contact the administrator who invited you. An operator checks it is you before resetting your two-step sign-in. Do not send codes or passwords.</p>
      </SurfaceCard>
      <SurfaceCard title="Cannot use your email?">
        <p>Contact the administrator who invited you through your existing support channel. Do not send passwords or sign-in links.</p>
        <p>Account access needs a protected recovery check. An app administrator cannot change your AccessLobby password.</p>
      </SurfaceCard>
    </section>
    <Link className="text-link" href="/help#support">More account help →</Link>
  </PublicShell>;
}
