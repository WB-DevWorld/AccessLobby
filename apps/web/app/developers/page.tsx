import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { DeveloperPage } from '@/components/developer-docs';
import { developerEnvironments } from '@/lib/developer-docs';
import { statusPageUrl } from '@/lib/status-page';

export const metadata = { title: 'Developers', description: 'Let people sign in to your app with AccessLobby: how to register, connect and go live.' };

export default function Developers() {
  return <DeveloperPage current="/developers" title="Add AccessLobby sign-in to your app"
    lede="People use one account for every app that supports it. You keep your own users, permissions and data.">
    <section><h2>Who can connect today</h2>
      <p>AccessLobby approves every app before it goes live. Sign-in for apps from other companies is not open yet. You can read everything here and request a connection, but an app from another company will not be activated for now.</p></section>
    <section><h2>What you get, and what stays yours</h2>
      <ul className="check-list">
        <li>Sign-in with standard OpenID Connect</li>
        <li>A lasting ID for each person that does not change when their email does</li>
        <li>An answer to “may this person enter my app?”</li>
        <li>A check that tells you when someone signed out, was suspended or lost access</li>
      </ul>
      <p>Signing in never gives anyone a role in your app. Accounts, permissions, payments and content stay in your app.</p></section>
    <section><h2>From request to live</h2>
      <ol className="developer-steps">
        <li><strong>Try it.</strong> Make a <Link href="/apps/manage/tests">test app</Link>. It works on your own computer in about a minute, without a review.</li>
        <li><strong>Register.</strong> Open <Link href="/apps/manage">developer tools</Link> and enter a client ID, your exact callback address and your sign-out return address.</li>
        <li><strong>Prove your domain.</strong> Add the DNS record we show you, then choose “Verify DNS record”.</li>
        <li><strong>Get reviewed.</strong> Someone other than you reviews the request. Changing an address later needs a new review.</li>
        <li><strong>Go live.</strong> Once your app is activated, sign-in works for the people your entry setting allows.</li>
        <li><strong>Connect.</strong> Follow <Link href="/developers/connect">Connect your app</Link>. Build on staging first, then register again on production.</li>
      </ol></section>
    <section><h2>Addresses</h2>
      <p>Use each address exactly as written. Staging and production are separate: accounts, IDs and registrations do not carry over.</p>
      {developerEnvironments.map(environment => <div key={environment.name} className="developer-environment">
        <h3>{environment.name}</h3><p>{environment.purpose}</p>
        <dl><div><dt>Issuer</dt><dd><code>{environment.issuer}</code></dd></div><div><dt>API</dt><dd><code>{environment.api}</code></dd></div>
          <div><dt>Website</dt><dd><code>{environment.web}</code></dd></div></dl>
      </div>)}</section>
    <section><h2>Using WordPress?</h2>
      <p>Use the <Link href="/developers/wordpress">WordPress plugin</Link>. No code is needed, and it works with WooCommerce.</p></section>
    <section><h2>Need help?</h2>
      <p>If something stops working, look at the <a href={statusPageUrl}>status page</a> first. It covers production and staging.</p>
      <p>Note the request ID from the API’s answer and the time it happened, then see <Link href="/help#support">support</Link>. Never send a token, key or receipt.</p></section>
  </DeveloperPage>;
}
