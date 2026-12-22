import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { PublicShell, SupportContact } from '@/components/public-shell';
import { publicApplicationSupport } from '@/lib/application-support';
import { getLegalLinks } from '@/lib/legal-links';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Help signing in', robots: { index: false, follow: false } };

/** DEV-004: sign-in pages link here with the app the person came from. */
export default async function AppHelp({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  const [legal, app] = await Promise.all([getLegalLinks(), publicApplicationSupport(clientId)]);
  const address = app?.contact?.startsWith('mailto:') ? app.contact.slice('mailto:'.length) : null;
  return <PublicShell legal={legal}><article className="reading-page">
    <p className="eyebrow">Help</p><h1>{app ? `Help signing in to ${app.name}` : 'Help signing in'}</h1>
    <p className="reading-lede">AccessLobby handles the sign-in. The app handles everything after it.</p>
    <section><h2>You cannot sign in</h2>
      <p>For a forgotten password, a lost phone or a missing email, <Link href="/recovery">get sign-in help</Link>.</p>
      <p>For other help with your AccessLobby account, <SupportContact legal={legal} lowercase fallback={<>see <Link href="/help#support">recovery and support</Link></>} />.</p></section>
    <section><h2>{app ? `You need help with ${app.name}` : 'You need help with the app'}</h2>
      {app?.contact ? <>
        <p>{address ? <>Email <a className="text-link inline-text-link" href={app.contact}>{address}</a></>
          : <>Open <a className="text-link inline-text-link" href={app.contact} rel="noopener noreferrer">{new URL(app.contact).hostname}</a></>} for your access, data or payments there.</p>
        <p>The people who run {app.name} gave this contact. Never send them your AccessLobby password or a sign-in code.</p>
      </> : <p>{app ? `${app.name} has not given a support contact.` : 'We could not find a support contact for this app.'} Look for one inside the app or on its website.</p>}
    </section>
  </article></PublicShell>;
}
