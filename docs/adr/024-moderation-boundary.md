# ADR 024 — Moderation boundary: a platform contract for AccessLobby and every connected app

Status: **Accepted in part — 12 December 2026.** The owner accepted the points listed under "Owner decisions" below. Every other choice is an open decision (section 9), and its default applies until the owner decides. Written against main `a80dcb3`. This record changes no code, contract, migration or live setting. It builds on ADR 006, 007, 015–017, 021, 022 and 023, and it resolves ADR 023 open decision 8. Relates to issue #11. The code spells the entity `organization`; this record follows the code for field and route names.

Related documents:
- [Peer moderation guide](../peers/moderation.md): what every connected app must build and do.
- Matlao's [implementation of the platform contract](https://github.com/WB-DevWorld/ContentDomains/blob/docs/moderation-boundary-20261212/docs/MODERATION-BOUNDARY.md) (draft, branch `docs/moderation-boundary-20261212`, decision M-036).

All three use the same words and contract names (section 2).

## Owner request

On 12 December 2026 the owner asked: "Also setup all that is needed for all types of account moderation (and every other types of Moderations on Matlao app) and all kinds of moderations on Matlao; ensure they also dont conflict with AccessLobby and ownership or features and fuctions is not breached or duplicated or confused between AccessLobby and Matlao."

## Owner decisions

The owner answered on 12 December 2026 at 09:08 Accra time (UTC):

1. **Scope.** "This should be designed and built for AccessLobby and all apps that connects to it. Especially for our ecosystem of peer apps."
   - This record is a platform-wide contract for every app that connects to AccessLobby.
   - Ecosystem peer apps get all of it first.
   - External apps get the subset that applies to them: the signals in section 4. They get the referral contract only if an operator enables it for that app.
   - External publishers are not admitted today (roadmap B25).
2. **Verification.** "Individual and organisation verifications are handled by ZeroTrust Verify. Even other peer app send the task or the individuals and organisations to ZeroTrust Verify for verification and background checks."
   - ZeroTrust Verify is the ratified verifier. This resolves ADR 023 decision 8 and roadmap B37.
   - AccessLobby does not verify people or organisations, and it runs no KYC, KYB or background checks.
   - AccessLobby, peers and their staff send verification tasks to ZeroTrust Verify.
   - Section 6 proposes how a result becomes visible.
   - AccessLobby operators do not verify. They may still reset a misrepresented kind to `self_described`.
3. **Content of a suspended person.** "Yes hide."
   - When AccessLobby suspends a person, every connected app hides that person's public content while the suspension lasts.
   - Each app restores the content when the suspension is lifted.
   - On closure, the content stays hidden permanently, and each app then follows its own retention rules.
   - This supersedes the earlier recommendation to keep the content visible.
4. **Appeals.** "Yes that split."
   - Each system handles appeals about its own decisions.
   - Peer staff hear appeals about peer actions.
   - AccessLobby operators hear appeals about platform-wide actions.
5. **Referrals.** "Yes."
   - Peer staff may refer a person to AccessLobby for platform-wide action.
   - Only an AccessLobby operator decides.

## In plain English

AccessLobby knows **who** a person or organisation is. A connected app knows **what they did** in that app. ZeroTrust Verify checks **whether claims about them are true**.

**AccessLobby** decides only about the account as a whole: whether a person or organisation may use AccessLobby, and therefore any connected app.

**Each app** decides about everything inside the app. That covers its posts, comments, messages and reviews, and whether the person may post, sell or message there. Every app follows the same contract, so people meet the same rules everywhere.

Neither side copies the other's decisions. AccessLobby never stores or judges an app's content, and an app never changes an AccessLobby person or organisation.

When an app thinks a person should be stopped everywhere, it sends AccessLobby a short **referral**. The referral holds an ID and a category, never the content, and an AccessLobby operator decides.

If AccessLobby suspends someone, every app hides their public content until the suspension ends.

Verification of people and organisations belongs to ZeroTrust Verify. AccessLobby only shows its result.

## 1. Current state (verified in code on 12 December 2026)

| Capability | Where | What exists |
| --- | --- | --- |
| Person suspension | `apps/api/src/person-controls.ts`, `POST v1/admin/people/:personId/status`, migration `011_person_controls.sql` | An `identity_operator` sets `active` or `suspended` with a `reference` and `expectedVersion`. Self-targets and current operators are refused. The change advances `session_not_before`, deletes the person's `peer_session_receipts` and writes `person.suspended` or `person.reenabled` to `operator_audit_events`. There is no reason code, end time, notice or appeal. |
| What apps see on suspension | `apps/api/src/request-authentication.ts:38`, `apps/api/src/peer-sessions.ts:107-128`, [error catalogue](../peers/errors.md) | Bearer routes, including `/v1/me`, return **403 `identity_suspended`**. Because receipts are deleted, `POST /v1/peer-sessions/status` returns **401 `invalid_peer_session`**. A receipt that still exists for a non-active person returns `active:false`. An app cannot tell a suspension from a sign-out by the receipt alone. |
| Authentication invalidation | `apps/api/src/invalidate-person-authentication.ts` (protected runner, no HTTP route) | Ends a person's current authentication without changing their status (`person.authentication_invalidated`). The person can sign in again. |
| Sign-in lockout | `infra/keycloak/realm.template.json` (`bruteForceProtected: true`) | Keycloak's own protection against repeated failed logins. This is credential security, not moderation, and apps never see it. |
| Organisation status (**write path built 28 December 2026**, [ORG-003](../handoff/decisions/ORG-003.md); the rest of this row is as found on 12 December) | `apps/api/migrations/003_organizations.sql` | `organizations.status` is `active` or `suspended`, but **no route or job writes it** (there is no `UPDATE organizations` in `apps/api/src`). A suspended organisation is silently left out of `/v1/my-organizations` (`organizations.ts:113`, `:128`), so an app cannot tell it apart from a removed membership. |
| Organisation governance | `organizations.ts`, `organization-workspace.ts`, `invitation-links.ts` | Owners and administrators remove members and revoke invitations. Operators can inspect organisations read-only (ADR 017). There is no verification, ownership recovery or dispute path. |
| Organisation kind | ADR 023; draft PR #158 (migration `019_organisation_types.sql`) | Set by the owner and always `self_described`, because no verifier path exists. `typeStatus` allows `pending`, `verified` and `rejected` for a future verifier. The v0.2 projection is opt-in with the `x-accesslobby-memberships-contract` header. Not merged. |
| App admission | `application-grants.ts`, `DELETE v1/applications/:id/grants/:personId`, `applications.admission` | The **app owner** grants or revokes entry to a `grant_required` app. This is broad entry only, not a role. |
| App suspension | `application-suspension.ts`, `POST v1/admin/applications/:id/suspension` | An `application_operator` suspends a first-party app, and its receipts end. There is no reinstatement route yet (ADR 017). |
| Sessions | `account-sessions.ts`, `session-inspection.ts` | A person ends their own recorded app sessions. An `identity_operator` ends a person's inspected session group. |
| Audit | `operator_audit_events`, `organization_events`, `audit-tools.ts` | Bounded audit view and CSV export. |
| Not present | — | Reports from people, case records, reason codes, temporary suspension, account closure, person notices, appeals, referrals, organisation suspension or closure actions, standing signals for people who are not signed in, and any verifier write path. |

Matlao's side was verified at its main `8d09f52` and is summarised in its [implementation document](https://github.com/WB-DevWorld/ContentDomains/blob/docs/moderation-boundary-20261212/docs/MODERATION-BOUNDARY.md#1-what-exists-today).

## 2. Shared vocabulary

AccessLobby, ZeroTrust Verify and every connected app use these words with these meanings only.

| Word | Meaning | Owner |
| --- | --- | --- |
| **Connected app** | Any app that signs people in with AccessLobby. **Ecosystem peer apps** are first-party apps such as Matlao. **External apps** are third-party apps, which are not admitted today. | AccessLobby registry |
| **Platform standing** | Whether a person or organisation may use AccessLobby and therefore any connected app. Values: `active`, `suspended` (optionally until a set time) and `closed` (proposed). | AccessLobby |
| **App standing** (in Matlao: **Matlao standing**) | Whether an account may use features inside one app. Values: good, warned, restricted, or suspended in that app. | The app |
| **Verification** | Whether a claim about a person or organisation has been checked, for example an organisation's kind. Results: `self_described`, `pending`, `verified` or `rejected`. | ZeroTrust Verify decides; AccessLobby displays the result |
| **Admission** | Whether a person may enter a `grant_required` app at all. Decided by the app owner. Not a moderation tool (decision 3). | AccessLobby registry; the app owner decides |
| **Content action** | Flag, unflag, return to draft, hide, restore or delete one item of app content. | The app |
| **Report** | Something a person tells a system about a person, organisation or item in that same system. | The system that receives it |
| **Case** | A system's own record of one matter: its source, category, findings, decisions and history. Cases are never shared, only referred. | Each system |
| **Referral** | An app's request that AccessLobby review a person's or organisation's platform standing. Contract `accesslobby.moderation-referral.v0.1` (proposed). It carries IDs and a category, never content. | Sent by an app, decided by AccessLobby |
| **Signal** | What AccessLobby tells apps about platform standing: the existing HTTP refusals, `organizationStatus` in `accesslobby.memberships.v0.2` (being added in PR #158) and `accesslobby.standing.v0.1` (proposed). | AccessLobby |
| **Notice** | A message to the affected person explaining an action, its reason code and how to appeal. | The system that acted |
| **Appeal** | A request by the affected person to review an action. The system that acted hears it, through someone other than the original decider (accepted split). | The system that acted |
| **Block** | One member hiding another member from themselves inside an app. A personal safety tool, not moderation. It never leaves the app. | The app |

**Rule of single meaning.** A status exists in one system only.
- An app must not create a local "suspended by AccessLobby" sanction.
- An app may keep a copy of AccessLobby's standing for display decisions. The copy must be labelled as a copy, carry the time it was fetched and never be edited by the app's staff (section 4.4).
- AccessLobby must not hold a field such as "suspended in Matlao".
- No system other than ZeroTrust Verify sets a verification result.

## 3. Ownership matrix

These rules apply to every row and every connected app:

1. AccessLobby never stores, receives or judges app content. That includes private messages, media and reviews.
2. Apps never change AccessLobby person, organisation, membership or admission state. They read it, and they may refer.
3. No status with the same meaning exists in two systems.
4. Each system keeps its own audit and case records in its own database. There are no cross-database keys (OWNERSHIP.md).
5. Verification belongs to ZeroTrust Verify. Neither AccessLobby nor an app verifies people or organisations or runs background checks.

| Moderation type | Owner system | Who decides | What the other systems see | Single source of truth |
| --- | --- | --- | --- | --- |
| Person, platform-wide: **warn** | AccessLobby (proposed) | `identity_operator` (or `case_reviewer`, decision 9) | Nothing. A warning changes no standing. | AccessLobby notice record |
| Person, platform-wide: **restrict** | AccessLobby (proposed), only for AccessLobby's own features: creating organisations, sending invitations, registering apps (decision 15) | `identity_operator` | Nothing. Apps decide their own restrictions. | AccessLobby `person_restrictions` (proposed) |
| Person, platform-wide: **suspend** (today until re-enabled; proposed with an optional end time) | AccessLobby | `identity_operator`, after a referral, a report or its own finding | 403 `identity_suspended`, receipts ended, and the proposed `accesslobby.standing.v0.1`. Every app hides the person's public content (accepted). | `persons.status` |
| Person, platform-wide: **close** | AccessLobby (proposed, decision 11) | The person (self-service), or an operator with a second operator's approval | The same refusals as suspension on v0.1; `closed` in the standing signal. Apps hide the content permanently (accepted). | `persons.status` (proposed value `closed`) |
| Person, platform-wide: **reinstate** | AccessLobby | `identity_operator`, or the scheduled end of a temporary suspension | Sign-in works again. Apps restore only what they hid because of the signal (section 4.5). | `persons.status` |
| **Sign-in security lock** | IAM engine (Keycloak), administered by AccessLobby operators | Automatic failed-login protection; an operator unlocks in private IAM | Nothing. This is not moderation, and apps must not treat a failed login as a sanction. | Keycloak |
| Authentication invalidation | AccessLobby | `identity_operator`, through the protected runner | Sessions end (401) and the person can sign in again. Not a sanction. | `persons.session_not_before` |
| **Person verification** (identity and background checks) | ZeroTrust Verify | ZeroTrust Verify | A proposed result field (section 6, decision 21). AccessLobby stores no evidence and no background-check result. | ZeroTrust Verify. AccessLobby holds only the published result. |
| **Organisation verification** (kind; legal name and registration stay with the verifier) | ZeroTrust Verify | ZeroTrust Verify | `typeStatus` and an evidence reference in memberships v0.2 (section 6) | ZeroTrust Verify decides. `organizations.type_status` displays the result. |
| Organisation **suspend / reinstate** | AccessLobby ([ORG-003](../handoff/decisions/ORG-003.md)) | `identity_operator` | `organizationStatus: "suspended"` in memberships v0.2. v0.1 leaves the organisation out. | `organizations.status` |
| Organisation **close** | AccessLobby (proposed) | The last owner (self-service), or an operator with a second operator's approval | `closed` in the standing signal; the organisation is not listed in projections | `organizations.status` (proposed value `closed`) |
| Organisation **ownership dispute** | AccessLobby | An operator, on evidence from ZeroTrust Verify or a legal process; never automatic (decision 13) | Roles change only through AccessLobby, and apps see the new roles in the projection | `organization_memberships` |
| Organisation misrepresentation (wrong kind, or impersonating a body) | AccessLobby for the shared kind and name; the app for its own profile text | An operator may reset the kind to `self_described` and hold changes during a case (decision 14). Only ZeroTrust Verify sets `verified` or `rejected`. The app handles its own profile content. | Kind and status in v0.2 | `organizations` |
| App **admission** | AccessLobby registry | The app owner (grants) | The app reads `GET /v1/application-entry` | `application_grants` |
| App **suspension** | AccessLobby | `application_operator` | The app's receipts end and its bearers fail | `applications.status` |
| **App-local account standing** (warn, restrict features, suspend in that app only) | The app | App staff | Nothing. AccessLobby is not told. | The app's database (Matlao: `account_sanctions`, proposed) |
| App organisation-account standing | The app | App staff | Nothing | The app's database |
| **Content of every kind** (posts, articles, offerings, comments, profile photos and bios, collections, media) | The app | App staff | Nothing | The app's database |
| **Private messages** | The app | App staff, only after a participant reports a message | Nothing. Messages are never forwarded, quoted or summarised to AccessLobby. | The app's database |
| **Reviews** of offerings | The app | App staff | Nothing | The app's database |
| **Reports about app content or app accounts** | The app | App staff | Nothing, unless the app makes a referral | The app's database |
| **Reports about a person or organisation as a whole** made inside AccessLobby | AccessLobby (proposed) | AccessLobby operator | Nothing | AccessLobby `moderation_reports` (proposed) |
| **Referrals** from an app | Received and decided by AccessLobby; the app's own case stays in the app | AccessLobby operator (accepted) | Referral status (`accesslobby.moderation-referral.v0.1`) | AccessLobby `moderation_referrals` (proposed) and the app's case record |
| **Appeals** | The system that acted (accepted split) | Someone other than the original decider in that system | Nothing. A reversed platform suspension is visible as standing. | Each system's appeal record |
| **Blocks** | The app | The member | Nothing | The app's database |
| **Curated (staff-managed) accounts** | The app | App staff with the app's role | Nothing. They have no AccessLobby person; staff act as themselves in AccessLobby. | The app's database |
| **Staff roles** | Each system for itself: AccessLobby operator roles; app staff roles | Each system's private grant process | Nothing. An AccessLobby operator role grants nothing in an app, and app staff roles grant nothing in AccessLobby. | `platform_operator_roles`; the app's staff roles |
| **Audit** | Each system for its own actions | — | Nothing is shared except referral IDs and statuses, and verification results | Each system's audit tables |
| **Legal requests** | Each system answers for the data it holds. AccessLobby holds identity, sign-in and membership data; apps hold content and messages; ZeroTrust Verify holds verification evidence. | One owner-run intake routes each request (decision 16) | Only what the legal process requires | Each system |
| **Illegal content escalation, including child-safety material** | The app holding the content removes it, preserves evidence with restricted access and reports it as the law requires | App staff, then the owner's legal process. The app refers the person with category `child_safety` and `urgent: true`. | AccessLobby sees only the referral, never the material | The app's database for content; AccessLobby for any platform suspension |

### Which apps get which parts

| Part of the contract | Ecosystem peer apps | External apps (once admitted) |
| --- | --- | --- |
| React to signals (section 4), including hiding content on suspension | Required | Required |
| Build app-local moderation ([peer guide](../peers/moderation.md)) | Required | Required for any app with user content |
| Referral (section 5) | Available once an operator enables it for the app | Only if an operator enables it for that app |
| Standing lookup (section 4.3) | Available | Subject to the external privacy gate (ADR 011, ADR 012) |
| Verification through ZeroTrust Verify | Send tasks to ZeroTrust Verify; read results from AccessLobby | The same, subject to ZeroTrust Verify's own admission |

## 4. Signals from AccessLobby to apps

### 4.1 What exists

| Event | What an app observes | Delay |
| --- | --- | --- |
| Person suspended | The receipt check returns 401 `invalid_peer_session` (receipts are deleted). Any bearer call returns 403 `identity_suspended`. A new sign-in fails at `/v1/me` with 403. | Up to the next receipt check: 30 seconds, plus the documented outage grace of up to 90 seconds when AccessLobby is unreachable. Apps without receipts learn at their next bearer call or when the session expires. |
| Person re-enabled | A new sign-in succeeds. Old receipts never revive. | Immediate for new sign-ins |
| Authentication invalidated, session ended by the person or an operator, shared sign-out | Receipt 401 or `active:false`. Bearer 401 `session_ended`. | As above |
| App suspended | All the app's receipts end and its bearers fail. | As above |
| Grant revoked | `/v1/application-entry` returns 403 `application_entry_denied`; the receipt returns `active:false`. | As above |
| Organisation suspended ([ORG-003](../handoff/decisions/ORG-003.md)) | `organizationStatus: "suspended"` in memberships v0.2; missing from v0.1. The access check refuses. | The app's next question |

Apps must already end the local session on 401 or `active:false` and refuse sign-in on 403. They must never treat a 401 as a sanction.

### 4.2 Organisation status in `accesslobby.memberships.v0.2`

Draft PR #158 defines v0.2 with `organizationType`, `typeStatus` and `businessCategory`. The coordinator reports that `organizationStatus` is being added to it:

```json
{ "id": "…", "name": "self-asserted name", "role": "owner",
  "organizationType": "business", "typeStatus": "self_described", "businessCategory": "Hair salon",
  "organizationStatus": "suspended" }
```

- v0.2 lists active memberships in organisations whose status is `active` or `suspended`. It never lists `closed` organisations.
- v0.1 stays exactly as it is today: only active organisations.
- If v0.2 ships without the field, add it in v0.3 instead.

### 4.3 `accesslobby.standing.v0.1`

> **Built 24 December 2026** in a narrower form, [STD-001](../handoff/decisions/STD-001.md): a service's own key instead of a person's bearer, no `until` or `changedAt`, organizations only as a person's membership, and the existing connection and choice records instead of `client_disclosures`. The text below is the original proposal.

Receipts reach only people who are signed in. To hide content as the owner decided, an app must also learn about people who are **not** signed in. This is proposed (decision 5):

- **Request.** An admitted app backend calls `POST /v1/standing` with up to 100 person IDs and organisation IDs.
- **Response.** For each ID: `standing` (`active`, `suspended`, `closed` or `unknown`), `until` (an end time or `null`) and `changedAt`.
- **Disclosure rule.** AccessLobby answers only for IDs it has already shown to that client: a person who has resolved `/v1/me` through that client, or an organisation that appeared in that client's membership projection. AccessLobby records these pairs in a small table (`client_disclosures`). Every other ID returns `unknown`, so an app cannot probe for people it has never met.
- **No reasons.** The response carries no reason, case or category (decision 6). The person's own notice carries the reason.
- **Delivery.** Polling first, at most once every 15 minutes per ID. A signed webhook may follow later (decision 8).
- **Until it exists.** Apps hide content when they observe a 403 `identity_suspended`. They cannot see a suspension of someone who is not using the app, which is the gap this signal closes.

### 4.4 What every app does with each signal

| Signal | Required | Content (accepted) |
| --- | --- | --- |
| Person suspended (any route) | End every local session for that person and for any organisation account they are acting for. Refuse sign-in. Keep the local account and data. | Hide the person's public content and profile while the suspension lasts, shown as "account unavailable". Record that the content is hidden **because of the signal**. App staff may still act on the content under the app's own rules. |
| Person suspended until a set time | As above. | As above. Restore the content when the standing returns to `active`. |
| Person closed | As above. Start the app's own account deactivation under its retention policy. | Hide permanently, then delete or anonymise under the app's retention rules. |
| Person reinstated | Allow sign-in again. | Restore only what the app hid **because of the signal**. Never lift the app's own sanctions or content actions. |
| Organisation suspended | End "acting for" sessions for that organisation and refuse new ones. Members keep their personal accounts. | Show the organisation as "unavailable" while it is suspended (decision 4 recommendation, consistent with the owner's answer for people). |
| Organisation closed | As suspended, then the app's own retention process. | Hide permanently. |
| Membership missing from the projection | End "acting for" (Matlao already does this). | — |
| Sign-in lockout or authentication invalidation | End the session only. | Never a sanction. Hide nothing. |

### 4.5 Keeping signal holds separate

An app records a "signal hold" for content it hid because of AccessLobby standing. A signal hold is not a sanction, and app staff never edit it. When the standing returns to `active`, the app removes the signal hold and nothing else. If staff also hid the content under the app's own rules, the content stays hidden.

## 5. Referrals from apps: `accesslobby.moderation-referral.v0.1`

The principle is accepted: app staff may refer, and only an AccessLobby operator decides. The contract details below are proposed.

### 5.1 When an app refers

An app refers only when the matter concerns the **person or organisation as a whole**, not one item of content:
- A fake, impersonating or duplicate identity used to evade a ban
- Suspected account takeover
- Fraud or scams across apps
- Credible threats of violence
- Child-safety concerns, which are always urgent
- An organisation pretending to be a body it is not

An ordinary content breach stays in the app.

### 5.2 Contract (proposed)

`POST /v1/moderation-referrals`

- **Caller.** The backend of an active, admitted app whose registry row has referrals enabled by an `application_operator`. External apps get this only if an operator enables it.
  - The call carries the bearer of the app staff member making the referral, with `azp` equal to the app's client (decision 7).
  - AccessLobby records the client and that staff member's person ID as the referrer.
  - A service credential can replace this once non-human principals exist (roadmap B31).
- **Body** (these exact keys and nothing else):

```json
{ "contract": "accesslobby.moderation-referral.v0.1",
  "subject": { "type": "person", "id": "AccessLobby person UUID" },
  "category": "fraud_or_scam",
  "summary": "Short neutral description, at most 500 characters, no quotes from content.",
  "peerCaseReference": "matlao-case-2026-000123",
  "urgent": false,
  "evidenceHeldByPeer": true }
```

- **`subject.type`** is `person` or `organization`. The ID must be one already shown to that client (the rule in section 4.3). Otherwise the response is 404 `subject_not_found`.
- **`category`** comes from a shared list, also used for reports made in AccessLobby:
  - `spam_or_fake_account`
  - `impersonation`
  - `fraud_or_scam`
  - `harassment_or_hate`
  - `violent_threat`
  - `child_safety`
  - `sexual_exploitation`
  - `illegal_goods_or_services`
  - `account_compromise`
  - `ban_evasion`
  - `organisation_misrepresentation`
  - `other`
- **`urgent`** must be `true` for `child_safety` and `violent_threat`.
- **Never sent.** Content, media, private messages or their text, screenshots, the identity of the member who reported inside the app, email addresses and phone numbers. The summary must not quote content. If AccessLobby needs evidence, an operator asks the app's staff through the owner's process, and the app decides what the law allows it to share.
- **Response.** 201 `{ "contract": "…", "referralId": "UUID", "status": "received" }`.
- **Idempotency.**
  - The key is the client plus `peerCaseReference`. The same body returns the same referral with 200.
  - A different body with the same reference returns 409 `referral_reference_reused`.
  - There is one open referral per client and subject; a second one is attached to it.
- **Rate limits.** By default, 100 referrals a day and 20 an hour per client. Over the limit, the response is 429 `request_budget_exceeded`, as on other routes.
- **Status.** The same client calls `GET /v1/moderation-referrals/:id`.
  - Values: `received`, `in_review`, `actioned`, `no_action`, `out_of_scope` and `withdrawn`.
  - When the status is `actioned`, the response also gives a coarse `outcome`: `warned`, `restricted`, `suspended`, `closed` or `organisation_suspended`. It gives no operator notes.
  - The app can withdraw an open referral.
- **Errors.** 400 for an invalid body; 401 and 403 as on other bearer routes; 403 `referrals_not_enabled`; 404; 409; 429; 503.

### 5.3 What AccessLobby does with a referral

An operator triages it in the case queue (section 7). For an `urgent` referral, the operator may apply a precautionary temporary suspension while the case is open. Every app then hides the person's content (accepted).

The operator never sees app content through AccessLobby. The person's own notice names the reason code, not the referring app, unless the owner decides otherwise. The person appeals the platform action to AccessLobby (accepted split).

## 6. Verification through ZeroTrust Verify

The owner decided that ZeroTrust Verify verifies people and organisations and runs background checks for AccessLobby and for every app. This section proposes how a result becomes visible. The write contract is built and switched off since 24 December 2026 ([VER-001](../handoff/decisions/VER-001.md)), which also records where it differs. The rest is proposed.

### 6.1 Who does what

| Step | Who |
| --- | --- |
| Ask for verification | The organisation owner, the person themself, or an app or AccessLobby on their behalf, by sending a task to ZeroTrust Verify. ZeroTrust Verify's own intake contract is not defined here. |
| Consent, evidence and checks | ZeroTrust Verify. It holds the documents, registration numbers and background-check results. |
| Decide the outcome | ZeroTrust Verify only |
| Record the outcome for every app to read | ZeroTrust Verify writes it to AccessLobby through the verifier-only route below. |
| Show the outcome | AccessLobby and every app read it from AccessLobby (memberships v0.2 for organisations). |

AccessLobby never stores evidence, documents, registration numbers or background-check results. It stores only the outcome, who set it, when, and ZeroTrust Verify's opaque evidence reference.

### 6.2 Proposed write contract: `accesslobby.verification-result.v0.1`

`POST /v1/verification-results`

- **Caller.** ZeroTrust Verify only, as an admitted ecosystem peer whose registry row carries a `verification_provider` capability set by an `application_operator` (decision 19). No other app and no browser can call it.
- **Body:**

```json
{ "contract": "accesslobby.verification-result.v0.1",
  "subject": { "type": "organization", "id": "AccessLobby organisation UUID" },
  "aspect": "organization_type",
  "claimedValue": "business",
  "outcome": "verified",
  "evidenceReference": "ztv-opaque-reference",
  "decidedAt": "2026-12-12T09:00:00Z",
  "verifierCaseReference": "ztv-case-…" }
```

- **`outcome`** is `pending`, `verified`, `rejected` or `withdrawn`. `withdrawn` returns the field to `self_described`.
- **`claimedValue`** must equal the organisation's current `organizationType`. If the owner changed the kind after the task was sent, the response is 409 `subject_changed`, so a verification never carries over to a new claim (ADR 023 decision 9).
- **Effect.** AccessLobby sets `type_status`, records ZeroTrust Verify as the verifier with the evidence reference and time, and writes an `organization_events` entry with a provider actor (ADR 023 section 4).
- **Idempotency.** The key is `verifierCaseReference`: the same body returns 200, and a different body returns 409.
- **Never accepted.** Documents, images, registration numbers, names of people checked, or background-check details.
- **Reading.** Apps see `typeStatus` and, if decision 20 allows, the verifier name and time in memberships v0.2. Owners see the same in the AccessLobby portal.

### 6.3 Person verification (a field for apps is proposed, not built)

Since VER-001 AccessLobby can receive an identity result and show it to the person only.

A separate person verification result is proposed. It would hold `unverified`, `pending`, `verified` or `rejected`, plus a level, the verifier, the time and an evidence reference.

It must not change `accesslobby.identity.v0.1`. The recommendation is an opt-in field in a future identity contract version (decision 21). Background-check results are never stored in AccessLobby (decision 22).

### 6.4 Operator actions on kinds

AccessLobby operators do not verify. They may:
- reset a misrepresented kind to `self_described`
- hold owner changes while a case is open (decision 14)

Both actions are audited. Neither sets `verified` or `rejected`.

## 7. AccessLobby moderation features to build

| Feature | Description | Builds on |
| --- | --- | --- |
| Reason codes | Every standing change records a reason code from a fixed list, in addition to the existing `reference`. The list is the shared categories plus `security`, `person_request`, `legal_order` and `other`. | `person-controls.ts` |
| Temporary suspension | An optional `suspendedUntil`. A bounded job reinstates the person at that time and records `person.suspension_ended` in the audit. Until the job runs, the person stays suspended, so the job fails closed. | `person-controls.ts`, existing worker pattern |
| Closure | A final state, `closed`. People can close their own account; an operator closure needs a second operator's approval. v0.1 apps keep receiving 403 `identity_suspended`, so no app breaks. | `persons.status` |
| Person notice | Shown at sign-in and, when mail is available, sent by email. It says what happened, the reason code, any end time and how to appeal. | AccessLobby web |
| Appeal of platform actions | Accepted split: AccessLobby hears appeals about its own actions only. One appeal per action, within 30 days (recommended), heard by an operator other than the one who acted. A suspended person needs a narrow route that admits them only to read their notice and submit an appeal; today `request-authentication.ts` refuses them every route (decision 12). | `request-authentication.ts`, new routes |
| Reports from people | A signed-in person reports another person or an organisation in AccessLobby, choosing a category and writing up to 1,000 characters. Limits: 10 reports a day per reporter, and one open report per reporter and subject. The reported person never learns who reported them. | New |
| Cases | One case per matter, linking its reports, referrals, notices, actions and appeals. Case events are append-only. Queue and detail pages in `/admin`. | `operator_audit_events`, operator console |
| Organisation standing | `POST /v1/admin/organizations/:id/status` with `status`, `reference`, `reasonCode` and `expectedVersion`, like person status. Suspend, reinstate and close. `organizationStatus` in v0.2. Events go to `organization_events` and the operator audit. | `003_organizations.sql`, ADR 017 inspection |
| Kind reset | An operator resets a misrepresented kind to `self_described` and may hold changes during a case. There is no verification by operators. | ADR 023 |
| Verifier write path | Section 6.2. ZeroTrust Verify only. | ADR 023 columns, registry capability |
| Ownership disputes | Operator-mediated, with evidence from ZeroTrust Verify or a legal process. Never an automatic takeover. | New |
| Referral intake | Section 5, with a registry flag `referrals_enabled`. | `applications`, request budgets |
| Standing signal | Section 4.3. | `client_disclosures` (new) |
| AccessLobby feature restrictions | Stop a person creating organisations, sending invitations or registering apps, with an end time. | New |
| Roles | A proposed `case_reviewer` role reads cases and records findings. Status changes stay with `identity_operator`. Closure and ownership changes need a second operator. | `platform_operator_roles` |
| Audit | Everything above writes `operator_audit_events` and case events in the same transaction, like the existing controls. | Existing |

## 8. Phased plan and effort

Estimates are in focused engineering days. They include tests, contract text, updates to the peer kit and moderation guide, and memory. They exclude review wait, CI time, staging and owner decisions.

Migration numbers follow `018` (PR #155), `019` (PR #158) and any number ADR 022 claims; choose the next free number at build time. The migrations are named here but not written.

| Phase | Scope | Migrations (named, not written) | Effort |
| --- | --- | --- | --- |
| 0 | The owner's remaining decisions on this record | None | — |
| 1 | `organizationStatus` in memberships v0.2, carried in PR #158 | None if it lands with PR #158 | 0.5–1 |
| 1 | Organisation suspend, reinstate and audit; admin page | `0NN_organization_standing.sql` (version, reference, actor, reason code) | 3–5 |
| 1 | Person reason codes and temporary suspension with an end job | `0NN_person_standing.sql` (reason code, `suspended_until`, case link) | 4–6 |
| 2 | Standing signal and disclosure records. Moved earlier, because hiding content for people who are not signed in depends on it. | `0NN_client_disclosures.sql` | 4–7 |
| 2 | ZeroTrust Verify write path for organisation kinds | `0NN_verification_results.sql` (verifier, evidence reference, provider event actor, registry capability) | 3–5 |
| 3 | Cases, reports from people, case queue, `case_reviewer` role | `0NN_moderation_cases.sql` (cases, case events, reports, role check) | 7–11 |
| 3 | Notices and appeals, including the narrow suspended-person route | `0NN_moderation_notices_appeals.sql` | 5–8 |
| 4 | Referral intake, status, withdrawal, rate limits, peer kit and OpenAPI | `0NN_moderation_referrals.sql` (referrals, `applications.referrals_enabled`) | 5–8 |
| 4 | Optional signed webhook for standing and referral outcomes | None, or a delivery table | 3–5 |
| 5 | Closure (people and organisations), AccessLobby feature restrictions, ownership-dispute path | `0NN_closure_and_restrictions.sql` | 5–9 |
| 5 | Person verification result (after decision 21) | `0NN_person_verification.sql` | 3–5 |
| | **Total without the webhook and person verification** | | **36.5–60** |
| | **Total with both** | | **42.5–70** |

Rollback for each phase: deploy the previous binary and leave the additive columns and tables in place. Each new contract version is opt-in, so apps that do not request it are unaffected.

Tests cover at least:
- refusal for non-operators
- a 409 for a stale version
- refusal of self-targets and protected operators
- receipts ending on suspension
- v0.1 unchanged, and the v0.2 shape with suspended organisations
- the disclosure rule (`unknown` for undisclosed IDs)
- referral idempotency, and a 409 when a reference is reused
- rate limits
- refusal of extra keys (no content fields)
- an appeal decided by a different operator
- the end job failing closed
- refusal of the verifier route for any client other than ZeroTrust Verify
- a 409 `subject_changed` when the kind changed

## 9. Decisions

The decisions in the "Owner decisions" section are **accepted**. The rest are **open**. Each recommendation is only a recommendation, and the default applies until the owner decides.

| # | Decision | Recommendation | Alternative | Default if undecided |
| --- | --- | --- | --- | --- |
| 1 | Boundary rules (section 3) | Accept them | Let AccessLobby hold a cross-app content blocklist | Applied as the working rule for design work |
| 2 | Content of a person suspended by AccessLobby | **Accepted 12 December 2026: "Yes hide."** Every app hides it during the suspension and restores it when lifted; hidden permanently on closure | — | — |
| 3 | May an app use admission grants as a moderation tool? | No. Apps use their own sanctions. Grants stay for access policy, such as a closed beta. | Let app owners revoke grants as an app-wide ban | No |
| 4 | Organisation status for apps | `organizationStatus` in v0.2 (being added in PR #158); apps show a suspended organisation as unavailable | Keep leaving suspended organisations out | Left out until PR #158 merges with the field |
| 5 | Standing signal for people who are not signed in | Build `accesslobby.standing.v0.1` with the disclosure rule, polling first. Decision 2 makes this more important. | No signal; apps learn at the next sign-in | Built as recommended, [STD-001](../handoff/decisions/STD-001.md) |
| 6 | Reasons in signals | None; only the person's own notice carries the reason | Send a coarse class (`security`, `policy`, `person_request`) | None |
| 7 | How an app authenticates a referral | The referring staff member's bearer, plus a registry flag an operator enables. The principle that peer staff refer and an AccessLobby operator decides is **accepted** ("Yes."). | A service credential (waits for roadmap B31) | Staff bearer |
| 8 | How an app learns the outcome | Status polling first, a signed webhook later | A webhook from the start | Polling |
| 9 | Who handles AccessLobby cases | A new `case_reviewer` role for triage; `identity_operator` changes status; two operators for closure and ownership changes | `identity_operator` does everything | `identity_operator` does everything |
| 10 | Temporary suspension | Support an end time, with an audited end job that fails closed | Manual reinstatement only | Manual only |
| 11 | Account closure | Add `closed` as a final state: self-service for the person, two operators for an operator closure. v0.1 apps still see 403 `identity_suspended`. | Use permanent suspension for closure | Not built |
| 12 | How suspended people read notices and appeal | A narrow route that lets them only read their notice and appeal. The split, where each system hears its own appeals, is **accepted** ("Yes that split."). | Appeals by email to the owner | None (contact the owner) |
| 13 | Organisation ownership disputes | Operator-mediated, with evidence from ZeroTrust Verify or a legal process; never automatic | No recovery path (ADR 017 today) | No recovery path |
| 14 | Organisation kind misrepresentation | An operator may reset the kind to `self_described` and hold changes during a case. Only ZeroTrust Verify sets `verified` or `rejected`. | No operator action | No operator action on the kind |
| 15 | AccessLobby-level restrictions | Only AccessLobby's own features (creating organisations, invitations, app registration), with an end time | None; use suspension | Not built |
| 16 | Legal requests and illegal content | One owner-run intake; each system, including ZeroTrust Verify, answers for its own data. Take legal advice for Ghana, Nigeria and each other market before deciding reporting duties. | A separate intake per system | The owner handles requests manually; no automated external reporting |
| 17 | Reports from people inside AccessLobby | Accept reports about people and organisations from signed-in people, with limits | Apps only, through referrals | Not built |
| 18 | Retention of case, report and referral records | Decide with legal advice; a suggested starting point is two years after a case closes | Keep indefinitely | Keep; no deletion job |
| 19 | How ZeroTrust Verify authenticates the verifier write | An admitted ecosystem peer client with a `verification_provider` registry capability set by an operator. Use a service credential once roadmap B31 exists, because results can arrive when no staff member is signed in. | A ZeroTrust Verify staff bearer per result | Not built; every kind stays `self_described` |
| 20 | What apps see about a verification | `typeStatus`, plus the verifier name and decision time; never the evidence reference | `typeStatus` only | `typeStatus` only (as in PR #158) |
| 21 | Person verification field | An opt-in field in a future identity contract version, separate from `persons.status` | Expose it only through ZeroTrust Verify | Not built |
| 22 | Background-check results | Never stored in AccessLobby. Apps obtain them from ZeroTrust Verify under its consent rules. | Store a pass or fail flag in AccessLobby | Nothing stored |
| 23 | What is verified for organisations in version 1 | The kind only. Legal name and registration stay with ZeroTrust Verify, and the displayed name stays self-asserted. | Also publish a verified legal name | Kind only |
| 24 | Expiry and withdrawal of verifications | ZeroTrust Verify may withdraw a result at any time; whether results expire is its decision, recorded as a withdrawal | AccessLobby sets a fixed expiry | No expiry; withdrawal only |

## 10. Consequences

- Each system is the only writer of its own state. An app cannot suspend anyone in AccessLobby. AccessLobby never sees app content. Only ZeroTrust Verify sets verification results.
- Every connected app now has one hard duty under the owner's decision: hide a suspended person's public content and restore it when the suspension is lifted. Without the standing signal, apps can only do this for people who try to use them, so decision 5 is now on the critical path.
- Every other new signal is opt-in. An app that does nothing keeps today's session behaviour, but it does not meet the content duty.
- Operators gain a queue and case records. This adds daily work and needs staffing.
- A referral is a request, not a decision. Apps keep acting on their own content while a referral is open.
- AccessLobby gains a dependency on ZeroTrust Verify for every verified state, and holds no evidence itself.
- Nothing here establishes legal compliance. Decision 16 needs legal advice.
