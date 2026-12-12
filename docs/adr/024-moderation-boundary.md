# ADR 024 — Moderation boundary between AccessLobby and peer apps

Status: **Proposed — 12 December 2026.** Nothing in this record is accepted. Every choice is an open owner decision (section 8), and its default applies until the owner decides. Written against main `a80dcb3`. This record changes no code, contract, migration or live setting. It builds on ADR 006, 007, 015–017, 021, 022 and 023. Relates to issue #11. The code spells the entity `organization`; this record follows the code for field and route names.

Companion design for the first peer: Matlao's [moderation boundary](https://github.com/WB-DevWorld/ContentDomains/blob/docs/moderation-boundary-20261212/docs/MODERATION-BOUNDARY.md) (draft, branch `docs/moderation-boundary-20261212`, decision M-036). Both documents use the same words and contract names (section 2).

## Owner request

On 12 December 2026 the owner asked: "Also setup all that is needed for all types of account moderation (and every other types of Moderations on Matlao app) and all kinds of moderations on Matlao; ensure they also dont conflict with AccessLobby and ownership or features and fuctions is not breached or duplicated or confused between AccessLobby and Matlao."

## In plain English

AccessLobby knows **who** a person or organisation is. A peer app such as Matlao knows **what they did** in that app.

So AccessLobby decides only about the account as a whole: whether a person or organisation may use AccessLobby at all. A peer decides about everything inside the peer: posts, comments, messages, reviews and whether the person may post, sell or message there.

Neither system copies the other's decisions. AccessLobby never stores or judges a peer's content. A peer never changes an AccessLobby person or organisation. When a peer thinks a person should be stopped everywhere, it sends AccessLobby a short **referral** with an ID and a category, never the content. An AccessLobby operator decides.

Today AccessLobby can suspend and re-enable a person, and peers already notice. It cannot yet record reasons, take reports, accept referrals, show a person a notice, hear an appeal or suspend an organisation. This record proposes how to add them in phases.

## 1. Current state (verified in code on 12 December 2026)

| Capability | Where | What exists |
| --- | --- | --- |
| Person suspension | `apps/api/src/person-controls.ts`, `POST v1/admin/people/:personId/status`, migration `011_person_controls.sql` | `identity_operator` sets `active` or `suspended` with `reference` and `expectedVersion`. Self-targets and current operators are refused. The change advances `session_not_before`, deletes the person's `peer_session_receipts` and writes `person.suspended` or `person.reenabled` to `operator_audit_events`. There is no reason code, end time, notice or appeal. |
| What peers see on suspension | `apps/api/src/request-authentication.ts:38`, `apps/api/src/peer-sessions.ts:107-116`, [error catalogue](../peers/errors.md) | Bearer routes, including `/v1/me`, return **403 `identity_suspended`**. Deleted receipts make `POST /v1/peer-sessions/status` return **401 `invalid_peer_session`**. A receipt that still exists for a non-active person returns `active:false`. Peers cannot tell a suspension from a sign-out by the receipt alone. |
| Authentication invalidation | `apps/api/src/invalidate-person-authentication.ts` (protected runner, no HTTP route) | Ends a person's current authentication without changing status (`person.authentication_invalidated`). The person can sign in again. |
| Sign-in lockout | `infra/keycloak/realm.template.json` (`bruteForceProtected: true`) | Keycloak's own failed-login protection. It is credential security, not moderation, and peers never see it. |
| Organisation status | `apps/api/migrations/003_organizations.sql` | `organizations.status` is `active` or `suspended`. **No route or job writes it** (no `UPDATE organizations` in `apps/api/src`). A suspended organisation is silently left out of `/v1/my-organizations` (`organizations.ts:113`, `:128`), which a peer cannot tell apart from a removed membership. |
| Organisation governance | `organizations.ts`, `organization-workspace.ts`, `invitation-links.ts` | Owners and administrators remove members and revoke invitations. Operators can inspect organisations read-only (ADR 017). No verification, ownership recovery or dispute path exists. |
| Organisation kind | ADR 023; implementation in draft PR #158 (migration `019_organisation_types.sql`) | Owner-set, always `self_described` until a verifier exists. v0.2 projection is opt-in with header `x-accesslobby-memberships-contract`. Not merged. |
| App admission | `application-grants.ts`, `DELETE v1/applications/:id/grants/:personId`; `applications.admission` | The **app owner** grants or revokes entry to a `grant_required` app. Broad entry only, not a role. |
| App suspension | `application-suspension.ts`, `POST v1/admin/applications/:id/suspension` | `application_operator` suspends a first-party app. Its receipts end. No reinstatement route yet (ADR 017). |
| Sessions | `account-sessions.ts`, `session-inspection.ts` | A person ends their own recorded app sessions. An `identity_operator` ends a person's inspected session group. |
| Audit | `operator_audit_events`, `organization_events`, `audit-tools.ts` | Bounded audit view and CSV export. |
| Not present | — | Abuse reports from people, case records, reason codes, temporary suspension, account closure, person notices, appeals, peer referrals, organisation suspension or closure actions, standing signals for people who are not signed in. |

Matlao's side, verified at its main `8d09f52`, is summarised in the [companion design](https://github.com/WB-DevWorld/ContentDomains/blob/docs/moderation-boundary-20261212/docs/MODERATION-BOUNDARY.md#1-what-exists-today). It already has one content moderation system, member reports for posts and private messages, blocks, staff roles and curated accounts. It has no account sanctions, no appeals and no reports for comments, profiles, offerings, reviews or organisations.

## 2. Shared vocabulary

Both documents use these words with these meanings only.

| Word | Meaning | Owner |
| --- | --- | --- |
| **Platform standing** | Whether a person or organisation may use AccessLobby and therefore any peer. Values: `active`, `suspended` (optionally until a time), `closed` (proposed). | AccessLobby |
| **Peer standing** (in Matlao: **Matlao standing**) | Whether an account may use features inside one peer. Values: good, warned, restricted, suspended in that peer. | The peer |
| **Admission** | Whether a person may enter a `grant_required` app at all. Decided by the app owner. Not a moderation tool (decision 3). | AccessLobby registry, app owner decides |
| **Content action** | Flag, unflag, return to draft, hide, restore or delete one item of peer content. | The peer |
| **Report** | Something a person tells a system about a person, organisation or item in that same system. | The system that receives it |
| **Case** | A system's own record of one matter: source, category, findings, decisions and history. Each system keeps its own; cases are never shared, only referred. | Each system |
| **Referral** | A peer's request that AccessLobby review a person's or organisation's platform standing. Contract `accesslobby.moderation-referral.v0.1` (proposed). Carries IDs and a category, never content. | Sent by a peer, decided by AccessLobby |
| **Signal** | What AccessLobby tells a peer about platform standing: existing HTTP refusals, `organizationStatus` in `accesslobby.memberships.v0.2` (proposed) and `accesslobby.standing.v0.1` (proposed). | AccessLobby |
| **Notice** | A message to the affected person explaining an action, its reason code and how to appeal. | The system that acted |
| **Appeal** | A request by the affected person to review an action. Heard by the system that acted, by someone other than the original decider. | The system that acted |
| **Block** | One member hiding another member from themselves inside a peer. A personal safety tool, not moderation. Never leaves the peer. | The peer |

**Rule of single meaning.** A status exists in one system only. A peer must not create a local "suspended by AccessLobby" sanction. It may cache AccessLobby's standing for display, labelled as a copy with the time it was fetched, never edited by its staff (section 5.3). AccessLobby must not hold a "suspended in Matlao" field.

## 3. Ownership matrix

Rules applied to every row:

1. AccessLobby never stores, receives or judges peer content, including private messages, media and reviews.
2. Peers never change AccessLobby person, organisation, membership or admission state. They read it, and they may refer.
3. No status with the same meaning exists in both systems.
4. Each system keeps its own audit and its own case records in its own database. No cross-database keys (OWNERSHIP.md).

| Moderation type | Owner system | Who decides | What the other system sees | Single source of truth |
| --- | --- | --- | --- | --- |
| Person, platform-wide: **warn** | AccessLobby (proposed) | `identity_operator` (or `case_reviewer`, decision 9) | Nothing. A warning changes no standing. | AccessLobby notice record |
| Person, platform-wide: **restrict** | AccessLobby (proposed), only for AccessLobby's own features: create organisations, send invitations, register apps (decision 15) | `identity_operator` | Nothing. Peers decide their own restrictions. | AccessLobby `person_restrictions` (proposed) |
| Person, platform-wide: **suspend** (now permanent until re-enabled; proposed with optional end time) | AccessLobby | `identity_operator`, after a referral, report or own finding | 403 `identity_suspended`, receipts ended; proposed `accesslobby.standing.v0.1` | `persons.status` |
| Person, platform-wide: **close** | AccessLobby (proposed, decision 11) | The person (self-service) or an operator with two-person approval | Same refusals as suspension on v0.1; `closed` in the standing signal | `persons.status` (proposed value `closed`) |
| Person, platform-wide: **reinstate** | AccessLobby | `identity_operator`, or the scheduled end of a temporary suspension | Sign-in works again; peers must not auto-restore their own actions (section 5) | `persons.status` |
| **Sign-in security lock** | IAM engine (Keycloak), administered by AccessLobby operators | Automatic failed-login protection; operator unlock in private IAM | Nothing. Not moderation. Peers must not treat a failed login as a sanction. | Keycloak |
| Authentication invalidation | AccessLobby | `identity_operator` via protected runner | Sessions end (401); the person can sign in again. Not a sanction. | `persons.session_not_before` |
| Organisation **name and kind verification** | AccessLobby records it; a ratified verifier decides (ADR 023 decision 8) | The verifier only; owners self-describe | `organizationType`, `typeStatus` in memberships v0.2 | `organizations` columns from ADR 023 |
| Organisation **suspend / reinstate** | AccessLobby (proposed route; column exists) | `identity_operator` | Today: organisation silently missing from the projection. Proposed: `organizationStatus: "suspended"` in v0.2 and the standing signal | `organizations.status` |
| Organisation **close** | AccessLobby (proposed) | Last owner (self-service) or operator with two-person approval | `closed` in the standing signal; not listed in projections | `organizations.status` (proposed value `closed`) |
| Organisation **ownership dispute** | AccessLobby | Operator, on evidence from a verifier or legal process; never automatic (decision 13) | Membership roles change only through AccessLobby; peers see new roles in the projection | `organization_memberships` |
| Organisation misrepresentation (wrong kind, impersonating a body) | AccessLobby for the shared kind and name; peer for its own profile text | Operator may reset the kind to `self_described` and hold changes during a case (decision 14); the peer handles its profile content | Kind and status in v0.2 | `organizations` |
| App or peer **admission** | AccessLobby registry | App owner (grants) | Peer reads `GET /v1/application-entry` | `application_grants` |
| App or peer **suspension** | AccessLobby | `application_operator` | The app's receipts end; its bearers fail | `applications.status` |
| **Peer-local account standing** (warn, restrict features, suspend in that peer only) | Peer | Peer staff | Nothing. AccessLobby is not told. | Peer database (Matlao: `account_sanctions`, proposed) |
| Peer organisation account standing | Peer | Peer staff | Nothing | Peer database |
| **Content of every kind** (posts, articles, offerings, comments, profile photos and bios, collections, media) | Peer | Peer staff | Nothing | Peer database |
| **Private messages** | Peer | Peer staff, only after a participant reports a message | Nothing. Never forwarded, quoted or summarised to AccessLobby. | Peer database |
| **Reviews** of offerings | Peer | Peer staff | Nothing | Peer database |
| **Reports about peer content or peer accounts** | Peer | Peer staff | Nothing, unless the peer makes a referral | Peer database |
| **Reports about a person or organisation as a whole** made inside AccessLobby | AccessLobby (proposed) | AccessLobby operator | Nothing | AccessLobby `moderation_reports` (proposed) |
| **Referrals** from a peer | Received and decided by AccessLobby; the peer's own case stays in the peer | AccessLobby operator | Referral status (`accesslobby.moderation-referral.v0.1`) | AccessLobby `moderation_referrals` (proposed) and the peer's case record |
| **Appeals** | The system that acted | Someone other than the original decider in that system | Nothing; a reversed platform suspension is visible as standing | Each system's appeal record |
| **Blocks** | Peer | The member | Nothing | Peer database |
| **Curated (staff-managed) accounts** | Peer | Peer staff with the peer's role | Nothing. They have no AccessLobby person; staff act as themselves in AccessLobby. | Peer database |
| **Staff roles** | Each system for itself: AccessLobby operator roles; peer staff roles | Each system's private grant process | Nothing. An AccessLobby operator role grants nothing in a peer, and peer staff roles grant nothing in AccessLobby. | `platform_operator_roles`; peer `staff_roles` |
| **Audit** | Each system for its own actions | — | Nothing shared except referral IDs and statuses | Each system's audit tables |
| **Legal requests** | Each system answers for the data it holds: AccessLobby for identity, sign-in and membership; peers for content and messages | One owner-run intake routes the request (decision 16) | Only what the legal process requires | Each system |
| **Illegal content escalation, including child-safety material** | The peer holding the content removes it, preserves evidence under restricted access and reports it as the law requires | Peer staff, then the owner's legal process; the peer refers the person with category `child_safety` and `urgent: true` | AccessLobby sees the referral only, never the material | Peer database for content; AccessLobby for any platform suspension |

## 4. Signals from AccessLobby to peers

### 4.1 What exists

| Event | What a peer observes | Delay |
| --- | --- | --- |
| Person suspended | Receipt check returns 401 `invalid_peer_session` (receipts deleted). Any bearer call returns 403 `identity_suspended`. A new sign-in fails at `/v1/me` with 403. | Next receipt check: up to 30 seconds, plus the documented outage grace of up to 90 seconds when AccessLobby is unreachable. Peers without receipts: next bearer call or session expiry. |
| Person re-enabled | New sign-in succeeds. Old receipts never revive. | Immediate for new sign-ins |
| Authentication invalidated, session ended by person or operator, shared sign-out | Receipt 401 or `active:false`. Bearer 401 `session_ended`. | As above |
| App suspended | All the app's receipts end; its bearers fail. | As above |
| Grant revoked | `/v1/application-entry` 403 `application_entry_denied`; receipt `active:false` | As above |
| Organisation suspended | Not possible today (no write path). If set directly, the organisation disappears from `/v1/my-organizations`. | — |

Peers must already: end the local session on 401 or `active:false`, refuse sign-in on 403, and never treat a 401 as a sanction.

### 4.2 Proposed: organisation status in `accesslobby.memberships.v0.2`

Draft PR #158 defines v0.2 with `organizationType`, `typeStatus` and `businessCategory`. Before it merges, add one field (decision 4):

```json
{ "id": "…", "name": "self-asserted name", "role": "owner",
  "organizationType": "business", "typeStatus": "self_described", "businessCategory": "Hair salon",
  "organizationStatus": "suspended" }
```

- v0.2 lists active memberships in organisations whose status is `active` or `suspended`. `closed` organisations are never listed.
- v0.1 stays exactly as today: only active organisations.
- If v0.2 has already shipped without the field, add it as v0.3 instead. The PR #158 text says new codes need a new contract version.

### 4.3 Proposed: `accesslobby.standing.v0.1`

Receipts only reach people who are signed in. A peer also needs to know when someone who is **not** signed in has been suspended or closed, for example to label or hide their public profile. Proposed (decision 5):

- `POST /v1/standing` from an admitted first-party peer backend. Body: up to 100 person IDs and organisation IDs. Response per ID: `standing` (`active`, `suspended`, `closed` or `unknown`), `until` (end time or `null`), `changedAt`.
- **Disclosure rule.** AccessLobby answers only for IDs that client has already been shown: a person who has resolved `/v1/me` through that client, or an organisation that appeared in that client's membership projection. AccessLobby records these pairs in a small table (`client_disclosures`). Every other ID returns `unknown`. Random UUIDs plus this rule stop a peer from probing people it has never met.
- **No reasons.** The response carries no reason, case or category (decision 6). The person's own notice carries the reason.
- **Delivery.** Polling first, at most every 15 minutes per ID. A signed webhook can follow later (decision 8).

### 4.4 What a peer does with each signal

| Signal | Required | Content options | Recommended default |
| --- | --- | --- | --- |
| Person suspended (any route) | End every local session for that person and for any organisation account they are acting for. Refuse sign-in. Keep the local account and data. | **A.** Keep content visible. **B.** Hide profile and content while suspended, shown as "account unavailable". **C.** Peer staff decide case by case under the peer's own rules. | **A plus C** (decision 2). A platform suspension can be for sign-in security or an unrelated matter, and AccessLobby does not judge peer content. Peer staff may still act on the content under peer rules. |
| Person suspended until a time | As above. | As above. | As above. |
| Person closed | As above. Start the peer's own account deactivation under its own retention policy. | **A.** Keep content. **B.** Hide profile and content, then delete or anonymise under the peer's retention rules. | **B.** |
| Person reinstated | Allow sign-in again. Restore only what the peer hid **because of the signal**. Never lift a peer's own sanctions or content actions. | — | — |
| Organisation suspended | End "acting for" sessions for that organisation. Refuse new ones. Members keep their personal accounts. | **A.** Keep the organisation's public profile. **B.** Show it as "unavailable" while suspended. | **B** (decision 4). An organisation suspension is about the organisation as a whole. |
| Organisation closed | As suspended, then the peer's own retention process. | — | — |
| Membership missing from the projection | End "acting for" (Matlao already does this). | — | — |
| Sign-in lockout or authentication invalidation | End the session only. | — | Never a sanction. |

## 5. Referrals from peers: `accesslobby.moderation-referral.v0.1`

### 5.1 When a peer refers

A peer refers only when the matter is about the **person or organisation as a whole**, not about one item of content. Typical cases:

- a fake, impersonating or duplicate identity used to evade a ban
- suspected account takeover
- fraud or scams across apps
- credible threats of violence
- child-safety concerns (always urgent)
- an organisation pretending to be a body it is not

An ordinary content breach stays in the peer.

### 5.2 Contract (proposed)

`POST /v1/moderation-referrals`

- **Caller:** the backend of an active, admitted first-party peer whose registry row has referrals enabled by an `application_operator`. The call carries the bearer of the peer staff member who makes the referral, with `azp` equal to the peer client (decision 7). AccessLobby records the client and that staff member's person ID as the referrer. A service credential can replace this once non-human principals exist (roadmap B31).
- **Body** (exact keys, nothing else):

```json
{ "contract": "accesslobby.moderation-referral.v0.1",
  "subject": { "type": "person", "id": "AccessLobby person UUID" },
  "category": "fraud_or_scam",
  "summary": "Short neutral description, at most 500 characters, no quotes from content.",
  "peerCaseReference": "matlao-case-2026-000123",
  "urgent": false,
  "evidenceHeldByPeer": true }
```

- `subject.type` is `person` or `organization`. The ID must be one that client was shown (section 4.3 rule); otherwise 404 `subject_not_found`.
- `category` (shared list, also used for reports made in AccessLobby): `spam_or_fake_account`, `impersonation`, `fraud_or_scam`, `harassment_or_hate`, `violent_threat`, `child_safety`, `sexual_exploitation`, `illegal_goods_or_services`, `account_compromise`, `ban_evasion`, `organisation_misrepresentation`, `other`.
- `urgent` must be `true` for `child_safety` and `violent_threat`.
- **Never sent:** content, media, private messages or their text, screenshots, the identity of the member who reported inside the peer, email addresses, phone numbers. The summary must not quote content. If AccessLobby needs evidence, an operator asks the peer's staff through the owner's process, and the peer decides what the law allows it to share.
- **Response:** 201 `{ "contract": "…", "referralId": "UUID", "status": "received" }`.
- **Idempotency:** the key is client plus `peerCaseReference`. The same body returns the same referral with 200. A different body with the same reference returns 409 `referral_reference_reused`. One open referral per client and subject; a second one is attached to it.
- **Rate limits:** per client, 100 referrals a day and 20 an hour by default; 429 `request_budget_exceeded` as elsewhere.
- **Status:** `GET /v1/moderation-referrals/:id` by the same client. Values: `received`, `in_review`, `actioned`, `no_action`, `out_of_scope`, `withdrawn`. When `actioned`, the response also gives a coarse `outcome`: `warned`, `restricted`, `suspended`, `closed` or `organisation_suspended`. It gives no operator notes. The peer can also withdraw an open referral.
- **Errors:** 400 invalid body, 401/403 as other bearer routes, 403 `referrals_not_enabled`, 404 `subject_not_found`, 409, 429, 503.

### 5.3 What AccessLobby does with a referral

An operator triages it in the case queue (section 6). For `urgent` referrals the operator may apply a precautionary temporary suspension while the case is open. The operator never sees peer content through AccessLobby. The person's own notice (section 6) names the reason code, not the referring peer, unless the owner decides otherwise.

## 6. AccessLobby moderation features to build

| Feature | Description | Builds on |
| --- | --- | --- |
| Reason codes | Every standing change records a reason code from a fixed list (the shared categories plus `security`, `person_request`, `legal_order`, `other`) as well as the existing `reference`. | `person-controls.ts` |
| Temporary suspension | Optional `suspendedUntil`. A bounded job reinstates the person at that time, audited as `person.suspension_ended`. Until the job runs, the person stays suspended (fail closed). | `person-controls.ts`, existing worker pattern |
| Closure | Terminal state `closed`. Self-service closure for a person, and operator closure with two-person approval. v0.1 peers keep receiving 403 `identity_suspended`, so no peer breaks. | `persons.status` |
| Person notice | A notice shown on sign-in and, when mail is available, sent by email: what happened, the reason code, any end time, how to appeal. | AccessLobby web |
| Appeal | One appeal per action, within 30 days (recommended), heard by an operator other than the one who acted. A suspended person needs a narrow route that admits them to read their notice and submit an appeal, and nothing else. Today `request-authentication.ts` refuses every route for them. | `request-authentication.ts`, new routes |
| Reports from people | A signed-in person reports another person or an organisation in AccessLobby: category, up to 1,000 characters. Limits: 10 a day per reporter and one open report per reporter and subject. The reported person never learns who reported. | New |
| Cases | One case per matter, linking reports, referrals, notices, actions and appeals. Append-only case events. Queue and detail pages in `/admin`. | `operator_audit_events`, operator console |
| Organisation standing | `POST /v1/admin/organizations/:id/status` with `status`, `reference`, `reasonCode` and `expectedVersion`, like person status. Suspend, reinstate and close. `organizationStatus` in v0.2. Events in `organization_events` and operator audit. | `003_organizations.sql`, ADR 017 inspection |
| Kind controls | Operator may reset a kind to `self_described` and hold owner changes during a case. Only a verifier sets `verified` (ADR 023). | ADR 023 |
| Ownership disputes | Operator-mediated. Requires verifier or legal evidence. Never an automatic takeover. | New, after ADR 023 decision 8 |
| Referral intake | Section 5. Registry flag `referrals_enabled`. | `applications`, request budgets |
| Standing signal | Section 4.3. | `client_disclosures` (new) |
| AccessLobby feature restrictions | Stop a person creating organisations, sending invitations or registering apps, with an end time. | New |
| Roles | Proposed `case_reviewer`: reads cases and records findings. Status changes stay with `identity_operator`. Closure and ownership changes need a second operator. | `platform_operator_roles` |
| Audit | All of the above write `operator_audit_events` and case events in the same transaction, like existing controls. | Existing |

## 7. Phased plan and effort

Estimates are focused engineering days. They exclude review wait, CI time, staging and owner decisions. Each phase includes tests, contract text, peer kit updates and memory. Migration numbers follow `018` (PR #155), `019` (PR #158) and any number ADR 022 claims; choose the next free number at build time. The migrations are named here and not written.

| Phase | Scope | Migrations (named, not written) | Effort |
| --- | --- | --- | --- |
| 0 | Owner decisions on this record and the Matlao companion | None | — |
| 1 | `organizationStatus` in memberships v0.2 (ride along with PR #158) | None if added before PR #158 merges | 0.5–1 |
| 1 | Organisation suspend, reinstate and audit; admin page | `0NN_organization_standing.sql` (version, reference, actor, reason code) | 3–5 |
| 1 | Person reason codes and temporary suspension with an end job | `0NN_person_standing.sql` (reason code, `suspended_until`, case link) | 4–6 |
| 2 | Cases, reports from people, case queue, `case_reviewer` role | `0NN_moderation_cases.sql` (cases, case events, reports; role check) | 7–11 |
| 2 | Notices and appeals, including the narrow suspended-person route | `0NN_moderation_notices_appeals.sql` | 5–8 |
| 3 | Referral intake, status, withdrawal, rate limits, peer kit and OpenAPI | `0NN_moderation_referrals.sql` (referrals, `applications.referrals_enabled`) | 5–8 |
| 4 | Standing signal and disclosure records | `0NN_client_disclosures.sql` | 4–7 |
| 4 | Optional signed webhook for standing and referral outcomes | None or a delivery table | 3–5 |
| 5 | Closure (person and organisation), AccessLobby feature restrictions, ownership-dispute path | `0NN_closure_and_restrictions.sql` | 5–9 |
| | **Total without the webhook** | | **33.5–55** |
| | **Total with the webhook** | | **36.5–60** |

Rollback for each phase: deploy the previous binary and leave additive columns and tables in place. A new contract version is opt-in, so peers that do not ask for it are unaffected.

Tests cover at least: non-operator refusal, stale version 409, self and protected-operator refusal, receipts ended on suspension, v0.1 unchanged, v0.2 shape with suspended organisations, disclosure rule (`unknown` for undisclosed IDs), referral idempotency and 409 on reuse, rate limits, refusal of extra keys (no content fields), appeal decided by a different operator, end job fails closed.

## 8. Owner decisions

All are **open**. Each recommendation is a recommendation only. The default applies until the owner decides.

| # | Decision | Recommendation | Alternative | Default if undecided |
| --- | --- | --- | --- | --- |
| 1 | Boundary rule (section 3) | Accept: AccessLobby never stores or judges peer content; peers never change AccessLobby state; no status with the same meaning in both | Let AccessLobby hold a cross-app content blocklist | Applied as the working rule for design work only |
| 2 | Peer content of a person suspended by AccessLobby | Keep visible; peer staff act under peer rules; hide on closure | Hide everything while suspended | Keep visible (today's behaviour) |
| 3 | May a peer use admission grants as a moderation tool? | No. Peers use their own sanctions. Grants stay for access policy such as a closed beta. | Allow app owners to revoke grants as a peer-wide ban | No |
| 4 | Organisation status for peers | Add `organizationStatus` to v0.2 before PR #158 merges; peers show a suspended organisation as unavailable | Keep leaving suspended organisations out | Left out (today's behaviour) |
| 5 | Standing signal for people who are not signed in | Build `accesslobby.standing.v0.1` with the disclosure rule, polling first | No signal; peers learn at the next sign-in | Not built |
| 6 | Reasons in signals | None; only the person's own notice carries the reason | Send a coarse class (`security`, `policy`, `person_request`) | None |
| 7 | How a peer authenticates a referral | The referring staff member's bearer plus an operator-enabled registry flag | A service credential (waits for roadmap B31) | Staff bearer |
| 8 | How a peer learns the outcome | Status poll first, signed webhook later | Webhook from the start | Poll |
| 9 | Who handles AccessLobby cases | New `case_reviewer` role for triage; `identity_operator` changes status; two operators for closure and ownership changes | `identity_operator` does everything | `identity_operator` does everything |
| 10 | Temporary suspension | Support an end time with an audited end job that fails closed | Manual reinstatement only | Manual only |
| 11 | Account closure | Add `closed` as a terminal state, self-service for the person and two-person for operators; v0.1 peers still see 403 `identity_suspended` | Use permanent suspension for closure | Not built |
| 12 | Notice and appeal for suspended people | A narrow route that lets them read the notice and appeal only | Appeals by email to the owner | None (contact the owner) |
| 13 | Organisation ownership disputes | Operator-mediated with verifier or legal evidence; never automatic | No recovery path (ADR 017 today) | No recovery path |
| 14 | Organisation kind misrepresentation | Operator may reset to `self_described` and hold changes during a case; never sets `verified` | Operator may also mark `rejected` | No operator action on the kind |
| 15 | AccessLobby-level restrictions | Only AccessLobby's own features (create organisations, invitations, app registration), with an end time | None; use suspension | Not built |
| 16 | Legal requests and illegal content | One owner-run intake; each system answers for its own data; take legal advice for Ghana, Nigeria and each other market before deciding reporting duties | Separate intakes per system | The owner handles requests manually; no automated external reporting |
| 17 | Reports from people inside AccessLobby | Accept reports about persons and organisations from signed-in people, with limits | Peers only, through referrals | Not built |
| 18 | Retention of case, report and referral records | Decide with legal advice; a recommended starting point is two years after a case closes | Keep indefinitely | Keep; no deletion job |

## 9. Consequences

- Each system stays the only writer of its own state. A peer cannot suspend anyone in AccessLobby, and AccessLobby never sees peer content.
- Peers need no change to keep today's behaviour. Every new signal is opt-in.
- Operators gain a queue and case records, which adds daily work and needs staffing.
- A referral is a request, not a decision. Peers must keep acting on their own content while a referral is open.
- Nothing here establishes legal compliance. Decision 16 needs legal advice.
