import Link from 'next/link';
import { PublicShell, SupportContact } from '@/components/public-shell';
import { getLegalLinks } from '@/lib/legal-links';
import type { ReactNode } from 'react';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Recovery & help', robots: { index: false, follow: false } };
/** Recovery instructions must remain reachable without an authenticated account or identity API. The only
 * read is the public, cached support contact; when it fails the page still renders without it. */
/** One question, one answer: the summary is the loss, and opening one closes the others. Works without scripts. */
function RecoveryChoice({ title, id, children }: { title: string; id?: string; children: ReactNode }) {
  return <details className="recovery-choice" name="recovery"><summary><h2>{title}</h2></summary>{/* The address lands inside, so the browser opens it. */}<div id={id}>{children}</div></details>;
}

export default async function RecoveryPage() {
  const legal = await getLegalLinks();
  return <PublicShell legal={legal}>
    <header className="products-heading"><h1>Recovery &amp; help</h1>
      <p className="reading-lede">What did you lose? Open the one that fits.</p></header>
    <section className="recovery-choices" aria-label="Sign-in recovery">
      <RecoveryChoice title="Forgot your password?">
        <p>Open sign-in and choose “Forgot your password?” if offered. Use the email address or username on your account.</p>
        <p>Follow the email instructions. An expired or already used link needs a new request.</p>
        <a className="button button-primary" href="/auth/login?intent=switch">Open sign-in</a>
      </RecoveryChoice>
      <RecoveryChoice title="Waiting for verification?">
        <p>Check your inbox and junk folder. Use the resend option on the verification page if needed.</p>
        <p>If that page expired or no email came, start again with the same account. You do not need to create another account.</p>
        <a className="text-link" href="/auth/login?intent=verify-email">Verify your email →</a>
      </RecoveryChoice>
      <RecoveryChoice title="Lost your authenticator app?">
        <p>Sign in with a passkey or one of your recovery codes instead, then remove the lost app on your Security page.</p>
        <p>Without either, contact the administrator who invited you. An operator checks it is you before resetting your two-step sign-in. Do not send codes or passwords.</p>
      </RecoveryChoice>
      <RecoveryChoice title="Cannot open your email?">
        <p><strong>If you can still sign in</strong> with your password or a passkey, do that now and change your email address. You do not need the old inbox.</p>
        <a className="text-link" href="/auth/login?returnTo=%2Fidentity">Sign in and change your email →</a>
        <p><strong>If you cannot sign in,</strong> use the recovery key you saved. Without a key, that page explains what you can still do.</p>
        <Link className="text-link" href="/recovery/request">Recover your account →</Link>
        <p>For other sign-in problems: <SupportContact legal={legal} fallback="Contact the administrator of the app or organization that gave you access" />. An app administrator cannot change your AccessLobby email or password. Do not send passwords or sign-in links, and never send your recovery key.</p>
      </RecoveryChoice>
      <RecoveryChoice title="Is your information missing?" id="missing-information">
        <p>You may be signed in with a different account. Compare the ID on your identity page with the one you used before, if you saved it.</p>
        <Link className="text-link" href="/identity">Check which account this is →</Link>
        <p>If it is another account, sign in again with the email address you used before.</p>
        <Link className="text-link" prefetch={false} href="/accounts">Switch to another account →</Link>
        <p>If it is the right account, check whether you are using the app for yourself or for an organization. Each app keeps its own information, so ask the team that runs the app if something is still missing there.</p>
      </RecoveryChoice>
      <RecoveryChoice title="Do you have two accounts?" id="two-accounts">
        <p>Accounts are never joined automatically, even when their names or email addresses look alike. AccessLobby cannot combine two accounts yet.</p>
        <p>Choose the account that holds your organizations and app information, and keep using that one. Sign in to the other account to see what it holds before you stop using it.</p>
        <p>Do not ask for either account to be deleted until you have moved what you need. Each app has its own way to move or delete its information.</p>
      </RecoveryChoice>
    </section>
    <Link className="text-link" href="/help#support">More account help →</Link>
  </PublicShell>;
}
