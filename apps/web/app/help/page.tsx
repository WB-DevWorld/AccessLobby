import { BrowsingModeControl, PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { PublicShell, SupportContact } from '@/components/public-shell';
import { getLegalLinks } from '@/lib/legal-links';
export const metadata = { title: 'Help & support' };
export default async function Help() {
  const legal = await getLegalLinks();
  return <PublicShell legal={legal}><article className="reading-page"><p className="eyebrow">AccessLobby help</p><h1>How can we help?</h1><p className="reading-lede">Choose a topic.</p>
    <div className="faq-list">
      <details><summary>Signing in</summary><p>Choose AccessLobby sign-in in your app to return there after signing in. Or <a href="/auth/login">sign in here</a> to open your AccessLobby account.</p></details>
      <details><summary>Personal and organization accounts</summary><p>Your personal identity can belong to several organizations. Choose your account view in <Link href="/contexts">Personal & organizations</Link>. Membership does not automatically grant app access; each app manages its own permissions.</p><p>To use a different person’s account, choose “Sign in as another person” in the account menu.</p></details>
      <details id="accounts"><summary>Connecting an existing app account</summary><p>Each app keeps its own local account, data and permissions. Where linking is supported, prove control of both accounts. Matching email addresses alone cannot link or merge them.</p></details>
      <details id="support"><summary>Recovery and support</summary><p>Use “Forgot your password?” on the sign-in page. To delete your AccessLobby account, use <Link href="/identity#your-data">Your data</Link> on your identity page. For other help with your AccessLobby account, <SupportContact legal={legal} lowercase fallback="contact the administrator of the app or organization that gave you access" />. For access or data inside an app, contact that app’s administrator.</p><p><Link href="/recovery">Get sign-in help →</Link></p><p>Passkeys, backup codes and trusted contacts are not offered yet. You can <Link href="/two-step">turn on two-step sign-in</Link> with an authenticator app.</p></details>
      <details><summary>Signing out</summary><p>“This app only” leaves AccessLobby signed in, so returning may sign you in automatically. Shared sign-out ends sign-in in this browser; connected apps may take time to sign out. Other devices stay signed in. If you lost a device, use <Link href="/security#other-devices">Sign out other devices</Link>.</p><Link className="text-link" href="/sign-out">Choose how to sign out →</Link></details>
      <details id="access"><summary>Getting access</summary><p>Choose AccessLobby sign-in in an app that offers it, accept an organization invitation, or create an account where sign-up is open. Each app decides who can enter it.</p><p>To let people sign in to your own app with AccessLobby, register it in <Link href="/apps/manage">developer tools</Link>. It goes live after its domain is verified and it passes review.</p></details>
      <details id="operator-console"><summary>Operator console and realm administration</summary><p>The <Link href="/admin">operator console</Link> provides people, organization, application and audit controls according to your operator permissions. Organization ownership does not grant operator access.</p><p>Applications join the existing first-party realm as clients. Realm creation, credentials and sign-in email settings use the private Keycloak console.</p></details>
      <details><summary>Installing and updating AccessLobby</summary><p>Use your browser’s install option. Sign-in and account checks need a connection. Offline mode shows a connection-required page. Finish your account steps and return home to install an available update.</p></details>
    </div>
    <section id="display"><h2>Display and data use</h2><BrowsingModeControl /></section>
  </article></PublicShell>;
}
