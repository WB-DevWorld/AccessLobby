import Link from 'next/link';
import { PublicShell } from '@/components/public-shell';
import { SurfaceCard } from '@/components/ui';
import { currentEmailVerification, emailVerificationHref } from '@/lib/email-verification';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Verify your email', robots: { index: false, follow: false } };

/** Peers link here when they refuse an unverified account, so it must work signed out. */
export default async function VerifyEmailPage() {
  const verified = await currentEmailVerification() === 'verified';
  return <PublicShell>
    <section className="public-hero"><div className="hero-copy">
      <h1>{verified ? 'Your email is verified' : 'Verify your email'}</h1>
      <p>{verified ? 'Go back to your app and sign in again. The app sees the change at your next sign-in.'
        : 'Some apps only let you in once AccessLobby knows your email address is really yours.'}</p>
      <div className="hero-actions">{verified ? <Link className="button button-primary" href="/apps">See your apps</Link>
        : <a className="button button-primary" href={emailVerificationHref}>Verify email</a>}</div>
    </div></section>
    {!verified && <section className="context-grid" aria-label="Email verification help">
      <SurfaceCard title="What happens next">
        <p>Sign in if asked, then choose to send the verification email. Open the newest email and follow its link.</p>
        <p>Then return to your app and sign in again.</p>
      </SurfaceCard>
      <SurfaceCard title="No email?">
        <p>Check your junk folder, then send another one from the same page.</p>
        <p>If the address on your account is wrong, contact the administrator who invited you. Do not send passwords or sign-in links.</p>
      </SurfaceCard>
    </section>}
    <Link className="text-link" href="/recovery">More sign-in help →</Link>
  </PublicShell>;
}
