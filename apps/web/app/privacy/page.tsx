import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { LegalLink, PublicShell, SupportContact } from '@/components/public-shell';
import { getLegalLinks } from '@/lib/legal-links';
export const metadata = { title: 'Privacy information' };
export default async function Privacy() {
  const legal = await getLegalLinks();
  return <PublicShell legal={legal}><article className="reading-page"><p className="eyebrow">Your information</p><h1>Understand what belongs where.</h1><p className="reading-lede">A short summary of how AccessLobby handles your information. The full <LegalLink document="privacy" legal={legal} /> and <LegalLink document="terms" legal={legal} /> set out the details.</p>
    <section><h2>Your AccessLobby identity</h2><p>AccessLobby maintains a lasting person ID, its lifecycle status and the link to the sign-in provider. Email addresses and provider identifiers do not replace that person ID.</p></section>
    <section><h2>Sign-in and sessions</h2><p>The identity provider manages credentials and sign-in challenges. AccessLobby uses protected, time-limited session cookies and a separate cookie for your selected organization view. Account pages do not display tokens or session secrets.</p></section>
    <section><h2>Organizations and applications</h2><p>AccessLobby records organization memberships, invitations, application requests, domain verification and broad app-entry grants, along with relevant audit events. When someone invites a person by email, AccessLobby keeps that address until 30 days after the invitation is answered, withdrawn or expires. Each connected app keeps its own account information and resource permissions.</p></section>
    <section><h2>Browser storage and offline use</h2><p>Your theme and browsing preferences stay in this browser when storage is available. The installed app may cache approved public assets and an offline information page. Account pages, sign-in responses and private identity or permission data are not stored in its service-worker cache.</p></section>
    <section><h2>Questions or account changes</h2><p>Download a copy of everything AccessLobby holds about you from <Link href="/identity#your-data">Your data</Link> on your identity page. Change your name, email address or password in your sign-in settings. For information held inside another app, contact that app’s administrator. For other questions about your AccessLobby data, <SupportContact legal={legal} lowercase fallback={<Link href="/help#support">see account help</Link>} />.</p><Link className="text-link" href="/help#support">Account help →</Link></section>
  </article></PublicShell>;
}
