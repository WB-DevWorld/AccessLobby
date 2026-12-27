import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { BrandMark, SkipLink } from '@/components/ui';
import { ThemeToggle } from '@/components/theme-toggle';

/** Only offered while signed in: without a session nothing says which account to forget. */
function ForgetChoice({ id }: { id: string }) {
  return <label className="forget-choice" htmlFor={id}><input id={id} type="checkbox" name="forget" value="yes" /><span>Forget this account in this browser. Choose this on a shared computer.</span></label>;
}

/** Shared sign-out needs no local session: it asks the issuer to end shared sign-in in this browser. */
export function SharedSignOutForm({ forget = false }: { forget?: boolean }) {
  return <ActionForm action="/auth/logout" method="post" pendingLabel="Signing out…">
    <input type="hidden" name="scope" value="all" />
    {forget && <ForgetChoice id="forget-all" />}
    <button className="button button-primary" type="submit">Sign out of AccessLobby and supported apps</button>
  </ActionForm>;
}

export function SignOutChoices() {
  return <div className="sign-out-options">
    <section className="surface-card">
      <h2>This app only</h2>
      <p>Sign out here. AccessLobby stays signed in, so returning may sign you in automatically.</p>
      <ActionForm action="/auth/logout" method="post" pendingLabel="Signing out…">
        <input type="hidden" name="scope" value="current" />
        <ForgetChoice id="forget-current" />
        <button className="button button-secondary" type="submit">Sign out of this app</button>
      </ActionForm>
    </section>
    <section className="surface-card">
      <h2>AccessLobby & supported apps</h2>
      <p>End shared sign-in in this browser. Connected apps may take time to sign out.</p>
      <SharedSignOutForm forget />
      <p className="hero-note">This does not sign you out on other devices. To do that, use <Link href="/security#other-devices">Sign out other devices</Link>.</p>
    </section>
  </div>;
}

/** Without a current web session (for example after it expired), shared sign-in
 * at the issuer can still be active in this browser. Ending it needs no local
 * session, so this choice is never hidden behind a sign-in gate. */
export function SignedOutSignOut() {
  return <div className="state-page">
    <SkipLink />
    <header className="state-page-header"><BrandMark /><ThemeToggle /></header>
    <main className="state-panel" id="main-content">
      <div className="state-icon" aria-hidden="true">→</div>
      <p className="eyebrow">Sign out</p>
      <h1>Sign out of shared sign-in</h1>
      <p>You are not signed in to your AccessLobby account in this app. Shared sign-in may still be active in this browser for AccessLobby and supported apps.</p>
      <SharedSignOutForm />
      <p className="hero-note">Connected apps may take time to sign out. This does not sign you out on every device.</p>
      <div className="state-actions">
        <Link className="button button-secondary" href="/">Return home</Link>
      </div>
    </main>
  </div>;
}
