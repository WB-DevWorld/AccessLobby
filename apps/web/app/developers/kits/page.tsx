import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { Code, DeveloperPage } from '@/components/developer-docs';

export const metadata = { title: 'Code kit for Node.js', description: 'Ready-made AccessLobby sign-in for Next.js apps and Node.js servers.' };

export default function CodeKit() {
  return <DeveloperPage current="/developers/kits" title="Code kit for Node.js"
    lede="Sign-in, session checks and sign-out for Next.js apps and Node.js servers, with every check in the guide already done.">
    <section id="install"><h2>1. Install it</h2>
      <p>You need Node.js 20 or newer. The kit is not on npm yet, so build the package from our source and add it to your project:</p>
      <Code label="Install commands">{`git clone --depth 1 https://github.com/wb-devworld/accesslobby
npm pack ./accesslobby/packages/node-kit
npm install ./accesslobby-node-kit-0.4.0.tgz`}</Code></section>

    <section id="settings"><h2>2. Add your settings</h2>
      <Code label="Environment settings">{`ACCESSLOBBY_ISSUER={issuer}
ACCESSLOBBY_API={api}
ACCESSLOBBY_CLIENT_ID=your-client-id
APP_ORIGIN=https://your-app.example
COOKIE_SECRET={random, at least 32 characters}`}</Code>
      <p>The issuer and API are on the <Link href="/developers">overview page</Link>. Register <code>https://your-app.example/auth/callback</code> as your callback address and <code>https://your-app.example/</code> as your sign-out return address.</p>
      <p>Make the cookie secret with <code>openssl rand -base64 32</code>. Changing it signs everyone out.</p></section>

    <section id="next"><h2>3. Next.js</h2>
      <p>Put your settings in <code>lib/accesslobby.ts</code>:</p>
      <Code label="lib/accesslobby.ts">{`import { createNextAccessLobby } from '@accesslobby/node-kit/next';

export const accessLobby = createNextAccessLobby({
  issuer: process.env.ACCESSLOBBY_ISSUER!,
  api: process.env.ACCESSLOBBY_API!,
  clientId: process.env.ACCESSLOBBY_CLIENT_ID!,
  origin: process.env.APP_ORIGIN!,
  cookieSecret: process.env.COOKIE_SECRET!,
  privateKey: process.env.ACCESSLOBBY_PRIVATE_KEY, // optional
  async onSignIn(person) {
    // Find or create your own user by person.id, never by email.
    return { userId: await findOrCreateUser(person) };
  },
});`}</Code>
      <p>Add the sign-in routes in <code>app/auth/[step]/route.ts</code>:</p>
      <Code label="app/auth/[step]/route.ts">{`import { accessLobby } from '@/lib/accesslobby';
export const { GET, POST } = accessLobby.handlers;`}</Code>
      <p>Then in each page that needs a person:</p>
      <Code label="A page that needs a person">{`const session = await accessLobby.getSession();
if (session.state === 'signed-out') redirect('/auth/sign-in?returnTo=/reports');
if (session.state === 'unavailable') return <p>Please try again soon.</p>;
session.person.id;    // lasting AccessLobby ID
session.data?.userId; // what onSignIn returned`}</Code>
      <p>Call <code>getSession()</code> in every page, action and route that needs a person. A check in the layout alone does not protect them.</p></section>

    <section id="node"><h2>4. Any other Node.js server</h2>
      <p>Import <code>createAccessLobby</code> from <code>@accesslobby/node-kit</code>, with the same settings. It takes a standard <code>Request</code> and gives back a <code>Response</code>:</p>
      <Code label="Routes on a Node.js server">{`GET  /auth/sign-in   accessLobby.signIn(request)
GET  /auth/callback  accessLobby.callback(request)
POST /auth/sign-out  accessLobby.signOut(request)
     any page        await accessLobby.session(request)`}</Code>
      <p>There is a complete small server in the kit’s <code>examples</code> folder.</p></section>

    <section id="sign-out"><h2>5. Add the sign-out buttons</h2>
      <Code label="Sign-out form">{`<form method="post" action="/auth/sign-out">
  <button>Sign out of this app</button>
  <button name="everywhere" value="1">Sign out of AccessLobby and connected apps</button>
</form>`}</Code></section>

    <section id="organization"><h2>6. If your app works for organizations</h2>
      <p>People choose one organization to share with your app, or none. Add two settings to read it:</p>
      <Code label="Organization settings">{`organization: true,
website: 'https://accesslobby.com',`}</Code>
      <Code label="Using the organization">{`const { organization } = session;
if (organization.state === 'chosen' && organization.status === 'active') {
  organization.id; organization.name; organization.role;
}
if (organization.state === 'not_chosen' || organization.state === 'ended') {
  // Show a link to organization.chooseUrl
}`}</Code>
      <ul>
        <li>Give <code>https://your-app.example/auth/sign-in</code> as your launch link. People return there after choosing, so your app sees the new choice at once.</li>
        <li>Someone without an organization can create one on that page. To suggest its type, add <code>?type=business</code> or another type code to the link. They can change it.</li>
        <li>If the state is <code>none</code>, the person chose to share nothing. Do not keep asking.</li>
        <li>If it is <code>unavailable</code>, we could not check. Ask them to try again.</li>
        <li>The role is their role in AccessLobby. Your app still decides what they may do.</li>
      </ul></section>

    <section id="fresh"><h2>7. Ask for the password again</h2>
      <p>Send the person to <code>/auth/sign-in?fresh=1</code> before something sensitive, or when your app does not want to use a sign-in made for another app. They enter their password or use their passkey, even if they are already signed in to AccessLobby. The kit refuses the return if they did not.</p>
      <p>If the page shows somebody else’s name, “Not you?” lets another person sign in. So check that <code>session.person.id</code> is still the person you expect. <code>session.signedInAt</code> tells you when the person last did this.</p></section>

    <section id="one-host"><h2>8. Several apps on one host name</h2>
      <p>Register each app on its own, then keep their cookies apart:</p>
      <Code label="Cookie settings for an app under a path">{`callbackPath: '/shop/auth/callback',
cookieName: 'shop',
cookiePath: '/shop',`}</Code>
      <p>This stops mix-ups, not attacks: pages on one host name can reach each other. Give apps you do not trust their own host names.</p></section>

    <section id="after-buying"><h2>9. An account after buying as a guest</h2>
      <p>Offer it on the order page: “Create an account to follow this order”. Fill in the address the person already typed:</p>
      <Code label="Sign-up with the address filled in">{`// In your own route, for example /order/create-account
const start = new URL('/auth/sign-in?create=1&returnTo=/orders', request.url);
return accessLobby.signIn(new Request(start), { email: order.email });`}</Code>
      <ol>
        <li>They type their name and get an email.</li>
        <li>Its link confirms the address and asks them to choose a password.</li>
        <li>They come back to your app, signed in. On another device they sign in there themselves.</li>
      </ol>
      <p>Read the address on your server, never from the page’s address. Add the order to the account only if <code>person.emailVerified</code> is true and <code>person.email</code> is the order’s address.</p></section>

    <section id="existing"><h2>10. Connect accounts you already have</h2>
      <p>For an app that had its own sign-in first. Each person proves both accounts, sees them side by side and says yes. Read <Link href="/developers/moving">Move your users in</Link> first: it has the table for the links and the whole plan.</p>
      <Code label="Connecting an account in Node.js">{`import { SignInError } from '@accesslobby/node-kit';

const account = \`\${old.sessionId}:\${old.userId}\`; // your old sign-in

// A button for someone signed in the old way
return accessLobby.connect(request, { account, confirmPath: '/account/connect' });

// The page /account/connect: show both accounts and ask
const waiting = await accessLobby.pendingConnection(request, { account });
waiting?.person.email; // null when nothing waits: offer the button again

// The form on that page sends a POST
return accessLobby.finishConnection(request, {
  account,
  returnTo: '/account',
  async save(person) {
    if (!await addLink(old.userId, person)) {
      throw new SignInError('already_connected', 'link_exists');
    }
    return { userId: old.userId }; // becomes session.data
  },
});`}</Code>
      <p>In a Next.js page, use <code>getPendingConnection({'{ account }'})</code> for the middle step.</p>
      <ul>
        <li>Give <code>account</code> your old session’s ID and the user’s ID, read on your server. If either changes on the way, nothing is connected.</li>
        <li>Nothing is saved before the person says yes. They have 10 minutes. The first step always asks for their password or passkey again.</li>
        <li><code>save</code> must refuse a second link, for the user and for the person, in one database transaction. If the same link is already there, let it succeed: people press twice.</li>
        <li>Write a line in your security log when you save.</li>
      </ul></section>

    <section id="limits"><h2>Good to know</h2>
      <ul>
        <li>The browser gets one encrypted cookie that scripts cannot read. It never gets a token.</li>
        <li>A session lasts about 15 minutes. After that, <code>/auth/sign-in</code> normally renews it without a password.</li>
        <li>Keep what <code>onSignIn</code> returns small, such as an ID. It is stored in the cookie, which holds about 4,000 characters.</li>
        <li>“Sign out of this app” removes the cookie from that browser. If you run several server processes, a stolen copy of the cookie could work on another one until the session runs out. Signing out of AccessLobby ends every copy within 30 seconds.</li>
        <li>To prove it is your app, set the private key and <Link href="/developers/connect#keys">register its public half</Link>.</li>
      </ul>
      <p>Run the <Link href="/developers/connect#before-live">checks before you go live</Link>.</p></section>
  </DeveloperPage>;
}
