import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { Code, DeveloperPage } from '@/components/developer-docs';

export const metadata = { title: 'Connect your app', description: 'The steps to add AccessLobby sign-in to a web app, with the checks each one needs.' };

export default function ConnectYourApp() {
  return <DeveloperPage current="/developers/connect" title="Connect your app"
    lede="Do the token work on your server and keep tokens out of the browser. Any OpenID Connect library works.">
    <p>There are code kits that do all of this for you: <Link href="/developers/kits">Node.js and Next.js</Link>, <Link href="/developers/kits/php">PHP and Laravel</Link>, and <Link href="/developers/kits/python">Python</Link>.</p>
    <nav className="developer-contents" aria-label="On this page"><ol>
      <li><a href="#send">Send the person to sign in</a></li><li><a href="#callback">Check what comes back</a></li>
      <li><a href="#person">Find out who they are</a></li><li><a href="#entry">Check they may enter</a></li>
      <li><a href="#session">Keep the session honest</a></li><li><a href="#sign-out">Sign out</a></li>
      <li><a href="#existing">Link existing accounts</a></li><li><a href="#keys">Prove it is your app</a></li>
      <li><a href="#switch">Let people switch apps</a></li>
      <li><a href="#before-live">Before you go live</a></li></ol></nav>

    <section id="send"><h2>1. Send the person to sign in</h2>
      <p>Read the addresses from <code>{'{issuer}/.well-known/openid-configuration'}</code>. Refuse the file if its <code>issuer</code> is not exactly the one you expect. Then redirect with the authorization code flow and PKCE:</p>
      <Code label="Sign-in request">{`GET {authorization_endpoint}
  ?response_type=code
  &client_id=your-client-id
  &redirect_uri=https://your-app.example/callback
  &scope=openid profile email
  &state={random, kept on your server}
  &nonce={random, kept on your server}
  &code_challenge={SHA-256 of your verifier, base64url}
  &code_challenge_method=S256`}</Code>
      <p>The callback address must match your registration character for character. For a “Create account” button, add <code>prompt=create</code>. It works only where AccessLobby and your app both accept new accounts.</p></section>

    <section id="callback"><h2>2. Check what comes back</h2>
      <p>Compare <code>state</code>, then exchange the code with your verifier at the token endpoint. Check both tokens with the issuer’s published keys before you use anything in them.</p>
      <ul>
        <li><strong>Both tokens:</strong> signed with RS256, <code>iss</code> is exactly your issuer, not expired. Allow 5 seconds of clock difference.</li>
        <li><strong>ID token:</strong> <code>aud</code> is your client ID and <code>nonce</code> is the one you sent.</li>
        <li><strong>Access token:</strong> <code>aud</code> includes <code>accesslobby-api</code>, <code>azp</code> is your client ID, and <code>sub</code> matches the ID token.</li>
      </ul></section>

    <section id="person"><h2>3. Find out who they are</h2>
      <Code label="Identity request and answer">{`GET {api}/v1/me
Authorization: Bearer {access token}
x-accesslobby-session-receipt: 1

{ "contract": "accesslobby.identity.v0.1",
  "person": { "id": "3f0c…", "status": "active" },
  "peerSession": { "receipt": "…", "expiresAt": 1798000000,
    "checkAfterSeconds": 30, "offlineGraceSeconds": 90, … },
  "requestId": "…" }`}</Code>
      <p>Store <code>person.id</code> with the issuer, <code>sub</code> and your own user ID. <code>person.id</code> is the lasting one. Never use an email address to decide who someone is.</p>
      <p>The receipt is a secret. Keep it on your server only.</p>
      <p>If your app needs a proven email address, require <code>email_verified</code> to be <code>true</code> in the ID token. Otherwise say so and link to <code>/verify-email</code> on the AccessLobby website.</p></section>

    <section id="entry"><h2>4. Check they may enter</h2>
      <Code label="Entry request and answer">{`GET {api}/v1/application-entry
Authorization: Bearer {access token}

{ "contract": "accesslobby.app-entry.v0.1",
  "clientId": "your-client-id", "admitted": true, … }`}</Code>
      <p>Do this before you create a local account. A refusal means no account and no session. Tell the person why, using the <Link href="/developers/api#errors">error list</Link>, and never show an outage as “no access”. After entry, your own permission rules still apply.</p>
      <p>On <code>application_entry_denied</code>, link to <code>/apps/enter/your-client-id</code> on the AccessLobby website. There the person can ask your app’s managers, who answer in developer tools. AccessLobby sends nobody a message about it. Keep a “Try again” link on your own page that still knows where the person was going.</p></section>

    <section id="return"><h2>Bring people back to their work</h2>
      <ul>
        <li><strong>Remember the page in your sign-in record, on your server,</strong> for at least 30 minutes. A confirmation email from AccessLobby works that long. Accept only paths of your own site.</li>
        <li><strong>Keep it when a sign-in fails.</strong> After a cancelled, late or refused sign-in, “Try again” starts a new one for the same page.</li>
        <li><strong>Check permission again on that page.</strong> A person’s rights may have changed, or somebody else may have signed in.</li>
        <li><strong>On a shared computer, let the next person be themselves.</strong> If somebody only leaves your app, AccessLobby still knows them, and the next press of “Sign in” may let the next person in under their name. Offer “AccessLobby and connected apps” when people sign out there, or start each sign-in with <code>prompt=login</code>. That page has a “Not you?” link.</li>
      </ul></section>

    <section id="session"><h2>5. Keep the session honest</h2>
      <p>When the person makes a request and 30 seconds have passed since the last check, ask whether the sign-in still stands:</p>
      <Code label="Session check request">{`POST {api}/v1/peer-sessions/status
Authorization: PeerSession {receipt}
x-accesslobby-client-id: your-client-id`}</Code>
      <ul>
        <li><strong>Active:</strong> carry on.</li>
        <li><strong>Not active, or <code>invalid_peer_session</code>:</strong> end that session in your app.</li>
        <li><strong>No answer, 429 or 5xx:</strong> carry on for less than 90 seconds since the last good check, then refuse until a check succeeds. <Link href="/developers/outages">Outages</Link> says what else to prepare.</li>
      </ul>
      <p>End your session no later than the receipt’s <code>expiresAt</code>, which is about 15 minutes after sign-in. Then send the person through sign-in again. While they are still signed in to AccessLobby they are normally not asked for a password.</p>
      <p>Need longer sessions? Send <code>2</code> instead of <code>1</code> when <code>/v1/consumer-capabilities</code> lists <code>accesslobby.peer-session.v0.2</code>. That receipt lasts up to 12 hours, or 2 hours without a visit. It is only safe with the 30-second check above. Store <code>idleExpiresAt</code> from each answer, and treat your session as ended when it passes.</p></section>

    <section id="sign-out"><h2>6. Sign out</h2>
      <p>Offer two choices:</p>
      <ul>
        <li><strong>This app only.</strong> End your own session.</li>
        <li><strong>AccessLobby and connected apps.</strong> End your own session, call <code>POST /v1/session/end</code> with the access token, then redirect to the issuer’s <code>end_session_endpoint</code> with your <code>client_id</code> and registered <code>post_logout_redirect_uri</code>. This covers one browser, not every device.</li>
      </ul>
      <p>You can also register a backchannel sign-out address, and the issuer will tell your server when a sign-in ends. Verify the signed token fully, act on it once, and ignore one that is invalid.</p></section>

    <section id="existing"><h2>7. Link existing accounts</h2>
      <p>If people already have accounts with you, let them sign in the old way first and then choose “Connect AccessLobby”. Ask for a fresh sign-in with <code>prompt=login</code>. Never link two accounts because their email addresses match. <Link href="/developers/moving">Move your users in</Link> has the whole plan.</p></section>

    <section id="keys"><h2>8. Prove it is your app</h2>
      <p>If your app has a server, give it a key. Then a copied client ID is not enough to finish a sign-in. Add the public half in developer tools, under your app’s keys.</p>
      <p>At the token endpoint, send these two fields with every request:</p>
      <Code label="Token request fields for an app key">{`client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer
client_assertion={a JWT signed with your private key}`}</Code>
      <Code label="Contents of the signed JWT">{`Header   { "alg": "ES256", "kid": "{key ID shown in developer tools}" }
Payload  { "iss": "your-client-id", "sub": "your-client-id", "aud": "{issuer}",
           "jti": "{new random value}", "iat": {now}, "exp": {now + 60 seconds} }`}</Code>
      <p>Deploy this first, check sign-in, then choose “Require a key”. To replace a key, add the new one, deploy it, then remove the old one. Both work in between.</p>
      <p>Apps that run only in a browser or on a phone cannot keep a key private. They use PKCE alone.</p></section>
    <section id="switch"><h2>9. Let people switch apps</h2>
      <p>Link to <code>/switch</code> on the AccessLobby website, for example as “Your apps” in your account menu. It shows the apps that person can open. Your app never learns which ones.</p>
      <p>For “Not you? Switch account”, link to <code>/accounts?client_id=your-client-id</code>. The person comes back to your app’s registered entry as the account they chose. When a callback brings a different <code>sub</code>, end the old session first and never move carts, drafts or roles across.</p></section>

    <section id="company-access"><h2>If companies use your app</h2>
      <p>An account for a business or another group uses an AccessLobby organization. <Link href="/developers/organizations">Businesses and teams</Link> says which type fits, what to say, and how existing accounts move over.</p>
      <p>An app that belongs to an organization can be given to another company’s staff. In <Link href="/apps/manage">developer tools</Link>, open your app and choose
        “Give this app to a company’s staff”. The company confirms it with its workspace reference in your app, then its owners decide who may do what.</p>
      <p>Before a change in that company’s workspace, ask whether the signed-in person may do it now:</p>
      <Code label="Company access check">{`POST {api}/v1/my-organization-access/check
Authorization: Bearer {access token}

{ "installationId": "…", "capability": "studio.write" }

{ "contract": "accesslobby.organization-access.v0.1",
  "decision": "eligible", "validBefore": "…", … }`}</Code>
      <p>The answer holds for one change, for at most 5 seconds. Anything other than an eligible answer, an outage included, means no. You never learn the company’s teams, other staff or other workspaces. The full list of answers is in the <Link href="/developers/api">API reference</Link>.</p></section>

    <section id="before-live"><h2>10. Before you go live</h2>
      <p>Try each of these on staging:</p>
      <ul className="check-list">
        <li>The same person gets the same account on a second sign-in</li>
        <li>A changed token, <code>state</code> or <code>nonce</code> is refused</li>
        <li>Someone without entry sees who to ask, and no account is created</li>
        <li>Signing out in AccessLobby ends the session in your app</li>
        <li>An outage says “try again”, never “no access”</li>
        <li>A second person on the same browser never sees the first person’s data</li>
      </ul>
      <p>In developer tools, open your app and choose “Check this app’s connection” to see which steps AccessLobby has seen it take.</p>
      <p>Then register the app on production and repeat the first check there.</p></section>
  </DeveloperPage>;
}
