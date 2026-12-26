import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { Code, DeveloperPage } from '@/components/developer-docs';

export const metadata = { title: 'Outages', description: 'What your app should do while AccessLobby is unavailable, what to tell people, and how to try it before it happens.' };

export default function Outages() {
  return <DeveloperPage current="/developers/outages" title="When AccessLobby is unavailable"
    lede="Nobody new gets in, people already inside keep going for a moment, and nothing is deleted.">
    <p>Updates can interrupt sign-in for a minute or two, so your app will meet this. The code kits and the WordPress plugin already follow the rules for sign-in and sessions below.</p>
    <nav className="developer-contents" aria-label="On this page"><ol>
      <li><a href="#rules">What to do</a></li><li><a href="#say">What to tell people</a></li>
      <li><a href="#open">What should keep working</a></li><li><a href="#emergency">Keep an emergency way in</a></li>
      <li><a href="#try">Try it</a></li></ol></nav>

    <section id="rules"><h2>What to do</h2>
      <p>An outage is no answer within your time limit, an answer you cannot read, a 5xx, or a 429. Wait at most a few seconds for each call.</p>
      <dl className="developer-errors">
        <div><dt>Someone signs in</dt><dd><p>Refuse, and offer to try again. Create no account and no session. Answer with 503, never with “no access”.</p></dd></div>
        <div><dt>Someone is already signed in</dt><dd><p>Carry on for less than 90 seconds after the last good session check. Then answer 503 until a check succeeds. Keep the session, so the same person continues where they were. Its end time does not move.</p></dd></div>
        <div><dt>Someone signs out</dt><dd><p>End your own session at once. If you could not reach AccessLobby, say that other apps may still be signed in and offer to try again.</p></dd></div>
        <div><dt>You need an answer before a change</dt><dd><p>For entry, a membership, a company permission or a service’s pass, only a clear yes counts. No answer means no.</p></dd></div>
        <div><dt>You ask about people who are away</dt><dd><p>Change nothing and ask again later. An outage never means that an account is gone.</p></dd></div>
        <div><dt>The answer is 429</dt><dd><p>Wait for the seconds in <code>Retry-After</code>.</p></dd></div>
      </dl>
      <p>Try a failed session check again after about 15 seconds, not on every request. A 401 or 403 with a known code is a decision, not an outage: act on it at once.</p></section>

    <section id="say"><h2>What to tell people</h2>
      <Code label="Message for someone signing in">{`Sign-in is not available right now.
Your account is safe.
Please try again in a few minutes.

[ Try again ]`}</Code>
      <Code label="Message for someone already signed in">{`We cannot confirm your sign-in right now.
What you saved is safe.
Please try again in a moment.

[ Try again ]`}</Code>
      <p>Keep what the person was typing. Show the request ID if you got one.</p></section>

    <section id="open"><h2>What should keep working</h2>
      <ul className="check-list">
        <li>Public pages, search and prices</li>
        <li>Buying in a shop: anyone can order and pay as a guest. Tell a customer who was signed in that you cannot confirm their account right now, and what that changes, such as their own prices or their order list</li>
        <li>Payments and orders that were already accepted</li>
        <li>Messages from your payment provider and other systems</li>
        <li>Scheduled jobs that do not act for a signed-in person</li>
        <li>Your own health page, which should not fail because AccessLobby does</li>
      </ul>
      <p>So do not call AccessLobby for visitors who are not signed in, and do not make your app’s start depend on it.</p></section>

    <section id="emergency"><h2>Keep an emergency way in</h2>
      <p>Your administrators need a way to fix your app that does not use AccessLobby.</p>
      <ul>
        <li>One or two named accounts with a long password and a second step, used for nothing else.</li>
        <li>Reachable only from a private address, if you can.</li>
        <li>Every use is recorded and tells the team.</li>
        <li>Try it every few months.</li>
      </ul>
      <p>Do not open your old public sign-in when an outage starts. Someone who was suspended could then walk back in.</p></section>

    <section id="try"><h2>Try it</h2>
      <p>On your test copy, block the AccessLobby API for your server, for example in its firewall. Check each of these:</p>
      <ul className="check-list">
        <li>Public pages still open, at normal speed</li>
        <li>A new sign-in says “try again”, and no account appears</li>
        <li>Someone signed in keeps working, and gets the 503 page before 90 seconds have passed since the last good check</li>
        <li>After you remove the block, the same person continues without a new sign-in, unless their session has ended</li>
        <li>An administrator gets in through the emergency way</li>
      </ul>
      <p>To see whether AccessLobby answers, ask <code>{'{api}'}/health/ready</code>. Use it for your own alerts, not before each request. The <Link href="/developers/api#v1-peer-sessions-status">session check</Link> is what counts for a person.</p></section>
  </DeveloperPage>;
}
