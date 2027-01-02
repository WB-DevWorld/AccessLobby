import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { Code, DeveloperPage } from '@/components/developer-docs';
import { keyPairCommand } from '@/lib/developer-docs';

export const metadata = { title: 'Services and AI agents', description: 'Let a service or an AI agent sign in to AccessLobby with its own key, and let your app check what it may do.' };

export default function ServicesAndAgents() {
  return <DeveloperPage current="/developers/services" title="Services and AI agents"
    lede="Software signs in as itself, with its own key, owner and end date. It never borrows a person’s account.">
    <nav className="developer-contents" aria-label="On this page"><ol>
      <li><a href="#register">Register it</a></li><li><a href="#token">Get a token</a></li>
      <li><a href="#pass">Get a pass for one app</a></li><li><a href="#check">Check a pass in your app</a></li>
      <li><a href="#person">Act for a person</a></li><li><a href="#standing">Ask about people who are away</a></li>
      <li><a href="#new-apps">Add sign-in for each new shop</a></li></ol></nav>

    <section id="register"><h2>1. Register it</h2>
      <p>Open <Link href="/apps/manage/agents">Services and agents</Link>. Say what it is for, which apps it may use, whether it may only read or also change things, and when it ends. Someone at AccessLobby reviews it.</p>
      <p>Make a key pair where the service runs, and add the public half on its page:</p>
      <Code label="Commands that make a key pair">{keyPairCommand}</Code>
      <p>The private key stays with the service. Never send it to anyone, including AccessLobby.</p></section>

    <section id="token"><h2>2. Get a token</h2>
      <p>The service signs a short statement with its private key and swaps it for a token. Its client ID is on its page and begins with <code>machine-</code>.</p>
      <Code label="Token request">{`POST {token_endpoint}
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials
&client_id=machine-…
&client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer
&client_assertion={a JWT signed with the private key}`}</Code>
      <Code label="Contents of the signed JWT">{`Header   { "alg": "ES256", "kid": "{key ID shown on its page}" }
Payload  { "iss": "machine-…", "sub": "machine-…", "aud": "{issuer}",
           "jti": "{new random value}", "iat": {now}, "exp": {now + 60 seconds} }`}</Code>
      <p>A token lasts five minutes. Ask for a new one when you need it.</p></section>

    <section id="pass"><h2>3. Get a pass for one app</h2>
      <Code label="Pass request and answer">{`POST {api}/v1/machine-passes
Authorization: Bearer {token}

{ "clientId": "the-app" }

{ "contract": "accesslobby.machine-pass.v0.1",
  "pass": "almp_…", "expiresAt": "…",
  "application": { "clientId": "the-app", "access": "read" } }`}</Code>
      <p>Send the pass to the app as <code>Authorization: Bearer</code>. It works in that app only, for five minutes.</p>
      <ul>
        <li>Take the app’s client ID from your own settings, never from the app.</li>
        <li>Never send the token itself to an app that belongs to someone else.</li>
        <li>An app of another owner needs that owner’s agreement first. Ask for it on the service’s page.</li>
      </ul></section>

    <section id="check"><h2>4. Check a pass in your app</h2>
      <p>If your app receives a pass, ask what its holder may do now:</p>
      <Code label="Entry question and answer">{`GET {api}/v1/machine-entry?clientId=your-client-id
Authorization: Bearer {the pass you received}

{ "contract": "accesslobby.machine-entry.v0.1",
  "identity": { "id": "…", "kind": "service", "name": "Stock sync", … },
  "application": { "clientId": "your-client-id", "access": "read" } }`}</Code>
      <ul>
        <li>Check the contract and that <code>clientId</code> is yours.</li>
        <li>With <code>read</code>, refuse anything that changes data.</li>
        <li>Ask for each new pass, and keep the answer for at most a minute. Then a stop reaches your app within that minute.</li>
        <li>Any other answer, or none, means no.</li>
      </ul>
      <p>The pass alone says nothing. Your app decides what “read” and “write” cover.</p></section>

    <section id="person"><h2>5. Act for a person</h2>
      <p>A person can let an AI agent act for them in one app, for up to 90 days. They open the link from the agent’s page, choose the app and what is allowed, and get a permission number to give to the agent. The agent adds it to the pass request as <code>permissionId</code>.</p>
      <p>Your app then finds <code>person</code> in the entry answer, with the same lasting ID as in <code>/v1/me</code>. Act only on that person’s data, and only within what they may do in your app. Without <code>person</code>, the agent acts for nobody but itself.</p>
      <h3>When the person wants to be asked first</h3>
      <p>A person can let an agent read, and have it ask before each change. The agent’s pass then says <code>asksBeforeChange</code> and can only read. For a change, the agent asks:</p>
      <Code label="Question to the person and its answer">{`POST {api}/v1/machine-changes
Authorization: Bearer {token}

{ "clientId": "the-app", "permissionId": "…",
  "summary": "Move Tuesday’s delivery to Friday 8 January." }

{ "contract": "accesslobby.agent-change.v0.1",
  "change": { "id": "…", "state": "waiting", "answerBy": "…", … } }`}</Code>
      <ul>
        <li>Send the person to <code>/apps/agents/{'{agent ID}'}</code>. They read exactly your words and answer within 24 hours.</li>
        <li>Look for the answer at most once a minute. After a yes, ask for a pass with <code>changeId</code> within the hour. It works once.</li>
        <li>The app finds <code>change</code> in the entry answer: do only what the words say, and only once for each <code>id</code>.</li>
      </ul></section>

    <section id="standing"><h2>6. Ask about people who are away</h2>
      <p>Your app notices a suspended or deleted account when that person returns. If they never do, a service with the same owner as your app can ask:</p>
      <Code label="Standing question and answer">{`POST {api}/v1/standing
Authorization: Bearer {token}

{ "clientId": "your-client-id", "people": ["3f0c…"] }

{ "contract": "accesslobby.standing.v0.1", …
  "people": [{ "id": "3f0c…", "standing": "closed", "closedAt": "…" }],
  "memberships": [] }`}</Code>
      <ul>
        <li>Send up to 100 IDs at a time. Every 15 minutes is often enough for most apps.</li>
        <li><strong>Suspended:</strong> hide what they published, and delete nothing.</li>
        <li><strong>Closed:</strong> the account was deleted. Remove their data under your own rules.</li>
        <li><strong>Unknown:</strong> AccessLobby does not tell you, for example because they disconnected your app. Never a reason to delete.</li>
      </ul>
      <p>To keep an organization’s public page right while nobody from it is signed in, ask about the organization itself:</p>
      <Code label="Organization question and answer">{`{ "clientId": "your-client-id", "organizations": ["9a41…"] }

{ …, "organizations": [{ "id": "9a41…", "standing": "suspended" }] }`}</Code>
      <ul>
        <li><strong>Suspended:</strong> hide its page and let nobody act for it. Show it again when it is active.</li>
        <li><strong>Frozen:</strong> it has no second owner yet. Let nobody act for it; its page may stay. It did nothing wrong, so do not call it suspended.</li>
        <li><strong>Not shared</strong> (<code>not_shared</code>): nobody who belongs to it shares it with your app now. Let nobody act for it, and delete nothing.</li>
        <li><strong>Unknown,</strong> or a value you do not know: change nothing.</li>
      </ul>
      <p>All fields and errors are in the <Link href="/developers/api#v1-standing">API list</Link>.</p></section>

    <section id="new-apps"><h2>7. Add sign-in for each new shop</h2>
      <p>A platform that runs many shops or sites can ask for the sign-in of each new one itself. Register a service for your organization and tick “It may ask for sign-in for new shops”. Then, with its token:</p>
      <Code label="Request for one new shop">{`POST {api}/v1/platform-applications
Authorization: Bearer {token}
Content-Type: application/json

{ "clientId": "shop-ama", "name": "Ama Shoes",
  "description": "Shoes and bags from Accra.",
  "redirectUri": "https://ama.example.com/auth/callback",
  "logoutUri": "https://ama.example.com/",
  "visibility": "hidden", "admission": "authenticated_open" }

{ "contract": "accesslobby.platform-application.v0.1", "created": true,
  "application": { "clientId": "shop-ama", "status": "address_proof_needed",
    "addressProof": { "type": "TXT", "host": "_accesslobby-verify.ama.example.com",
      "value": "accesslobby-verify=…", "verifiedAt": null }, … } }`}</Code>
      <ol>
        <li>Add the TXT record to the shop’s domain. Keep other records on the same name.</li>
        <li>Call <code>POST {'{api}'}/v1/platform-applications/{'{clientId}'}/check-address</code>. Until the record is visible it answers <code>origin_proof_missing</code>; wait a minute between tries.</li>
        <li>A person at AccessLobby reviews the shop. Read <code>GET {'{api}'}/v1/platform-applications/{'{clientId}'}</code> every few minutes until <code>status</code> is <code>active</code>, then show the sign-in button.</li>
      </ol>
      <ul>
        <li>The shops belong to your organization. Its owners and administrators see and manage them on the website.</li>
        <li>Sending the same request again is safe: it returns the first one, with <code>created: false</code>.</li>
        <li>Up to 20 shops can wait at a time.</li>
        <li><strong>not_approved</strong> is final for that client ID. Ask us why, then send a new request.</li>
        <li>Asking sets up sign-in only. It tells you nothing about people.</li>
      </ul></section>
  </DeveloperPage>;
}
