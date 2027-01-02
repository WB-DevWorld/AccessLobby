import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { Code, DeveloperPage } from '@/components/developer-docs';

export const metadata = { title: 'Businesses and teams', description: 'When an account in your app should be an AccessLobby organization, which type fits, what to say, and how a business moves over from a personal account.' };

export default function BusinessesAndTeams() {
  return <DeveloperPage current="/developers/organizations" title="Businesses and teams"
    lede="An account that is neither a person nor an AI agent belongs to an AccessLobby organization.">
    <p>A person always signs in as themselves. An organization is what they act for. One person can belong to several, and keeps their personal account.</p>
    <nav className="developer-contents" aria-label="On this page"><ol>
      <li><a href="#rule">The rule</a></li><li><a href="#types">Pick the right type</a></li>
      <li><a href="#when">When to ask</a></li>
      <li><a href="#say">What to say</a></li><li><a href="#read">Read the choice</a></li>
      <li><a href="#move">Move over from a personal account</a></li><li><a href="#verified">What you may call verified</a></li>
      <li><a href="#outside">Apps from other companies</a></li><li><a href="#try">Try it</a></li></ol></nav>

    <section id="rule"><h2>The rule</h2>
      <dl className="developer-errors">
        <div><dt>A person</dt><dd><p>Signs in as themselves. They need no organization to use your app for themselves.</p></dd></div>
        <div><dt>A business, school or other group</dt><dd><p>Uses an organization. From now on, do not add your own kind of company, shop or team account beside it.</p></dd></div>
        <div><dt>An AI agent or a service</dt><dd><p>Gets <Link href="/developers/services">its own identity</Link>. If it works for a group, the organization owns it.</p></dd></div>
      </dl>
      <p>This is for new accounts and new account types. Accounts that exist already keep working, and move over when their owner is ready.</p>
      <p>What people gain:</p>
      <ul className="check-list">
        <li>Each colleague has their own sign-in, so nobody shares a password</li>
        <li>When someone leaves, the organization removes them in one place</li>
        <li>The work can belong to the organization, not to one person’s account</li>
        <li>If the person responsible for a service or an agent leaves, another manager can take over</li>
      </ul></section>

    <section id="types"><h2>Pick the right type</h2>
      <p>An owner picks the type on the AccessLobby website. Your app reads it as <code>organizationType</code> and cannot set it. Help people with the right words:</p>
      <dl className="developer-errors">
        <div><dt>Business or company</dt><dd><p><code>business</code>. A registered company or a trading business, such as a shop, a supplier or an agency.</p></dd></div>
        <div><dt>Sole proprietor</dt><dd><p><code>sole_proprietor</code>. One person running their own business, registered or not.</p></dd></div>
        <div><dt>Nonprofit, charity or NGO</dt><dd><p><code>nonprofit</code>. Works for a cause rather than for profit.</p></dd></div>
        <div><dt>School or training centre</dt><dd><p><code>educational_institution</code>. Teaches or trains learners.</p></dd></div>
        <div><dt>Association</dt><dd><p><code>association</code>. A professional, trade or membership association.</p></dd></div>
        <div><dt>Cooperative</dt><dd><p><code>cooperative</code>. Owned and run together by its members, such as a farmers’ cooperative.</p></dd></div>
        <div><dt>Community organization</dt><dd><p><code>community_organization</code>. A local community or neighbourhood group.</p></dd></div>
        <div><dt>Government institution</dt><dd><p><code>government_institution</code>. A government body or public agency.</p></dd></div>
        <div><dt>Project organization</dt><dd><p><code>project_organization</code>. A temporary project or initiative, such as an event.</p></dd></div>
        <div><dt>Informal group</dt><dd><p><code>informal_group</code>. A small group or team that is not registered.</p></dd></div>
      </dl>
      <ul>
        <li><strong>What it does goes in the category,</strong> in its own words, such as “Hair salon” or “Hardware retail”.</li>
        <li><strong>Supplier, seller, agency and warehouse are not types.</strong> They are roles in your app. One organization can have several.</li>
        <li><strong>A brand, branch or second shop is not a new organization</strong> if the same business runs it. Keep it in your app, under that organization.</li>
        <li><strong>Nothing fits?</strong> The type may stay empty. Do not invent your own. There is no type for a household or family.</li>
      </ul></section>

    <section id="when"><h2>When to ask</h2>
      <p>Ask when the person does something that an organization usually does:</p>
      <ul>
        <li>They say that the account is for a business, school, charity or other group.</li>
        <li>They start selling, choose a business plan, or enter a company name or tax number.</li>
        <li>They want to invite a colleague or share a sign-in.</li>
        <li>They connect a service or an AI agent that works for a group.</li>
      </ul>
      <p>Do not guess from a name or an email address. Do not ask people who use your app for themselves.</p>
      <p>For a new business or group account, an organization is the way to make one. Say why, and let people stop and go on using your app as themselves. For someone who already works in a personal account, offer “Not now” and remember it. Ask again only when they do one of these things anew. Everything that worked before must keep working.</p></section>

    <section id="say"><h2>What to say</h2>
      <Code label="Suggestion for someone new">{`Is this for a business or another group?

Use an organization. Colleagues get their own sign-in,
and the work stays when someone leaves.
Your personal account stays yours.

[ Use an organization ]   [ It is just for me ]`}</Code>
      <Code label="Suggestion for someone who already works in a personal account">{`Do you use this account for a business or another group?

You can move that work to an organization.
You choose what moves. Nothing moves until you say yes.

[ See how it works ]   [ Not now ]`}</Code>
      <p>Do not promise a check, a badge or more trust. An organization brings none of these today.</p></section>

    <section id="read"><h2>Read the choice</h2>
      <p>The person chooses on the AccessLobby website which one organization your app may see, or none. The code kits read it: <Link href="/developers/kits#organization">Node.js</Link>, <Link href="/developers/kits/php#organization">PHP</Link> and <Link href="/developers/kits/python#organization">Python</Link>. Without a kit:</p>
      <Code label="Organization request and answer">{`GET {api}/v1/my-organizations
Authorization: Bearer {access token}
x-accesslobby-memberships-contract: accesslobby.memberships.v0.3

{ "contract": "accesslobby.memberships.v0.3",
  "choice": { "state": "chosen",
    "path": "/apps/connected/your-client-id/organization" },
  "organizations": [ { "id": "…", "name": "…", "role": "owner",
    "organizationStatus": "active", "typeStatus": "self_described", … } ], … }`}</Code>
      <dl className="developer-errors">
        <div><dt><code>not_chosen</code></dt><dd><p>“Use an organization” opens <code>choice.path</code> on the AccessLobby website.</p></dd></div>
        <div><dt><code>chosen</code></dt><dd><p>Use it while <code>organizationStatus</code> is <code>active</code>. If it is <code>suspended</code>, keep its data and let nobody act for it.</p></dd></div>
        <div><dt><code>none</code></dt><dd><p>The person said no. Keep a link in your settings and do not ask again by yourself.</p></dd></div>
        <div><dt><code>ended</code></dt><dd><p>They left, or it closed. Stop acting for it, keep its data, and offer <code>choice.path</code> again.</p></dd></div>
        <div><dt>No answer</dt><dd><p>Change nothing and offer to try again. Do not say that there is no organization.</p></dd></div>
      </dl>
      <p>Someone who has no organization yet can make one on that same page. To suggest the type, add <code>?type=business</code> or another type code to <code>choice.path</code>. They can change it.</p>
      <p>Making an organization shares nothing. The person presses “Save choice” to share it, then a button takes them back to your app: to its launch link, or to its front page if it has none. “Not now” records nothing.</p>
      <ul>
        <li>Call <code>/v1/me</code> with the person’s token before you send them. Otherwise the page says that your app is not connected.</li>
        <li>You cannot send a return address or a value of your own. Remember the page they were on in your own session.</li>
        <li>Read the choice again when they arrive.</li>
      </ul>
      <p>Store the organization’s <code>id</code>, never its name: two organizations can have the same one. Their role says what they are in AccessLobby. Your app decides what they may do. Check again before a change, as with every membership.</p></section>

    <section id="move"><h2>Move over from a personal account</h2>
      <p>The person keeps the same AccessLobby account. Never ask them to make a second one. AccessLobby cannot turn a person’s account into an organization, and does not need to: only the work in your app moves.</p>
      <ol className="developer-steps">
        <li><strong>Open the organization in your app.</strong> An owner or administrator chooses it and opens a separate, empty account or workspace for it.</li>
        <li><strong>Show what can move.</strong> List listings, files, pages and settings. Nothing is ticked. Private messages and personal files are marked as such.</li>
        <li><strong>Say what does not move.</strong> Money, past invoices, running plans and signed agreements stay with whoever made them, until your own rules or your support say otherwise.</li>
        <li><strong>Confirm.</strong> Show both accounts by name. Ask for a fresh sign-in if money or public pages are involved.</li>
        <li><strong>Move in one step.</strong> All of it or none of it. Keep IDs, dates, reviews and who made what. Old web addresses lead to the new place.</li>
        <li><strong>Keep a way back.</strong> Record what moved, when and by whom, and let an owner undo it for a while, for example 30 days.</li>
        <li><strong>Bring colleagues.</strong> They are invited to the organization on AccessLobby and sign in as themselves. Then change any password they shared.</li>
      </ol>
      <p><strong>If the whole page is the business,</strong> you can hand it over instead: the page keeps its address, followers and history and now belongs to the organization, and the person gets a new, empty personal page. Show both results first, and ask about private messages and money separately.</p>
      <p>If you cannot move things yet, say so and let both accounts stand side by side. Starting new work in the organization is a good first step. Never delete the personal account because it is empty.</p>
      <p>A public page can outlive the people who run it. Your service can <Link href="/developers/services#standing">ask about people who are away</Link> and learn that a membership ended or that the organization is suspended. Hide or freeze the page then, but delete nothing.</p>
      <p><strong>Tell people to add a second owner.</strong> Every organization needs one within 90 days, also when someone runs a business alone. AccessLobby reminds the owner. Without one in time, the organization is frozen until there is a second owner. Your app then reads <code>organizationStatus</code> as <code>suspended</code>. Your service can <Link href="/developers/services#standing">ask whether it is frozen</Link>.</p>
      <p>Say why: a second person is accountable for the account if something happens, which protects the business and its customers. It does not make them a legal owner or co-founder of the business.</p></section>

    <section id="verified"><h2>What you may call verified</h2>
      <p>Nothing yet. Anyone can make an organization and choose its name, type and category. AccessLobby checks none of them today, so show them as “self-described”.</p>
      <p>Say “verified” only when <code>typeStatus</code> is <code>verified</code>. No organization has that today. If your app needs a proven business, for example before you pay out money, do your own check and say that it is yours.</p>
      <p>Never give a permission because of a type, a role or a name.</p></section>

    <section id="outside"><h2>Apps from other companies</h2>
      <p>The same rule and advice apply to every app. But sign-in for apps from other companies is not open yet, and they will read an organization in another way:</p>
      <ul>
        <li>The organization’s owner or administrator must first allow your app. Then each person decides for themselves.</li>
        <li>You receive the organization’s name, the person’s role and the workspace reference from your own app. You do not receive the organization’s AccessLobby ID, its type or its members.</li>
        <li><code>/v1/my-organizations</code> is not for you. Use the workspace reference to know the organization again.</li>
      </ul></section>

    <section id="try"><h2>Try it</h2>
      <ul className="check-list">
        <li>A person can use your app for themselves without an organization</li>
        <li>“Not now” is remembered, and nothing that existed stops working</li>
        <li>Someone without an organization can make one, share it and land back where they were</li>
        <li>Two organizations with the same name stay apart</li>
        <li>Someone who leaves the organization cannot act for it, and still has their personal account</li>
        <li>After a move, old links work, and nothing exists twice or is missing</li>
        <li>An outage says “try again”, never “no organization”</li>
      </ul></section>
  </DeveloperPage>;
}
