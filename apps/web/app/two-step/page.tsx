import Link from 'next/link';
import { PublicShell } from '@/components/public-shell';
import { SurfaceCard } from '@/components/ui';
import { getCurrentAccessToken } from '@/lib/current-identity';
import { issuer } from '@/lib/oidc';
import { signInServiceAccountUrl } from '@/lib/sign-in-settings';
import { checkTwoStepSignIn, twoStepSetupHref, type TwoStepSignIn } from '@/lib/two-step';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Two-step sign-in', robots: { index: false, follow: false } };

const heading: Record<TwoStepSignIn | 'signed-out', { title: string; body: string }> = {
  on: { title: 'Two-step sign-in is on', body: 'After your password, AccessLobby asks for a code from your authenticator app. Apps you use with AccessLobby see the change at your next sign-in there.' },
  off: { title: 'Turn on two-step sign-in', body: 'After your password, you also enter a code from an authenticator app on your phone. Someone who learns your password still cannot get in.' },
  unknown: { title: 'Two-step sign-in', body: 'We could not check your setting right now. You can still set up an authenticator app, or check again in a moment.' },
  'signed-out': { title: 'Two-step sign-in', body: 'Protect your AccessLobby account, and every app you use with it, with a code from an authenticator app on your phone.' },
};

/** Connected apps link here from their own reminder, so it must work signed out. */
export default async function TwoStepPage() {
  let state: TwoStepSignIn | 'signed-out';
  try {
    const token = await getCurrentAccessToken();
    state = token ? await checkTwoStepSignIn(issuer(), token) : 'signed-out';
  } catch { state = 'unknown'; }
  const copy = heading[state], settings = signInServiceAccountUrl();
  return <PublicShell>
    <section className="public-hero"><div className="hero-copy">
      <h1>{copy.title}</h1>
      <p>{copy.body}</p>
      <div className="hero-actions">{state === 'on' ? <Link className="button button-primary" href="/apps">See your apps</Link>
        : <a className="button button-primary" href={twoStepSetupHref}>{state === 'signed-out' ? 'Sign in and set up' : 'Set up authenticator app'}</a>}</div>
    </div></section>
    <section className="context-grid" aria-label="Two-step sign-in help">
      <SurfaceCard title="What you need">
        <p>An authenticator app on your phone, such as Google Authenticator, Microsoft Authenticator or a password manager that shows codes.</p>
        <p>You scan a code with it once. After that, each sign-in asks for the 6-digit code it shows.</p>
      </SurfaceCard>
      <SurfaceCard title="Changing or removing it">
        <p>{settings ? <>Remove or replace your authenticator app in <a className="text-link inline-text-link" href={settings} rel="noopener">sign-in settings <span aria-hidden="true">↗</span></a>, under Signing in.</>
          : 'Sign-in settings are unavailable right now.'}</p>
        <p>Lost your phone? <Link className="text-link inline-text-link" href="/recovery">Recovery &amp; help</Link> explains what to do.</p>
      </SurfaceCard>
    </section>
    <Link className="text-link" href="/identity#account-settings">Your account settings →</Link>
  </PublicShell>;
}
