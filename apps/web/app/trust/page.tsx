import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { LegalLink, PublicShell, SupportContact } from '@/components/public-shell';
import { getLegalLinks } from '@/lib/legal-links';
import { legalPages, ownLegalPage } from '@/lib/legal-text';
import { securityReportUrl, trustFacts as facts } from '@/lib/trust-facts';

export const metadata = { title: 'Privacy and trust', description: 'How AccessLobby protects your account, what it keeps, who can see it, and what is not in place yet.' };

/** States only what this release does. A new claim needs its evidence in TRU-001. */
export default async function Trust() {
  const legal = await getLegalLinks();
  const drafts = (['privacy', 'terms'] as const).filter(document => ownLegalPage(legal[document].url) && legalPages[document].draft);
  return <PublicShell legal={legal}><article className="reading-page"><p className="eyebrow">Privacy and trust</p><h1>How AccessLobby looks after your account</h1>
    <p className="reading-lede">What we protect, what we keep and who can see it. We also say what is not in place yet.</p>
    <section aria-labelledby="protect"><h2 id="protect">How your account is protected</h2><ul className="check-list">
      <li>Your password is stored only as a secure hash. Nobody at AccessLobby can read it, and connected apps never receive it.</li>
      <li>New passwords need at least {facts.passwordMinimum} characters. Repeated wrong attempts slow down or pause sign-in.</li>
      <li>You can add an authenticator app, a security key or a passkey on your <Link href="/security">Security</Link> page.</li>
      <li>You can see your recorded app sessions and sign out your other devices.</li>
      <li>You can save a recovery key, in case you lose access to your email address.</li>
    </ul></section>
    <section aria-labelledby="keep"><h2 id="keep">What we keep</h2><ul className="check-list">
      <li>Your name, email address and sign-in methods, in the sign-in service.</li>
      <li>A scrambled code made from your confirmed email address, so that support can find your account.</li>
      <li>Your email address, only if you manage an app and ask us to email you about new requests for it.</li>
      <li>Your AccessLobby ID, organizations, connected apps and app access, in a separate database, with a copy of the name on your account.</li>
      <li>The apps you mark as favourites, and when you last signed in to each connected app. AccessLobby shows your favourites only to you.</li>
      <li>What an organization records about you as a member: your teams, your job, and whether you are a guest or supplier. We also keep the requests for access you make there, with your reasons, and any access you lend or are lent.</li>
      <li>The name you choose to show to an organization, until you remove it or leave.</li>
      <li>Contact names and email addresses that an organization gives for itself.</li>
      <li>Email addresses that organizations invite, until {facts.invitationAddressDays} days after the invitation ends.</li>
      <li>Sign-in records for {facts.signInRecordDays} days. You can see your own security history for {facts.securityHistoryDays} days.</li>
      <li>Only the cookies needed to run the service. There are no advertising or tracking cookies.</li>
    </ul></section>
    <section aria-labelledby="apps"><h2 id="apps">What connected apps receive</h2>
      <p>An app you sign in to can receive your name, email address, AccessLobby ID and organization memberships. On AccessLobby, the people who run that app also see your name in their list of who may enter. Each app keeps its own data under its own rules, and AccessLobby does not read it. An app your organization uses can also ask whether you may do a certain thing there.</p>
      <p>See them under <Link href="/apps/connected">Connected apps</Link>. There you can pick the one organization, or none, that an app sees, or disconnect the app. Disconnecting ends AccessLobby sign-in to that app. It does not delete what the app already holds.</p></section>
    <section aria-labelledby="staff"><h2 id="staff">What our operators can do</h2><ul className="check-list">
      <li>Operators need a role for each kind of work. Every change they make is recorded, and those records cannot be edited or deleted through the service.</li>
      <li>The operator console shows the name on your account, your AccessLobby ID, organizations, apps and sessions, but not your sign-in email address. An operator who already knows your whole email address can find your account with it, for example when you ask for help. Each search is recorded. The few people who run the sign-in service can see email addresses. Operators can also read the contacts an organization gives for itself.</li>
      <li>An operator can suspend an account. You then cannot use it to enter connected apps.</li>
      <li>An operator can suspend an organization that breaks the rules. Nobody can then work for it in connected apps. Its members keep their own accounts, and nothing is deleted. Its owners see that it is suspended and can ask us about it.</li>
      <li>When more than one operator could approve it, giving someone a powerful role or completing an account deletion takes two of them, within {facts.approvalDays} days.</li>
    </ul></section>
    <section aria-labelledby="choices"><h2 id="choices">Your choices</h2>
      <p>Under <Link href="/identity#your-data">Your data</Link> you can download a copy of your AccessLobby data, or ask for your account to be deleted. We answer a deletion request within {facts.deletionDays} days. Records that the request was handled stay, without your name or email address.</p></section>
    <section aria-labelledby="missing"><h2 id="missing">Not in place yet</h2><ul className="product-later">
      {drafts.length > 0 && <li>{drafts.length === 2 ? <>The <LegalLink document="privacy" legal={legal} /> and <LegalLink document="terms" legal={legal} /> are drafts. A lawyer has not reviewed them and they are not in force.</>
        : <>The <LegalLink document={drafts[0]!} legal={legal} /> is a draft. A lawyer has not reviewed it and it is not in force.</>}</li>}
      <li>We hold no security certification and publish no outside audit.</li>
      <li>We have not published a list of our suppliers, where they keep data, or how long backups and server logs are kept.</li>
      <li>Apart from the organization it sees, you cannot choose which details each app receives.</li>
      <li>AccessLobby does not check who a person is, or whether an organization is what it says it is.</li>
    </ul></section>
    <section aria-labelledby="report"><h2 id="report">Report a problem</h2>
      <p>Found a security weakness? <a href={securityReportUrl} rel="noopener noreferrer">Report it privately on GitHub</a>. You need a GitHub account, and only our team sees the report. Please do not post it in public.</p>
      <p>For anything else, <SupportContact legal={legal} lowercase fallback={<Link href="/help#support">see account help</Link>} />. AccessLobby is run by BPA CETECH GLOBAL LTD, Accra, Ghana.</p></section>
  </article></PublicShell>;
}
