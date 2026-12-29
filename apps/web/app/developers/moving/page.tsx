import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { Code, DeveloperPage } from '@/components/developer-docs';

export const metadata = { title: 'Move your users in', description: 'How an app that already has users moves them to AccessLobby sign-in without losing or mixing up an account.' };

export default function MoveYourUsersIn() {
  return <DeveloperPage current="/developers/moving" title="Move your users in"
    lede="Each person connects their own account once. You never send AccessLobby a list of users or passwords.">
    <p>Your users keep their account, history and permissions in your app. Only the way they sign in changes.</p>
    <nav className="developer-contents" aria-label="On this page"><ol>
      <li><a href="#prepare">Prepare</a></li><li><a href="#connect">Let people connect their account</a></li>
      <li><a href="#new">Stop accidental second accounts</a></li><li><a href="#invite">Ask everyone</a></li>
      <li><a href="#finish">Retire the old sign-in</a></li><li><a href="#fix">When something goes wrong</a></li></ol></nav>

    <section id="prepare"><h2>1. Prepare</h2>
      <p>First make a new account work, using <Link href="/developers/connect">Connect your app</Link> or a <Link href="/developers/kits">code kit</Link>. Then add a table for the links:</p>
      <Code label="Table that links accounts">{`CREATE TABLE accesslobby_links (
  user_id    bigint PRIMARY KEY REFERENCES users (id),
  issuer     text NOT NULL,
  subject    text NOT NULL,
  person_id  uuid NOT NULL,
  linked_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (issuer, subject),
  UNIQUE (issuer, person_id)
);`}</Code>
      <p>One account then has one person, and one person has one account. The database refuses anything else.</p>
      <ul>
        <li><strong>Keep sign-up open during the move.</strong> To AccessLobby, everyone who connects is new to your app. While your app’s sign-up is closed there, they are refused.</li>
        <li><strong>If your app needs an entry grant,</strong> each person needs an AccessLobby account and a grant before they connect. For a large group, let every signed-in person enter and keep your own permissions.</li>
      </ul></section>

    <section id="connect"><h2>2. Let people connect their account</h2>
      <p>Add “Connect AccessLobby” to your account settings. It needs two proofs in one short visit: your old sign-in, and a fresh AccessLobby sign-in.</p>
      <ol className="developer-steps">
        <li><strong>Start signed in.</strong> The person is signed in to your app the old way. On your server, remember that session, <code>state</code>, <code>nonce</code> and the time.</li>
        <li><strong>Ask for a fresh sign-in.</strong> Send them to AccessLobby with <code>prompt=login</code> and <code>max_age=0</code>.</li>
        <li><strong>Check what comes back.</strong> Do all the usual token, <code>/v1/me</code> and <code>/v1/application-entry</code> checks. <code>auth_time</code> must not be before the start; allow 5 seconds of clock difference. Allow them only when you asked with <code>prompt=login</code> yourself. Otherwise a password typed in another app a moment ago would count as fresh in yours.</li>
        <li><strong>Check the old session again.</strong> It must still be the same one, for the same user.</li>
        <li><strong>Confirm.</strong> Show both accounts and let the person say yes.</li>
        <li><strong>Save the link</strong> in one database transaction, and note it in your security log.</li>
      </ol>
      <p>The code kits do steps 1 to 4 and check the yes in step 5: <Link href="/developers/kits#existing">Node.js</Link>, <Link href="/developers/kits/php#existing">PHP</Link> and <Link href="/developers/kits/python#existing">Python</Link>. You build the page that asks, and save the link.</p>
      <p><strong>Never link by email address.</strong> People change addresses, share them and mistype them. A match proves nothing.</p></section>

    <section id="new"><h2>3. Stop accidental second accounts</h2>
      <p>Someone with an old account may press “Sign in with AccessLobby” before connecting. When you find no link for them, do not create an account at once. Ask:</p>
      <Code label="Question for someone without a link">{`Do you already have an account with us?

[ Yes, connect my account ]   goes to your old sign-in, then to step 2
[ No, I am new here ]         creates a new account`}</Code>
      <p>If you can see that the email address is already in use, still do not say so. Offer both choices to everyone.</p></section>

    <section id="invite"><h2>4. Ask everyone</h2>
      <ul className="check-list">
        <li>Start with your own team, then a small group, then everyone</li>
        <li>After an old sign-in, offer to connect, with “Not now”</li>
        <li>Say what changes, what stays the same and by when</li>
        <li>Count every week how many active users are connected</li>
        <li>Let people who connected use either way in until you finish</li>
      </ul></section>

    <section id="finish"><h2>5. Retire the old sign-in</h2>
      <p>Do this when nearly all active users are connected and the count has stopped rising.</p>
      <ol className="developer-steps">
        <li><strong>Turn off the old sign-in for connected people.</strong> Remove their old password from your database.</li>
        <li><strong>Move it out of the way for the rest.</strong> Keep it behind “I have an older account”, where it leads only to connecting.</li>
        <li><strong>Keep your password reset working</strong> for that page. People who return after a year need it.</li>
        <li><strong>Keep one emergency way in</strong> for your administrators that does not use AccessLobby. See <Link href="/developers/outages#emergency">Outages</Link>.</li>
      </ol></section>

    <section id="fix"><h2>6. When something goes wrong</h2>
      <dl className="developer-errors">
        <div><dt>That AccessLobby account is linked to another account here</dt>
          <dd><p>Stop and change nothing. Tell the person to sign in to the other account, or to contact your support. Never move the link by yourself.</p></dd></div>
        <div><dt>Someone now has two accounts</dt>
          <dd><p>Keep both until support has checked that both belong to the same person. Merging accounts is your app’s own decision, and it cannot be undone by unlinking.</p></dd></div>
        <div><dt>Someone linked the wrong account</dt>
          <dd><p>Let support remove the link after checking who they are. Record who did it and why, and end that person’s sessions. Then they connect again.</p></dd></div>
        <div><dt>You must stop the move</dt>
          <dd><p>Hide the button. Links and accounts stay as they are, and people without a link notice nothing. Do not remove old passwords before step 5, or this way back is gone.</p></dd></div>
      </dl></section>
  </DeveloperPage>;
}
