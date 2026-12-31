# AccessLobby decisions log

[Project map](README.md) · [Current status](STATUS.md) · [Full architectural decisions](../adr/)

**Append significant decisions when made.** Preserve every earlier decision, including superseded or rejected approaches. Update an earlier entry only to add a forward link or an explicit correction with evidence. A new entry must identify the old decision, what changed, who decided, when and why. Do not turn a proposal, source choice or approval into a claim of production adoption.

The following index was reconciled on 11 December 2026 against the repository at `850c95a`. It summarizes the original records. Each ADR retains its own date and scope. Alternatives include excluded approaches and limits of the chosen design. Where the original record gives no selection history, that is stated explicitly.

## Product and architecture history

| Record and standing | Choice and rationale | Alternative, trade-off or trigger to revisit |
| --- | --- | --- |
| [ADR 001](../adr/001-iam-and-identity.md) · confirmed boundary | Keycloak manages credentials and protocol. AccessLobby assigns a durable UUID and stores an issuer/subject link in a separate database. People must survive contact or engine changes. | Email, phone and bare provider subject are unsafe durable keys. The extra mapping needs explicit linking and migration. Peers retain their data and authorization. |
| [ADR 002](../adr/002-realm-and-contract.md) · provisional | Use one first-party realm per isolated environment and a small versioned identity contract to get a working issuer. | Single global and multiple realm proposals existed. Neither fixes the future topology. Revisit with explicit trust and migration decisions. |
| [ADR 003](../adr/003-deployment-and-session.md) · provisional | Portable Compose, restricted TLS ingress, separate databases, immutable promotion, server-managed session cookies and Code + PKCE limit credential exposure. | No refresh token in this profile. Local logout cannot guarantee instant revocation of every peer. Restore both databases. Later receipt work extends this model. |
| [ADR 004](../adr/004-peer-transition.md) · pilot | Prove a generic contract with a separate consumer. Keep peer-local users and use explicit mappings during transition. | Building around one named app would couple releases. POII and DonLoft require independent integration and adoption evidence. |
| [ADR 005](../adr/005-peer-join-link-and-logout-choice.md) · peer journeys | Support new registration from a peer, deliberate linking with legacy-account proof and distinct sign-out scopes. | Avoid automatic email linking and silent account takeover. Real peers must persist their mappings and implement proof. |
| [ADR 006](../adr/006-personal-and-organization-contexts.md) and [007](../adr/007-peer-membership-projection.md) · provisional | A person signs in first. Use flat organizations, explicit roles, existing-person invitations and a self-scoped membership projection. | Membership, selected context, broad admission and resource rights remain separate. No implied verified company, hierarchy, emailed invitation or delegated credential. |
| [ADR 008](../adr/008-realm-boundaries-and-automation.md) · first-party scope | Register logical apps, prove origins, review, then privately provision and verify the client. Separate discoverability from `authenticated_open` or `grant_required` admission. | No automatic realm per app or organization. Existing registry state overrides transitional allowlists. External publishers require distinct privacy controls. |
| [ADR 009](../adr/009-wordpress-connector-pilot.md) and [010](../adr/010-wordpress-registration-and-session-receipts.md) · pilot | Keep an independently packaged WordPress plugin, narrowly validated callback profiles and participating-session receipts. Sites keep local users, capabilities, commerce and guest policies. | A blanket query ban broke standard WordPress callbacks. Arbitrary queries, email merges and password synchronization are excluded. Authentication modes require a controlled migration. |
| [ADR 011](../adr/011-external-identity-closed-preview.md) and [012](../adr/012-external-consent-review-context.md) · historical preview | Explore app-scoped identity and explicit consent review before admitting untrusted publishers. | Preview work in PR 61 was excluded by ADR 013. Never infer activation permission or restore migrations 007/008 to fill numbering gaps. |
| [ADR 013](../adr/013-wordpress-first-party-consolidation.md) · owner selection | Consolidate the typed WordPress callback handling with isolated test schemas and reliable port handling. Keep first-party delivery independent of the external preview. | The two candidate branches each had useful work. Carry forward the consolidated source and regression coverage. The earlier draft is historical. |
| [ADR 014](../adr/014-private-iam-outbound-network.md) · network correction | An IAM-only outbound bridge preserves backchannel delivery after container recreation. Public ingress stays behind the restricted gateway. | A temporary default-network attachment disappeared on recreation. The bridge supplies routing, without a destination allowlist. Preserve separate network and full-estate qualification. |
| [ADR 015](../adr/015-operator-console.md) · administration | Protect `/admin` with privately managed database grants. Separate independent configuration-bound review from IAM activation. | Organization ownership, email, tokens or being first cannot grant platform authority. Private IAM administration has its own access and recovery route. |
| [ADR 016](../adr/016-operator-controls-and-activation-jobs.md) · lifecycle | Check current authority and expected versions when changing a person, reviewing a request or executing a private activation job. Keep audit and state transitions together. | Stale approval and public provisioning are unsafe. Preserve leases, receipts and successful jobs when recovering. |
| [ADR 017](../adr/017-operator-investigation-and-suspension.md) · suspension | Recheck actor and state under lock. Suspend registry admission and end participating associations without deleting accounts or grants. | Ending a recorded session cannot clear an unrelated local cookie or stand in for native IAM disablement. |
| [ADR 018](../adr/018-account-sessions-launch-links-and-audit-tools.md) · account controls | Let people inspect their own recorded sessions, history and admitted launches. Bound grants and audit views, including export. | A recorded association does not establish a physical device. Launch links cannot convey authority. Recheck scope on each access. |
| [ADR 019](../adr/019-operator-round5-and-receipt-clients.md) · participating clients | Web and reference consumer negotiate optional receipts with a 30-second check interval and grace strictly below 90 seconds from success, capped by expiry. Avoid private-read cookie writes. | Older peers may omit receipts. Malformed or denied receipts cannot silently downgrade. This bounds stale access and avoids overwriting a fresh login. |
| [ADR 020](../adr/020-bounded-account-and-operator-workflows.md) · bounded workspaces | Apply filters before pagination and derive authority independently of displayed rows. Require deliberate, rechecked actions for invitation replacement and recovery. | No unbounded private directory, silent mutations or authorization from a visible roster. Installed checks remain separate. |
| [ADR 021](../adr/021-own-authentication-policy.md) · owner decision 29 November, source 2 December 2026 | AccessLobby accounts authenticate through AccessLobby's own service. Refuse configured upstream providers, even disabled or link-only brokers, and external user-storage authentication. | Supersedes optional social login and implied upstream federation. Guard and report unexpected inventory without deleting it. Cross-ecosystem SSO intent does not authorize upstream login. WordPress transition modes remain separate. |

## Cross-cutting decisions

| Authority | Rationale and consequence |
| --- | --- |
| [Ownership](../../OWNERSHIP.md) and [owner policy](../../SOURCE-OF-TRUTH.md) | Independent peer products can share sign-in without sharing databases. Preserve the destination's context and explain access clearly. Cross-ecosystem SSO is a direction. Its trust topology and admission policy require separate decisions. |
| [UI pack](../ui/00-UI-IMPLEMENTATION-README.md), [data truth](../ui/03-DATA-TRUTH-AND-FIXTURE-POLICY.md) and [work record](../../CURRENT-WORK.md) | Make ordinary journeys understandable without training and disclose advanced actions progressively. Keep unavailable, denied and empty states truthful. Mock values cannot replace failed live data. Preserve keyboard, mobile, theme and performance checks. |
| [PWA decision](../standards/PWA.md) · 30 September 2026 | The owner made installability and safe updates required. Earlier conditional PWA wording is superseded. Offline experience is a degraded shell. Never cache identity authority or infer physical-mobile acceptance from desktop results. |
| [Manifests](../../package.json), [API](../../apps/api/package.json), [web](../../apps/web/package.json) and [migrations](../../apps/api/src/migration-runner.ts) | The implementation uses TypeScript, Next.js, NestJS, JOSE, PostgreSQL and explicit SQL. Keep existing contracts and locked dependencies. The reviewed files do not establish a historical comparison of every framework or ORM. Record a new decision before a material stack change. |
| [IAM upgrade](../runbooks/iam-security-upgrade.md) and [runtime policy](../../infra/keycloak/runtime/README.md) | The owned IAM candidate addresses runtime and mail transport limitations while preserving native behavior and reproducible inputs. It creates ongoing patch, inventory, upgrade and rollback responsibilities. An existing deployment can retain another version. |
| [Mission rules](../production-readiness/README.md) and [execution record](../../CURRENT-WORK.md) · November 2026 | Use one coordinator and one active-time ledger, with Cursor as the serialized protected operator under the existing arrangement. Parallel work counts once. Evidence collection and a release decision are separate. Preserve authorized roles and outstanding returns. |
| [Release continuity](../runbooks/release-checkpoint.md) and [staging delivery](../runbooks/staging-delivery-workflow.md) · December 2026 | Bind five published image identities to source and audit. Keep candidate validation separate from installation. Staging application promotion preserves the separately managed IAM, gateway, databases, consumer and estate. A later incompatible change requires requalification. |

## M-001

**11 December 2026 · Owner-directed operating standard · Shared repository memory**

- **Context.** Agents can switch tools, conversations and worktrees. Older handoffs contain useful evidence at different revisions and can point to completed assignments.
- **Decision.** Use [AGENTS.md](../../AGENTS.md) as the shared policy. Read the [master](README.md), [tracker](IMPLEMENTATION_STATUS.md) and this log before work. Update the actual files during work and before handover. Thin tool instructions, the PR checklist and the fast structural test keep one protocol discoverable.
- **Alternatives and rationale.** Separate ChatGPT and Cursor histories or a one-time export can drift. Replacing prior ADRs, the work record or the evidence ledger would lose provenance. The three files index and reconcile those records. A write-blocked agent returns a complete pending patch.
- **Consequences.** Every session has documentation work. Merge conflicts require evidence-based reconciliation. Structural tests cannot prove an agent read or understood the facts. Reviewers check accuracy and evidence. Historical prompts are subordinate to this protocol. No identity, runtime, delivery authorization or application behavior changes.
- **Verification.** See [shared project memory evidence](../../CURRENT-WORK.md#shared-project-memory) and the [automated checks](../../infra/scripts/test_project_memory.py). Revisit if tools, repository structure or ownership change.

## H-001

**11 December 2026 · Cursor handoff · Historical branch decision**

[PR 141 at bb3c3b9](https://github.com/WB-DevWorld/AccessLobby/blob/bb3c3b9e03bcda7961c86f5a7bf3a10992a988c4/docs/cursor-handoff/DECISIONS_LOG.md#h-001) published nine files under `docs/cursor-handoff/`. The author separated the directories while M-001 was pending, linked the root and workspace guidance, and left the structural test with its matching tool files in PR 140. A pointer alone would lose the long-form guides. Replacing M-001 would lose mandatory cross-tool discovery. The author requested a single reading order, preserved decisions and expanded link checks upon integration. H-001 reported file and public observations without a test suite run.

## H-002

**11 December 2026 · Reconciliation proposed by the reviewing agent · Pending repository review**

- **Evidence.** Separate directories still left three shared files in conflict and two competing definitions of current state. See the [merge review](../../CURRENT-WORK.md#handoff-reconciliation).
- **Choice.** Retain M-001 as the operating rule. Preserve H-001 here with its original reference. Integrate the six specialist guides into `docs/handoff/`. Fold corrections from the other three documents into the master, status and this history. Route the workspace guide through the same root and test guide discoverability.
- **Alternatives.** Taking one side wholesale would lose the other side's evidence. Merging both trees with two live trackers would require repeating each update and leave precedence unclear. The published PR keeps the original historical proposal available.
- **Effects.** If accepted, this supersedes H-001's separate folder and reading order only. The guides are maintained references. Refresh them with relevant changes and keep local inventories private. No application change, merge or release authority follows. Revisit if the file layout or tool discovery changes. Verify against [the shared tests](../../infra/scripts/test_project_memory.py) and an independent checkout before integration.

## H-003

**11 December 2026 · Owner-approved integration of H-002**

The owner authorized the reconciliation and reviewed merge sequence. Preserve M-001's mandatory reading order and the technical material from H-001. Use [PR 140](https://github.com/WB-DevWorld/AccessLobby/pull/140) for one set of instructions and six supporting guides. Supersede [PR 141](https://github.com/WB-DevWorld/AccessLobby/pull/141) after confirming acceptance on main. Including the second tracker would require two updates per session and permit conflicting priorities. Retain the original PR as history. The repository determines publication status.

## R-001

**11 December 2026 · Runtime maintenance · [PR 142](https://github.com/WB-DevWorld/AccessLobby/pull/142)**

The same CI finding affected independently scoped PRs. Changing scanner policy or patching an inventory alone would lose the signed relationship between source and installed artifacts. Keep the owned IAM package refresh separate from documentation and deployment logic. Require the exact pinned base keyring and signed indexes, all archive hashes and sizes, a consistent local inventory and a new five-image audit. Keep the builder ICU input independently pinned. Refresh again if evidence, package availability or relevant findings change. A clean build cannot authorize a live IAM replacement.

## T-001

**11 December 2026 · Browser smoke checks for app management**

The [fixture](../../infra/scripts/ui-browser-smoke.mjs) could sample two copies of a streamed form or accept an empty selection. A DOM load event alone cannot establish readiness. Wait for one main region, a single rendered editor and no skeleton, then inspect all non-hidden inputs and selects. Require each of the ten expected IDs exactly once. Evaluate label associations independently. A missing control or label still fails. Fixed sleeps, retries until labels pass and filtering away the duplicate would weaken the check. The expected ID list must evolve with deliberate UI changes. See the [reproduction and negative tests](../../CURRENT-WORK.md#app-management-label-verification).

## R-002

**11 December 2026 · Private staging qualification · [PR 139](https://github.com/WB-DevWorld/AccessLobby/pull/139)**

- **Problem** — The latest verified publisher may be ahead of the installation. A bootstrap record alone becomes stale after the first promotion. A read-only Compose request would still expose a credential to the wrong control origin if the environment drifted. Independent manual inputs could also select an installation job.
- **Choice** — Keep manual qualification and promotion mutually exclusive. Recheck the selected publisher after the runner wait. Refuse a different HTTPS origin before transport. Compare durable Compose settings against protected enrollment, using bootstrap only before promotion and a completed journal plus matching archived installed record thereafter. Require the expected tag, tree and ancestry. For equal source require matching published image digests. Detect concurrent journal changes. Report only source identities and comparison status.
- **Alternatives** — Comparing every installed pin with the newest publisher would reject normal release lag. Trusting any earlier version would admit drift. A missing tag or shadowing branch could misidentify an installed release. Preserve the existing installation policy and fail closed when records are ambiguous.
- **Consequence** — An operator needs the protected state directory and a complete checkout. A passing receipt confirms durable configuration at observation time. Verify actual running containers, database health, recovery and authorization independently. Revisit on changes to the runner checkout, journal format, reference policy or supported Dokploy version. See [the runbook](../runbooks/staging-delivery-workflow.md) and [fixtures](../../infra/operations/test_promote_staging.py).

## H-004

**12 December 2026 · Owner decisions · Environments and mail for the first production release**

- **Decision.** Production runs on an existing shared host chosen by the owner, with fixed memory limits on every AccessLobby container; a dedicated host was recommended and declined. New staging uses staging.accesslobby.com, stagingiam.accesslobby.com and stagingapi.accesslobby.com. The realjanelove.com staging retires after its peer fixtures (Enben notes, reference consumer) move to new staging. Keycloak mail uses Forward Email, entered privately by the owner, never in Git.
- **Trade-off.** Sharing a host saves cost but lets a resource problem on that host affect sign-in. Revisit if load grows or an incident occurs.
- **Housekeeping.** An incomplete earlier staging copy on the production host was backed up and stopped with owner approval; nothing was deleted. Deletion needs a later owner decision.

## MOD-001

**12 December 2026 · Owner decisions, accepted in part · Moderation boundary as a platform contract · [ADR 024](../adr/024-moderation-boundary.md), [peer moderation guide](../peers/moderation.md)**

- **Owner's request.** "Also setup all that is needed for all types of account moderation (and every other types of Moderations on Matlao app) and all kinds of moderations on Matlao; ensure they also dont conflict with AccessLobby and ownership or features and fuctions is not breached or duplicated or confused between AccessLobby and Matlao."
- **Owner's decisions, 12 December 2026, 09:08 Accra time (accepted):**
  - Scope: "This should be designed and built for AccessLobby and all apps that connects to it. Especially for our ecosystem of peer apps." ADR 024 is a platform contract for every connected app. Ecosystem peer apps are first. External apps get the signals, and get referrals only if an operator enables them.
  - Verification: "Individual and organisation verifications are handled by ZeroTrust Verify. Even other peer app send the task or the individuals and organisations to ZeroTrust Verify for verification and background checks." ZeroTrust Verify is the ratified verifier. This resolves ADR 023 decision 8 and roadmap B37. AccessLobby runs no KYC, KYB or background checks, and operators do not verify.
  - "Yes hide." Every app hides a suspended person's public content while the suspension lasts and restores it when the suspension is lifted. On closure the content is hidden permanently. This supersedes the earlier recommendation to keep it visible.
  - "Yes that split." Each system hears appeals about its own decisions.
  - "Yes." Peer staff may refer a person to AccessLobby. Only an AccessLobby operator decides.
- **Still proposed.** The contracts are proposed:
  - `organizationStatus` in `accesslobby.memberships.v0.2` (being added in PR 158)
  - `accesslobby.standing.v0.1`
  - `accesslobby.moderation-referral.v0.1`
  - `accesslobby.verification-result.v0.1`, a verifier-only write that records an outcome and an opaque evidence reference, never evidence

  All other AccessLobby features are proposed, and ADR 024 section 9 keeps the remaining decisions open with their defaults. Phases total 36.5–60 engineering days, or 42.5–70 with a webhook and person verification.
- **Verified facts it rests on.**
  - A suspended person gets 403 `identity_suspended` on bearer routes and 401 `invalid_peer_session` on receipt checks, because receipts are deleted.
  - `organizations.status` has no write path, and a suspended organisation silently leaves `/v1/my-organizations`.
  - No reports, cases, reasons, notices, appeals, referrals or verifier writes exist.
- **Alternatives.** The proposal rejected three options because each duplicates or blurs ownership:
  - a cross-app content blocklist in AccessLobby
  - using admission grants as app bans
  - mirroring an AccessLobby suspension as an app sanction

  Operator verification was rejected by the owner's ZeroTrust Verify decision.
- **Consequence.** Hiding content for people who are not signed in depends on the standing signal (ADR 024 decision 5). Matlao's companion is [M-036](https://github.com/WB-DevWorld/ContentDomains/blob/docs/moderation-boundary-20261212/docs/handoff/DECISIONS_LOG.md), on a draft branch. Nothing is built or deployed.

## SES-001

**12 December 2026 · Owner direction, proposal not yet accepted · Long sign-in sessions, per-app length and step-up · [ADR 025](../adr/025-long-sessions-per-app-length-and-step-up.md)**

- **Owner's words.** "Cant we also keep people signed in for weeks? and just enforce verification or authentication for sensitive actions. Also we could allow each app to state how long they want their users to start signed in to the specific app. The default can be for weeks, that is the same as AccessLobby's own site or they can start their apps choice in mintues, hours, days, weeks."
- **Proposal.** Keep ADR 022's accepted architecture (option B). Default sign-in 14 days idle, 30 days maximum, 90-day hard ceiling; ADR 022's 2 h/12 h becomes the short profile. Each app may set a shorter length (minutes to weeks, null follows AccessLobby), counted from `auth_time` and enforced with `max_age`, receipt v0.2 `authTime` and `appSessionMaxSeconds`, and 401 `reauthentication_required`. Step-up for password, email and second-factor changes through Keycloak application-initiated actions (native 300 s maximum authentication age); AccessLobby guard with 403 `recent_authentication_required` for account closure, organisation owner changes and app settings; operators keep `acr` 2. Device list with sign out one device, other devices and everywhere. Revocation markers must live as long as the longest record.
- **What Keycloak cannot do natively.** A different SSO length per client; a client default `max_age`; exposing "remember me" in tokens; back-channel logout on idle or maximum expiry.
- **Supersedes, if accepted.** The numbers of ADR 022 decision 2 as the default; ADR 022 decisions 3–5 are folded into ADR 025 decisions 1, 2 and 7. Access tokens stay short (PR #150, approved, still open).
- **Open.** Eleven decisions in ADR 025 section 12, with defaults. Effort about 23.5–39.5 engineer-days on top of ADR 022's 26–44 (about 50–84 in total). Nothing is built or deployed.

## SES-002

**12 December 2026 · Owner chose renewal on staging, client secret before launch · Single-use refresh tokens**

- **Problem.** Matlao staging renews sign-ins with refresh tokens. The realm accepted a refresh token again after use, so a copied token could be replayed. Matlao's own rule needs replay to be refused.
- **Owner's choice.** "Renew on staging now; secret later": renewal on for staging, and Matlao gets its own client secret from an AccessLobby administrator before launch.
- **Implementation.** `revokeRefreshToken=true` and `refreshTokenMaxReuse=0` in the realm template and reconciler, with readback and no off switch. This carries out the rotation part of ADR 022 decision 9 only. Sign-in lengths are unchanged and still open (SES-001).
- **Evidence.** Local disposable engines, development mode. On 26.8.2 a used token was refused in every trial, for public and confidential clients. On 26.7.4, the version staging was last reported on, a just-used token was always refused, but a token two renewals old was accepted in 47 of 60 trials when both renewals fell within about a second, and in none of 12 trials with 1.1 seconds between renewals.
- **Consequences.** It applies to every client in the realm. A replay also ends that app's part of the sign-in. The same-second gap on 26.7.4 closes with the planned move to 26.8.2.
- **Session length not changed.** A per-client session limit longer than the realm limit is refused by both engine versions (HTTP 400), so a 30-day Matlao sign-in needs the realm-wide limit raised for every app. Revocation markers last 13 hours on main (`apps/api/src/logout.ts`), so ADR 025 section 6 item 1 must come first.
- **Reverse if.** A peer cannot store the replacement token reliably. Turn that peer's renewal off first; do not allow reuse for the whole realm.

## SES-003

**12 December 2026 · Owner accepted the order · Blocks on ended sign-ins outlast 30 days before any sign-in gets longer**

- **Owner's words.** "AccessLobby's suggested order sounds right to me: make the block on ended sign-ins last longer than 30 days first, and only then raise the limit for all apps on staging."
- **Problem.** When AccessLobby ends a sign-in it records a marker that refuses it. Markers lasted 13 hours on main and 2 hours in the API seen on staging. With 30-day sign-ins, an ended one could work again once its marker lapsed.
- **Implementation.** `maximumSessionLifetimeSeconds` in `apps/api/src/logout.ts` is 30 days, so markers and logout replay records last 30 days and 1 hour. No session, receipt or token gets longer. No migration is needed.
- **Order for each environment.**
  1. Install this API.
  2. Wait at least 11 hours. Markers written by the older API keep their short life, and the realm's current 10-hour maximum ends the sign-ins they cover. Keycloak applies a raised limit to existing sign-ins too, so raising it sooner could revive one.
  3. Raise the realm's SSO idle and maximum to 30 days, with readback, then test.
- **Check before step 3.** Someone whose shared sign-out did not finish in Keycloak keeps the same sign-in in that browser, and AccessLobby keeps refusing it. Today that clears within 10 hours; afterwards it could take 30 days unless they close the browser. Prove a way out first.
- **Result, 12 December 2026.** On a local Keycloak 26.8.2 with 30-day limits, leaving the "Do you want to log out?" page without confirming kept the same `sid`, and the next sign-in returned it with no password. `prompt=login` asked for the password and gave a new `sid`. AccessLobby's own site now explains this and offers a password sign-in. Peers should do the same ([peer guide](../peers/README.md), section 9). The WordPress plugin does not yet; signing in with a password on AccessLobby's site first is expected to clear it there too, not tested.
- **WordPress.** The plugin's own 13-hour marker is unchanged. Its sessions last no longer than the receipt, and the API refuses a receipt for an ended sign-in.
- **Still open.** The realm limits themselves, ADR 025's other decisions and production.

## SES-004

**12 December 2026 · Owner accepted · "Keep me signed in on this device for 30 days" · Replaces the realm-wide raise in SES-003**

- **Owner's words.** The owner was asked whether 30 days should apply only to people who tick a box, and answered with its label: "Keep me signed in on this device for 30 days". The coordinator read this as a yes to the proposal.
- **Why.** Without Keycloak's Remember Me, a sign-in ends when the browser closes, whatever the realm limits are. A realm-wide raise would not have given members 30 days, and would have lengthened sign-ins on shared computers.
- **Behaviour.** The box starts unticked. Ticked: up to 30 days, idle and maximum, and the sign-in survives closing the browser. Not ticked: unchanged (30 minutes idle, 10 hours maximum, ends with the browser). It applies to every app using AccessLobby.
- **Rollout.** No sign-in can be remembered before the realm change, so the 11-hour wait in SES-003 does not apply. The API with 30-day blocks and the password way out (PR 171) must be installed first or in the same release.
- **Limits.**
  - Apps cannot see whether the box was ticked.
  - A new account's first sign-in comes from the registration page, which has no box.
  - If the [privileged MFA flow](../runbooks/privileged-mfa.md) is bound to `accesslobby-web`, its first level lasts 36000 seconds, so AccessLobby's own site is expected to ask for a password after 10 hours even when the box was ticked. Lengthening that affects operator security and needs its own decision. Other apps do not use that flow.
- **Undo.** Set `rememberMe=false`. Keycloak then refuses every remembered sign-in, and those people sign in again.
- **ADR 025.** Decision 2 (no box) is replaced by this one. Its other decisions stay open.

## APP-001

**12 December 2026 · Owner direction, proposal not yet accepted · Ecosystem and external apps · [ADR 026](../adr/026-ecosystem-and-external-apps.md)**

- **Owner's words.** "letting people remove app access (5) for apps not in our ecosystem of peer apps. Peer apps in our ecosystem can not be removed by users only admins or operator of ACcessLobby can remove them or can configure the settings for users to be able to remove access of peer apps" and "Include conssent screen for apps not in our ecosystem of peer apps. also the admin should also be able to change the designation of the app from being an ecosystem peer app or not one."
- **Proposal.** Reuse `applications.trust_class` as the designation (`first_party` shown as ecosystem, `external` as external). Designation changes: independent reviewer decides, operator queues a private job that changes the Keycloak client and reads it back, with `acr` 2 and audit. Keycloak `consentRequired` and AccessLobby-written consent text for external apps only. A new "Apps with access" list covering grants, used and consented apps. External apps removable by the person (receipts end at once; a private job revokes the Keycloak consent, which also revokes offline tokens and back-channel-logs-out the client); ecosystem apps removable only when an operator sets `person_removal_allowed`. Removal keeps the app owner's grant and returns 403 `application_access_removed` until the person re-adds.
- **Boundary kept.** External publishers stay closed until the five decisions in the [external app contract decision](../external-app-contract-decision.md) are made. Keycloak cannot notify AccessLobby of consent or revocation without an extension.
- **Open.** Ten decisions in ADR 026 section 10. Effort about 17.5–29.5 engineer-days, excluding the external privacy profile.

## ACC-001

**12 December 2026 · Owner direction, proposal not yet accepted · More than one account in a browser · [ADR 027](../adr/027-more-than-one-account-in-a-browser.md)**

- **Update, 26 December 2026.** Option B is implemented; see [ACC-002](decisions/ACC-002.md).
- **Owner's words.** "Let's setup this up and also other connected app should be aware how it works so that they can account for it if needed."
- **Finding.** Keycloak 26.8.2 allows one signed-in account per browser and realm, ignores `prompt=select_account` (upstream requests #42064 and #55503 open) and refuses a different user under `prompt=login` while the first session lives. The portal's current switch link therefore probably fails; this is from source reading, not a browser test.
- **Proposal.** Option B: AccessLobby remembers up to five accounts per device (name and sign-in hint only), and switching signs the current account out in that browser (RP logout with `id_token_hint`) and in again with `login_hint`. One active account per browser. A peer contract and a section in the [peer guide](../peers/README.md#13-when-a-different-person-signs-in): compare `sub` and `person.id` on every callback, end the old session, never merge.
- **Rejected for now.** A custom Keycloak extension for simultaneous accounts conflicts with the official-image decision I-001 (PR #151). Keeping several accounts in the portal gains nothing the engine allows.
- **Open.** Six decisions in ADR 027 section 8. Effort about 5.5–8 engineer-days.

## RDM-001

**12 December 2026 · Owner direction · Mobile and desktop apps, sign-in button and libraries · [ADR 026 section 8](../adr/026-ecosystem-and-external-apps.md#8-roadmap-mobile-and-desktop-apps-sign-in-button-and-libraries-planned-not-a-priority)**

- **Owner's words.** "lets plan for this and start working towards it but its not a priority now."
- **Plan.** Native public clients with PKCE through the system browser (RFC 8252), claimed HTTPS redirects preferred; a static "Sign in with AccessLobby" button kit; Node and PHP server libraries extracted from the reference consumer and WordPress connector; mobile libraries only when a peer needs one. Not scheduled; each step is a separate small PR when capacity allows.

## GO-001

**12 December 2026 · Owner decisions; implementation prepared, nothing deployed · Go live on accesslobby.com · [go-live runbook](../runbooks/go-live-accesslobby-com.md)**

- **Owner's decisions.** New staging is `staging.accesslobby.com` (web), `stagingiam.accesslobby.com` (Keycloak issuer host) and `stagingapi.accesslobby.com` (API), as a new Dokploy service on the existing staging host. The realjanelove.com staging retires later. Production is `app.accesslobby.com`, `accounts.accesslobby.com` and `api.accesslobby.com`, as a Dokploy Compose service on an existing shared business host. Every container gets explicit memory and CPU limits, and the Keycloak heap stays below its limit. Mail uses Forward Email SMTP (`smtp.forwardemail.net:587`, STARTTLS), with credentials only in Keycloak or Dokploy. Sign-up, email verification and password reset are turned on only after a real mail test passes.
- **Chosen.** One Compose file for both environments: the root `compose.dokploy.yaml`, which already takes every origin and secret from the environment and keeps Keycloak behind the restricted gateway. It now caps every service (worst case for the long-running services is 4480 MiB) and pins Keycloak's container heap at 70% of its 2 GiB limit. `infra/compose.production.yaml` has no gateway and is marked as not for this deployment. Production promotion reuses `promote_staging.py` with `--target production` and `staging_candidate.py`, through a new manual-only workflow gated by the GitHub environment `accesslobby-production` with a required reviewer.
- **Rejected.** Adding the gateway to `infra/compose.production.yaml`. That would keep two production files in step and still need new CI checks. A separate production promotion script was also rejected, because it would duplicate the audited checks.
- **Consequences.** A Compose change sits outside the staging promotion scope guard, so the old staging needs a new `qualifiedSource` before its next automated install. Staging automation still targets the old origins until a separate PR re-enrolls the new service. Production stays **NO_GO** until the runbook's backup, restore, mail and sign-in steps have observed evidence.

## ROLE-001

**12 December 2026 · Owner direction, design proposed and first step built · Platform roles and the sign-up switch · [ADR 031](../adr/031-platform-roles-and-registration-control.md)**

- **Owner's words.** "OPEN TO EVERYONE but the admin can turn on and turn off registration" and "CREATE 3 MORE ADMIN ACCOUNTS.. ALSO REFINE ALL THE ROLES, PERMISSIONS, ETC THAT ACCESSLOBBY USERS CAN BE GRANTED BY THE ADMIN... REMEMBER THAT SOME USERS WILL BE COMING FROM VARIOUS APPS AND WILL NOT BE DIRECTLY APPROVED OR CONTROLLED BY THE ACCESSLOBBY ADMINS AT THE POINT OF ACCOUNT CREATION"
- **Decision.** Add governance roles `platform_owner` and `platform_admin` that manage grants and sign-up only, alongside the four existing capability roles, which they do not imply. Console role changes: no self-change, owner-only escalation and changes to governance holders, last active owner protected (console and CLI), always native step-up, audited. New accounts, whether from sign-up or a connected app's first sign-in, are personal accounts with no platform role, organisation role or grant; administrators act afterwards.
- **Sign-up switch.** The console saves the choice (versioned, audited, step-up); a protected `apply-registration` step writes `registrationAllowed` with readback and refuses to open sign-up without verified email (ADR 028). IAM admin credentials stay out of the API and web.
- **Alternatives.** Giving the API an IAM admin credential for a one-click change (rejected: ADR 015 boundary); making `platform_admin` imply all capability roles (rejected: changes every existing role lock and weakens separation); changing `reconcile-realm.sh` in the same PR (deferred to avoid conflicting with PR 165, which has since merged).
- **Known gap.** iam-config and the web button still follow `PUBLIC_REGISTRATION_ENABLED` at deployment; keep it equal to the saved choice and re-run the apply step after deployments until the follow-up lands.
- **Follow-up.** [ROLE-002](#role-002) closes this gap.
- **Accounts.** The three administrator accounts are created by the people themselves and granted by the owner after merge and deployment; this decision creates no account and sets no password.
- **Open.** Six decisions in ADR 031 section 9.

## ROLE-002

**12 December 2026 · Implementation on a pull request · The saved sign-up choice takes effect at the sign-in gateway · [ADR 031 section 7](../adr/031-platform-roles-and-registration-control.md#7-the-sign-up-switch)**

- **Decision.** The public IAM gateway asks the API before passing either Keycloak path that creates an account. Only a success passes; a closed setting, an error or a missing API refuses. The home page reads the same answer. `PUBLIC_REGISTRATION_ENABLED` becomes the deployment's upper limit, and the saved choice survives deployments.
- **Why.** The owner asked that "the admin can turn on and turn off registration". The earlier switch needed a protected command after each save and each deployment.
- **Alternatives.** A private worker holding a realm-management credential (rejected: a standing privileged credential and a delay for no extra control); hiding the button only (rejected: apps and direct links would still reach sign-up).
- **Trade-off.** New accounts now depend on the API being up; sign-in does not. Keycloak's own page still shows its Register link while closed.
- **Network.** New internal network `registration-gate` joins only the gateway and the API.

## EML-001

**12 December 2026 · Proposed, implementation on a pull request · Verified email for open sign-up · [ADR 028](../adr/028-verified-email-for-open-sign-up.md)**

- **Owner's words.** "solve this problem once and for all (whether it is through UI, backend, database, integrations, etc ... whatever needed) so that it does not happen again."
- **Problem.** A new staging account was refused by Matlao because its email was unverified. Staging had registration on and verification off, so no email was ever sent. App access was not the cause.
- **Choice.** Registration cannot be switched on without verification, nor verification without mail settings. People verify themselves through Keycloak's own action from the account page or the public `/verify-email` page. Peers name the reason and link there. Links and the portal's pending flow last 30 minutes.
- **Rejected.** Marking accounts verified by hand, an operator button, and peers dropping the check. Reasons are in the ADR.
- **Risk.** Switching verification on makes every unverified account verify at its next sign-in. Unreadable test mailboxes will be locked out.
- **Revisit.** If a peer needs a different proof, or the engine's action changes.

## BRD-002

**12 December 2026 · Owner decision, merged and on staging · App logos, and keep the official Keycloak image · [ADR 030](../adr/030-app-logos.md)**

- **Owner's words.** On keeping the official image: "CARRY OUT YOUR RECOMMENDATION". On branding: "ACCESSLOBBY SHOULD IMPLEMENT APP LOGOS", with sign-in and account pages that "CLEARLY SHOW THOSE APPS BRANDING ALONG WITH ACCESSLOBBY'S BRANDING" and say that AccessLobby sends the verification email.
- **Settled.** The email subject and sender stay AccessLobby. This closes the open point in [BRD-001](#brd-001).
- **Choice.** An application operator uploads a PNG per active app. AccessLobby stores it and serves it from its own address.

## BRD-001

**12 December 2026 · Proposed, implementation on a pull request · The sending app leads sign-in pages and emails · [ADR 029](../adr/029-sending-app-leads-sign-in.md)**

- **Owner's words.** "the app sending the user should be much more prominent even if AccessLobby is also mentioned."
- **Choice.** Pages and the verification and reset emails lead with the reviewed app name and still name AccessLobby. Theme and message texts only, on the official image.
- **Open.** The email subject and sender cannot name the app without a Keycloak extension, which [I-001](#i-001) excludes. The owner decides.
- **Risk.** The login layout is a copy of the 26.8.2 file and must be compared at each Keycloak upgrade. A test pins it.

## I-001

**11 December 2026 · Owner decision · Official Keycloak image, gateway protocol block and reviewed scanner exceptions · [PR 149](https://github.com/WB-DevWorld/AccessLobby/pull/149)**

- **Owner's words.** "Yes prepare the official-image change and the gateway block on a branch, with a staging plan. I won't deploy anything." Later: "GO AHEAD with all the five above. They are approved."
- **Context.** Staging runs Keycloak 26.7.4, which lacks the 33 security fixes published in upstream 26.8.2. The owned `26.8.2-accesslobby.guava1` source build ([R-001](#r-001)) was not yet qualified and carried a large ongoing patch, inventory and CI burden. Its mail reason was resolved upstream in 26.8.1. The public gateway also routed SAML, dynamic client registration and broker endpoints that ADR 021 and the contract exclude.
- **Decision.** Use the official digest-pinned Keycloak 26.8.2 image with the theme and `kc.sh build`. Keep the owned build as archived tooling. Allow HIGH/CRITICAL audit findings only through `infra/security/image-audit-exceptions.json`, with exact matching, justification, owner review and expiry within 30 days. Block SAML, client registration and broker paths at the gateway and pass the real client address.
- **Superseded.** The owned-build-as-default direction and the "no waivers" audit rule. R-001 remains history.
- **Consequences.** Each exception needs the owner's sign-off and renewal or removal by repinning official rebuilds. The Keycloak schema upgrade is one-way; rollback restores the pre-upgrade backup to the old image and compose revision. Nothing is deployed by this decision.

## P-001

**11 December 2026 · Owner decision · Public repository and slimmer documentation · [PR 146](https://github.com/WB-DevWorld/AccessLobby/pull/146)**

- **Owner's words.** "We should stay public. so clean it for to be suitable for public." and "yes slim, keep the current process."
- **Decision.** The repository stays public. Private operational and personal data are removed from the current tree using labels or `[redacted]`, keeping evidence structure. Completed runbooks are archived under `docs/history/runbooks/`. The shared memory process ([M-001](#m-001), [H-003](#h-003)) is unchanged; "keep the current process" is read as keeping it.
- **Open.** Git history still contains the removed values; a history rewrite needs a separate owner decision. Dokploy IDs, the private runner label and the qualification username remain in code and should move to protected variables. Moving `docs/qa` evidence out of main is proposed, not done.
- **Alternatives.** Making the repository private (declined by the owner; it would also lose free Actions minutes, free secret scanning and rule enforcement on the free plan). Deleting evidence files (loses provenance).

## S-001

**11 December 2026 · Owner decision · Session model · [ADR 022](https://github.com/WB-DevWorld/AccessLobby/blob/docs/adr-022-session-receipts-20261211/docs/adr/022-session-following-receipts.md), [PR 145](https://github.com/WB-DevWorld/AccessLobby/pull/145), [PR 150](https://github.com/WB-DevWorld/AccessLobby/pull/150)**

- **Owner's words.** "Pick B? Yes, B." "Use 2 hours idle and 12 hours maximum? Yes." "Stop-gap while B is built: raise the token from 5 to 15 minutes for all apps … Yes."
- **Decision.** Session receipts will follow the person's AccessLobby sign-in session instead of the access token, with server-side refresh only for confidential backends that call AccessLobby APIs (including the web portal). Standard profile: 2 hours idle, 12 hours maximum. Until B ships, the realm access token is 900 seconds for all clients.
- **Open.** ADR 022 decisions 3–11 (remember-me, privileged, shared device, portal token store, reopening after idle, Keycloak alignment, WordPress interim, Matlao-type peers). Prerequisites found: revocation markers (2 h) and WordPress `revoked_sid` (3,900 s) must outlive receipts, and the `iat`-only person cutoff must also fence refreshed tokens.
- **Consequences.** Bearers stay valid for up to 15 minutes instead of 5; per-request revocation, admission and suspension checks still apply. Effort for B is estimated at 26–44 engineer-days.

## O-001

**11 December 2026 · Owner direction · Readiness for peer apps**

- **Owner's words.** "AccessLobby should immediately become ready for our peer apps to use. Matlao and others are waiting for it." "Be ready for all peer apps." The owner also asked to fix the 5-minute session and the test app's 502 first.
- **Consequence.** Peer readiness is the near-term priority ahead of a single-consumer pilot. Supporting work: [PR 147](https://github.com/WB-DevWorld/AccessLobby/pull/147) (sign-in could be blocked platform-wide by one caller), [PR 148](https://github.com/WB-DevWorld/AccessLobby/pull/148) (refusal handling that peers copy), [PR 150](https://github.com/WB-DevWorld/AccessLobby/pull/150) and ADR 022. A peer-facing quick start, error catalogue and API description are still missing from the contract.

## LEG-001

**12 December 2026 · Owner request, implemented on a branch, not merged · Privacy notice, terms and admin legal links · [docs/legal](../legal/README.md)**

- **Owner's words.** "BASED ON EVERYTHING YOU KNOW ABOUT ACCESSLOBBY ... CREATE THEM [a privacy notice and terms] AND PROVIDE THE MD FILES FOR THE ADMIN TO HOST THEM. ALSO PROVIDE A LINK FIELD AND TEXT ANCHOR IN THE ADMIN SIDE FOR THE LINKS TO THE PAGES THAT HOST THEM... IN THE MEANTIME, UNTIL AN ADMIN LINKS EXTERNALLY USING THOSE FIELDS, YOU CAN LINK TO THE MD FILES FOR NOW".
- **Decision.** Plain-English drafts in `docs/legal/`, written from the source at `5ca40cb`, clearly marked DRAFT with **[OWNER TO CONFIRM]** placeholders; no company name, address or email was invented. Self-service export, deletion and name or email change are stated as not built. One additive table, `platform_legal_links` (migration 020, no sequence), holds an HTTPS URL and plain link text per document. Only `application_operator` may change it (the same role that owns app navigation metadata such as launch links), with the existing step-up wrapper, a change reference, version check and one `operator_audit_events` row per changed document. A public `GET /v1/legal-links` returns the effective links and falls back per document to the GitHub Markdown files; the web caches it for 60 seconds so page views do not spend the anonymous socket budget shared with receipt checks. Stable `/legal/privacy` and `/legal/terms` web addresses redirect to the current page.
- **Alternatives.** A generic key/value platform-settings table (more flexible, weaker constraints); environment variables (no audit, needs a redeploy); rendering the Markdown inside the web app (the owner asked for external hosting). Editing the Keycloak theme now was deferred: `register.ftl` is pinned byte-for-byte by the theme test, PR 165 (merged during this work) added a `template.ftl` override, and no reviewed theme property supplies the web origin; the stable redirect addresses let the theme link later without knowing the configured URL.
- **Consequences.** The existing `/privacy` page stays as a short summary and links to the full documents. Publication needs legal review and the owner's details; a reviewed document is not in force until published and linked.

## SEC-001

**13 December 2026 · Owner instruction "do and merge all that can be done without me" after the launch review · Account safety on the sign-in service**

- **Problem.** The launch review (A3, A4, A8, A17) found no password rules, no limit on sign-up, reset or password posts, 7-day sign-in records with administrator changes unrecorded, and no legal links or terms box on the sign-in pages.
- **Decision.** Realm `passwordPolicy` `length(12) and maxLength(128) and notUsername and notEmail`, set by the template and by `reconcile-realm.sh` with readback; existing passwords keep working until changed. Sign-in events kept 90 days; admin events on without request bodies. The IAM gateway limits three form posts per visitor (CF-Connecting-IP, else the real-IP result): sign-up 10 a minute (burst 10), reset 5 (burst 5), password 30 (burst 10), plus 120 sign-ups a minute overall, answering 429 with a plain page. Sign-in pages link to the web origin's stable legal addresses. `IAM_TERMS_ACCEPTANCE_REQUIRED` (default `false`) switches the engine's registration "Terms and conditions" step, keeping its priority.
- **Alternatives.** A CAPTCHA (needs a third-party key and the owner's choice); character-class rules (weaker than length for people); a fixed terms text in the theme (could not follow the operator-saved links).
- **Risks and reversal.** The forged-header path can only spread one caller's own requests; the overall ceiling still applies. If Cloudflare stops sending CF-Connecting-IP, limits fall back to the real-IP result, which may be a shared edge address: raise the limits or fix Traefik's trusted IPs. To reverse, revert the gateway file and the reconciler lines; the realm keeps its last policy until changed in the console.

## SES-005

**13 December 2026 · Owner instruction "do and merge all that can be done without me" after the launch review (A13) · Account pages renew an expired sign-in silently**

- **Problem.** The web session holds only the access token (15 minutes, PR 150). Once it expired, every account page showed "signed out" although the person's AccessLobby sign-in (30 minutes idle, or 30 days with the SES-004 box) was still alive.
- **Decision.** The session cookie now lives 30 days (`sessionCookieSeconds`); the sealed envelope keeps the token's own expiry, so an expired envelope is never treated as signed in. When a document GET to one of the fixed account pages (`accountLoginReturn`) carries an authentic but expired envelope and no sign-in is in progress, the proxy sends it to `/auth/login?intent=renew`, which starts a fresh PKCE flow with `prompt=none` and seals `renew: true`. If the issuer answers with an error (for example `login_required`), the callback returns to the same page with no error banner and removes the session cookie only when it is expired or unreadable; the page then shows its normal signed-out state.
- **Not renewed.** Anything that is not a top-level browser navigation (`Sec-Fetch-Mode: navigate` with `Sec-Fetch-Dest: document`), so fetches, frames and non-browser clients keep the signed-out page; operator pages (they need `acr` 2 and a deliberate sign-in), pages with a query, exports, actions, RSC and prefetch requests, and anything not on the account list.
- **Alternatives.** Storing a refresh token in the cookie (larger cookie, a new secret at rest, needs rotation handling under SES-002); a background refresh in the browser (more code, no gain for a server-rendered site).
- **Risks and reversal.** One extra redirect after 15 minutes idle on an account page. A loop is not possible: renewal needs an expired envelope and no flow cookie, and the callback always clears the flow. To reverse, drop the `renew` branch in `proxy.ts` and set the cookie's `maxAge` back to the token expiry.

## SES-006

**13 December 2026 · Owner "go ahead" · "Sign out other devices" · Carries out the "all other devices" part of [ADR 025](../adr/025-long-sessions-per-app-length-and-step-up.md) sections 6 and 7 and its decision 10**

- **Problem.** With SES-004 a sign-in can last 30 days. Someone who loses a phone had no way to end that sign-in.
- **Decision.** `/security` has "Sign out other devices". `POST /v1/account/devices/end-others` keeps the requesting sign-in, deletes every other receipt of the person, marks those sign-ins ended, and stores one cutoff per person (`person_device_cutoffs`). A sign-in AccessLobby has no record of is refused by its sign-in time (`auth_time`), which a refresh or silent sign-in never moves. No device name, address or browser detail is stored. The action is in the person's history.
- **Finding, corrects SES-003.** With this realm's settings on Keycloak 26.8.2, `prompt=login` and `max_age=0` ask for the password but keep the same `sid`; only `auth_time` moves. SES-003 recorded a new `sid`. Ended marks were by `sid` alone, so a person whose sign-in had ended while the Keycloak session lived was refused even after typing the password, for up to 30 days, at AccessLobby and at peers.
- **Change.** An ended mark now carries `ended_at`. It covers sign-ins up to that moment; a later `auth_time` is a new sign-in. Tokens and receipts without a sign-in time stay ended. Marks that existed before the migration count as made at the migration.
- **Limit.** The API holds no Keycloak credential, so the Keycloak session on the other device stays. It cannot open AccessLobby or an app that uses receipts or `/v1/me`, but it can still open the sign-in service's own settings page, where name and email can be edited. The card says so and links to Device activity, which ends it. Closed later by [SES-007](#ses-007).
- **Alternatives.** The person cutoff (`session_not_before`) would also sign out the requesting browser. Calling Keycloak's account API with the person's own token needs the website's token to carry account-management rights, which was believed missing. That test used a person without the realm's default role; see [SES-007](#ses-007).
- **Risks and reversal.** The earlier API ignores the cutoff and `ended_at`; recorded sign-ins stay ended after a rollback, unrecorded ones could return. The added columns and table can stay.

## CON-001

**12 December 2026 · Owner agreed the model; design proposed, not accepted, nothing built · Connected apps, disconnect and app deletion · [ADR 032](../adr/032-connected-apps-disconnect-and-app-deletion.md)**

- **Owner's words.** "the user is connected to other apps." "Deleting their data from MAtlao does not return Matlao from their accesslobby. it just mean that they start all over again on Matlao." "yes pass it to matlao".
- **Model.** The AccessLobby identity, each person-app connection and each app's own data are separate. Deleting in an app removes only that app's data; the same `person.id` signing in later gets a fresh app account. Disconnecting in AccessLobby ends that app's recorded sessions and removes it from connected apps, keeps the app's data, and is undone by signing in to the app again.
- **Proposal.** A `person_application_connections` table, a connected-apps list on `/apps`, a disconnect endpoint reusing the ADR 018 receipt ending, and peer guide rules. **13 December 2026, owner chose option A** for refresh tokens: disconnect ends recorded sessions and every app must check them; no Keycloak admin credential in the API. 13 December 2026: the owner said "yes" to building it, with the recommended defaults (no disconnect event, no step-up).
- **Also found.** Name, email, password, MFA and devices are only in the stock Keycloak account console; do not enable Keycloak `delete_account`, which would delete the Keycloak user without the person and app records.

## UIQ-001

**13 December 2026 · Owner request "test AccessLobby on all screen sizes in code and in browser ... perfect and correct everything" · Automated WCAG and responsive checks run in CI**

- **Problem.** axe ran only when a developer set `UI_AXE_SOURCE`, so hosted CI never ran it, and only the landing page was checked across widths. Faults on account pages (label in name, colour-only link, skipped heading level) reached main unnoticed.
- **Decision.** CI installs `axe-core` 4.11.0 (exact version, no install scripts) outside the workspace and passes it as `UI_AXE_SOURCE`; with `CI` set, `ui-browser-smoke.mjs` refuses to run without it, so the WCAG 2.0–2.2 A/AA check always runs. It is not a workspace dependency because `production-migration-rehearsal.mjs` requires `pnpm-lock.yaml` to equal the previous release's (first attempt failed there). Add a check over 16 public and account pages at 320, 390, 768, 1024 and 1920 px that fails on sideways scrolling, a page without exactly one `h1`, interactive targets under 24 px (WCAG 2.5.8, inline text links exempt) and text under 11 px.
- **Alternatives.** Lighthouse in CI (heavier, needs a separate browser launch, overlaps axe); visual snapshot diffs (brittle across font rendering).
- **Risks and reversal.** About 30 extra seconds of CI. A future design that needs a smaller target must use spacing that meets 2.5.8 or change the check with a reason. To reverse, remove the CI install step and the `CI` guard in the smoke script.

## SEC-002

**13 December 2026 · Owner instruction for a full production-readiness push · Launch review A18 · The API can run as a least-privilege database role**

- **Problem.** The API and the migration job connect as the same owner role (a superuser in the PostgreSQL image). A flaw in the API could alter or drop the schema, empty tables or rewrite history.
- **Decision.** When `IDENTITY_DB_RUNTIME_USER` and `IDENTITY_DB_RUNTIME_PASSWORD` are set, the migration job (still the owner) creates or updates that login role after the migrations and, on every deploy, grants it `SELECT, INSERT, UPDATE, DELETE` on every table, sequence use, and nothing else: no `CREATE` on the schema, no `TRUNCATE`, no `DELETE` on the three history tables (their triggers still refuse every change), and no access to `schema_migrations`. The role has no superuser, create-database, create-role, replication or row-security bypass. The API uses it once `API_DATABASE_URL` names it. Unset keeps today's behaviour.
- **Evidence.** The whole API suite (329 tests) passes with `TEST_RUNTIME_ROLE=1`, where every store query runs as such a role and only test fixtures (DDL, lock-wait views) run as the owner. CI runs the repeat API suite that way and creates the role twice against its PostgreSQL service.
- **Why UPDATE stays on history tables.** Locking reads (`FOR SHARE`) need it; the append-only triggers are the guard.
- **Alternatives.** A role created by hand on each server (drifts, forgotten on restore); a separate `GRANT` migration (migrations must stay byte-identical and cannot hold a password).
- **Reversal.** Unset `API_DATABASE_URL`; the role can stay or be dropped with `DROP OWNED BY accesslobby_api; DROP ROLE accesslobby_api;` as the owner.

**13 December 2026 · Agreed by the coordinator under the owner's "do everything that doesn't need me"; amends SEC-001 · Sign-up limit per address 20 a minute**

- **Problem.** SEC-001 keyed sign-up limits by visitor address at 10 a minute (burst 10). Carrier-grade NAT on mobile networks, and one Wi-Fi at a launch event, put many people behind one address, so the 12th quick sign-up there would be refused.
- **Decision.** 20 a minute with a burst of 20 per address. Unchanged: the 120-a-minute overall ceiling (burst 30), reset 5 a minute and password 30 a minute.
- **Alternatives.** Removing the per-address limit (the overall ceiling alone lets one script use all 120); a CAPTCHA (needs a third-party key and the owner's choice).
- **Risks and reversal.** One address can now start up to 20 sign-ups a minute, still bounded by the overall ceiling and verified email. To reverse, set the rate and burst back to 10.

## CAC-001

**13 December 2026 · Owner's launch brief ("cache invalidation and consistency") · Our sign-in theme files are cached for five minutes**

- **Problem.** Keycloak serves theme resources under `/resources/<version>/` with `max-age=2592000`, and the version only changes with the engine. After a theme-only release, Cloudflare and browsers kept the old `accesslobby.css` while the new templates were live (staging, 13 December 2026: HIT, age about 4 hours).
- **Decision.** The IAM gateway replaces `Cache-Control` with `public, max-age=300` for `/resources/*/{login,email,account}/accesslobby/` only. Engine and vendor files keep Keycloak's caching.
- **Alternatives.** Renaming stylesheets per release (needs build tooling in the theme); a Cloudflare purge on every release (manual, easy to forget); no caching (more load for no gain).
- **Risks and reversal.** Up to five minutes of mismatch after a release and a few more revalidations. Existing edge copies need one purge. To reverse, remove the nested location.
- **Addition, same day (coordinator review).** Five minutes does not help browsers that already hold the old file for 30 days. The stylesheet link in `login/theme.properties` now carries `?v=` plus the first 12 hex of its SHA-256, so every changed stylesheet gets a new address at Cloudflare and in browsers at once. `test_keycloak_theme.py` fails if the hash is stale, and the theme workflow checks that Keycloak renders the versioned link and serves the same bytes. Keycloak 26.8.2 passes the `styles` path through unchanged (`ThemeResourcesParser`, `theme-resources.ftl`). Images and other theme files stay on the five-minute rule.

## SEC-003

**13 December 2026 · Owner instruction for a full production-readiness push · API response hardening, incident log line, CodeQL**

- **Problem.** The API answered every request with `X-Powered-By: Express`, and refusals, errors and unknown routes carried no anti-sniffing or anti-framing headers. A server failure or a slow request left no line in the logs unless its handler wrote one. The repository had no static security analysis.
- **Decision.** The API turns off `X-Powered-By` and sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` on every response. Each 5xx response and each request over one second writes one JSON line with method, route template, status and milliseconds, never the raw path, query, headers or body. A CodeQL workflow (security-extended; JavaScript/TypeScript, Python and Actions) runs on pull requests, main and weekly; it is not in the merge gate until its first results are reviewed.
- **Reviewed, no change.** Request handling already fails closed with bounded pool, statement, lock and query timeouts, never retries an uncertain write, retires broken connections and answers 503 when the database is unavailable. 22 foreign keys have no leading index; all point to `persons` or other parent rows that are never deleted, and every query using those columns also filters by an indexed application or organisation id, so no index is added now.
- **Reversal.** Remove the middleware in `apps/api/src/main.ts` or the workflow file.

## SEO-001

**13 December 2026 · Owner's launch brief ("SEO and discoverability") · Search indexing is opt-in per deployment**

- **Problem.** The web app had no `robots.txt` or sitemap. Private pages already set `noindex`, but the public pages (`/`, `/help`, `/privacy`) were indexable on every deployment, including staging, which would put staging addresses in search results.
- **Decision.** One image serves staging and production, so the rule is read at request time from `WEB_SEARCH_INDEXING`. Only the exact value `allow` makes the public pages indexable and lists them in the sitemap; anything else answers `Disallow: /`, an empty sitemap and `noindex` on every page. Compose passes it through with an empty default.
- **Alternatives.** Guessing from the host name (brittle across hosts); always indexable (staging leaks into search); never indexable (the owner may want the public pages found).
- **Risks and reversal.** Production stays out of search until an operator sets `allow`. To reverse, remove the variable and the two metadata routes.

## CIR-001

**13 December 2026 · Owner's launch brief ("Do not bypass required checks") · The private IAM console gate retries only a proven network-change abort**

- **Problem.** The `private-iam-console` release gate failed at random on main. The evidence line from run 49071613594 showed Chromium aborting one console request with `net::ERR_NETWORK_CHANGED` while Docker's new bridges were settling, after which the console never redirected to sign-in.
- **Decision.** The smoke waits for a stable host network (same addresses and no tentative IPv6 address for 4 reads, at most 30 s) before it starts Chromium. If the console still stalls, it gets exactly one fresh load, and only when the browser itself reported `ERR_NETWORK_CHANGED` during that load. Every other stall, error or second failure still fails the gate. Retries and settle time are printed in the job log.
- **Alternatives.** Re-running failed jobs by hand (hides the cause and blocks publishing); a general retry of the whole smoke (could hide real regressions); a Chromium switch to ignore network changes (none is documented for Linux).
- **Reversal.** Remove `infra/private-iam/host-network.mjs` and the retry loop in `infra/scripts/private-iam-console-live-smoke.mjs`.

## HRD-001

**13 December 2026 · Owner (decision cards and written yes, 15:24–15:32 UTC) · Host hardening scope and production admin MFA timing**

- **Problem.** Before the first production deploy, the owner was asked to approve host hardening on both hosts (SSH keys only, closing port 11000, origin web traffic only from Cloudflare, swap) and when to require authenticator codes for AccessLobby admins.
- **Decision.** SSH password logins stay. Swap and the port 11000 block are applied. Cloudflare-only origin rules were approved but skipped by their safety check, because 13 hostnames served from the two hosts are not proxied by Cloudflare. Admin authenticator codes on production are set up right after launch; `OPERATOR_MFA_REQUIRED=false` until then, so role grants and the sign-up switch stay unavailable in the console.
- **Alternatives.** Keys-only SSH (owner declined); applying Cloudflare-only rules anyway (would take those sites offline); MFA before launch (delays launch).
- **Risks and reversal.** The origin can still be reached around Cloudflare, so rate limits keyed on `CF-Connecting-IP` can be spoofed by direct requests until the remaining hostnames are proxied or retired; then apply the rules. Swap and the port block can be undone with the private before-copies on each host.

## UI-TOK-001

**13 December 2026 · Claude, from the owner's approval to close the Chameleon UI gaps · One design-token source for every surface**

- **Problem.** The web app, the Keycloak sign-in theme and the emails each kept their own raw colours, which had drifted (two primary blues) and were named by colour rather than role, against Chameleon CT-01.
- **Decision.** `design/tokens.json` is the only place colours, radii, touch size and font stacks are set. A generator writes a CSS file for the web app, one for the sign-in theme and a FreeMarker file for emails, and CI fails if they are stale or a listed text, control or focus pair is below WCAG 2.2 AA in either mode. The owner chose on 13 December 2026 (17:32 UTC, "Keep both of them as is") to keep the web app on `#0d5ae5` and sign-in pages and emails on `#1558d6`; the blue roles carry a `signin` value for that, and contrast is checked for both surfaces. Old variable names stay as aliases to avoid touching every rule.
- **Alternatives.** A JavaScript token build (adds a toolchain to the Keycloak image path); copying values by hand with a drift test (keeps two edit points).
- **Risks and reversal.** Sign-in and email neutrals shift slightly; revert the PR to restore the old values. Peer-app colours are still not applied to sign-in pages (ADR 029 limit).

## HOST-001

**13 December 2026 · Owner (decision card, 16:20 UTC) · Production pilot moves to its own OVH d2-8 server · Amends [GO-001](#go-001)**

- **Problem.** GO-001 put production on the shared business host with POII, Nextcloud, ERPNext and other apps. The owner asked whether one OVHcloud Public Cloud d2-8 instance (4 shared vCPU, 8 GB, 50 GB local disk, about €20.60 a month) running everything through Dokploy should host production instead.
- **Assessment (read-only, [report](https://claude.ai/artifact/Y3JV4YWGCRGG71Tvhi5Fei)).** The worst case fits: the 4480 MiB of caps, 512 MiB for `iam-config` during deploys and about 1 GiB for the OS and Dokploy leave roughly 1.7 GiB (more with the remote-server model, because the panel and its database stay on the shared host) of about 7.6 GiB. Against that, OVH markets the d2 range for test and development. Its cores are shared 2 GHz Haswell, its SLA is 99.95% (99.99% for other ranges), it can only be resized up and d2-8 is already the largest d2, and the 50 GB disk is tight.
- **Decision.** The closed pilot runs on its own d2-8. Dokploy stays on the shared host, and that panel deploys to the d2-8 as a Dokploy remote server, the same way Nextcloud is deployed (owner, 16:28 UTC). The deploy prepared on the shared host is paused and not run. A move to a stronger tier (for example OVH b3-8, VPS-3 or Hetzner CPX32/CCX13) is planned before public sign-up opens.
- **Alternatives.** Staying on the shared host (no extra cost, but identity shares a host and blast radius with other apps). Using b3-8 (recommended in the report, about €45 a month, dedicated cores). Using VPS-3 (cheaper, but shared CPU and a 99.9% SLA).
- **Unchanged.** `compose.dokploy.yaml`, its caps and health checks, the production names, environment values, realm render and runbook steps. The production Dokploy service already created on the shared host stays undeployed until the owner retires it.
- **Conditions from the assessment.** Put the server in a region other than the backup bucket's (GRA). The report recommended installing Dokploy on the d2-8 itself; the owner chose the remote-server model instead, so the shared host's panel holds an SSH key with root-level control of the d2-8, and that panel, its host and its backups must be protected as part of the identity service. Back up the IAM and identity databases at least every 6 hours. Add log rotation and an image prune, because disk is limited to 50 GB. Watch CPU steal and Keycloak startup time.
- **Risks and reversal.** It is a single server on shared older cores, so sign-in bursts and Keycloak restarts are slower. Before public sign-up, or sooner if steal or startup time degrade, move by snapshot rebuild or dump-and-restore plus a DNS change.

## SES-007

**14 December 2026 · Owner "yes" to closing the lost-phone gap · "Sign out other devices" also ends the sessions at the sign-in service · Replaces the private job in [ADR 025](../adr/025-long-sessions-per-app-length-and-step-up.md) decision 10**

- **Problem.** After SES-006 the other device could still open the sign-in service's settings page and edit the name.
- **Decision.** After the API confirms, the website calls `DELETE {issuer}/account/sessions` with the person's own access token. Keycloak ends every other session of that person and keeps the one the token belongs to. Only 204 counts as done. Otherwise the page says sign-in settings may still be open and asks to repeat, which is safe.
- **Why not the private job.** Ending sessions through the Admin REST API needs `manage-users`, which can also change any member's account. The person's own token reaches only their own account. No new service, secret or network path is needed.
- **Correction to SES-006.** It recorded that the website's token could not do this. The local test person lacked the realm's default role. Registered people have it: all accounts on both staging realms, read on 14 December.
- **Depends on.** `accesslobby-web` keeps its access to the `account` client's roles. If that is narrowed, keep `manage-account` for this client, or the page falls back to the honest message.
- **Reversal.** Revert the website. No data or realm setting changes.

## EML-002

**14 December 2026 · Owner asked for the risk to be tested and fixed · A changed email counts only after it is confirmed · Called EML-001 in PR 204 and its commit; renumbered because that name was taken**

- **Problem.** Keycloak's `UPDATE_EMAIL` step was off on both staging realms. A person who edited their email on the account page got it saved at once as unverified. A signed-in app saw `email_verified: false` at its next renewal (15 minutes at most), so an app that requires a verified email, such as Matlao or the WordPress connector, refuses the person. Their next sign-in stopped at "Verify your email" for the new address. With a mistyped address there was no way back, and password reset mail would go to the wrong address too.
- **Decision.** `reconcile-realm.sh` switches `UPDATE_EMAIL` on for every realm, with its own "Force Email Verification", and refuses to finish if the read-back differs. It has no off switch. The account page then shows the email as read-only with an update action, which opens the confirmation flow. The engine also asks for the password again when the sign-in is not recent.
- **Result on local Keycloak 26.8.2.** Until the link is opened the old address stays stored, verified and in every token. After it, the new address is verified and apps keep working.
- **Accepted behaviour.** While a change waits, a new sign-in stops at "Change your email". The person can open the link, send it again, correct the address, or enter the old address, which cancels the change and lets them in. The sign-in text now says so. Apps already signed in continue.
- **Limit.** The old address gets no notice that the email changed. Keycloak can send one through its event emails; that is a separate choice.
- **Alternatives.** Peers dropping their check was already rejected in ADR 028. An AccessLobby form would need an IAM administrator credential.
- **Reversal.** Switch the step off in the realm and revert this change. No data is converted.

## SCO-001

**14 December 2026 · Found while building SES-007 · Connected apps get tokens limited to signing people in**

- **Decision.** Every client that signs people in has "full scope" off, except `accesslobby-web` and the engine's own clients. `provision-app.ts` registers new apps that way and refuses a client that reads back otherwise. `reconcile-realm.sh` changes existing apps at each `iam-config` run and fails if one stays wide.
- **Why.** Least privilege. An app needs to know who signed in and to call AccessLobby's API. It does not need roles that belong to other clients.
- **Effect for apps.** The access token's `aud` is now only `accesslobby-api`, written as a plain string instead of a list, and `resource_access` is absent. ID tokens, names, emails, `sid`, `auth_time` and renewal are unchanged. Existing sign-ins continue and get the limited token at their next renewal, 15 minutes at most.
- **Kept wide.** `accesslobby-web` needs its access for "Sign out other devices" ([SES-007](#ses-007)). Service-only clients are left alone because their own roles may depend on it.
- **Reversal.** Set `fullScopeAllowed` back on the client and revert both files; the next `iam-config` run would otherwise limit it again.

## PRD-001

**13 December 2026 UTC · Accepted · Owner**

- **Problem.** Production was prepared on a shared host; the owner chose its own server ([HOST-001](#host-001)). This records how it is deployed.
- **Options.** (a) the shared host, (b) a new server with its own Dokploy, (c) a new server added to the existing production Dokploy as a remote server.
- **Decision.** (c). Dokploy stays where it is and deploys to the new server, as already done for Nextcloud. Dokploy cannot move a service between servers, so a new compose service was created; the shared-host service stays undeployed and is not deleted without the owner's yes.
- **Rationale.** Isolation of production resources without operating a second control plane.
- **Impact.** A separate registry entry scoped to the new server; a host firewall that admits web traffic only from Cloudflare; backups to an environment-specific off-host prefix.
- **Risks and reversal.** Certificates and reachability depend on the names staying Proxied. Reverse by disabling the firewall unit, or by redeploying the prepared shared-host service after a fresh backup and DNS change, with the owner's yes.

## LNT-001

**13 December 2026 · Owner approved the launch follow-ups ("yes", project thread) · ESLint outside the pnpm workspace, with named exceptions**

- **Problem.** The API and web app had no linter: `lint` only ran `tsc --noEmit` (launch review A25). `pnpm-lock.yaml` and `apps/api/package.json` cannot change, because the production migration rehearsal compares them byte for byte with the previous release.
- **Decision.** ESLint 9.39.5 lives in `infra/lint/` with its own exact npm lock. That keeps it outside the pnpm workspace, as was already done for axe-core. `npm ci --prefix infra/lint && npm run --prefix infra/lint lint` runs in CI's `verify` job with `--max-warnings 0`. Rules: `@eslint/js` and `typescript-eslint` recommended on the API; `eslint-config-next/core-web-vitals` (Next 16.4.6) and `typescript-eslint` recommended on the web app. Named exceptions: `no-control-regex` off in the API (input checks reject control characters on purpose); `no-explicit-any` off only for the Nest controller (`src/main.ts`) and tests; the four React Compiler rules (`error-boundaries`, `purity`, `refs`, `set-state-in-effect`) off, because the app does not use the compiler and they flag deliberate patterns. Rules of hooks and exhaustive deps stay on. `react/no-children-prop` is off in web tests. ESLint stays on 9 because Next's config and its React, import and a11y plugins support ESLint only up to 9; ESLint 9 is marked out of support upstream, so move to 10 when they do.
- **Alternatives.** Adding ESLint to the workspace (breaks the rehearsal until the previous-release pin moves); type-aware rules (slower, and many findings at the Nest boundary).
- **Reversal.** Remove `infra/lint/` and the CI step.

## SUP-001

**13 December 2026 · Owner request and decision card (19:00 UTC) · Each app's sign-up can be opened and closed · [ADR 033](../adr/033-app-sign-up-open-or-closed.md)**

- **Problem.** The owner asked that each app's admin open and close sign-up for their app, and that AccessLobby admins and operators do it for AccessLobby and for every app, with everything open by default. Before this, only AccessLobby-wide sign-up could be closed (ADR 031), and only by platform owners and admins.
- **Decision.** A per-app switch (`applications.signup_open`, default open) separate from admission and visibility. Closed means no new person joins: the sign-in gateway refuses new accounts started from that app's `client_id`, and app entry refuses people who have never entered (`application_signup_closed`). Members (`application_members`, recorded on first entry and backfilled from recorded sessions and grants) and current grant holders still enter. The app owner switches it without step-up; platform owners, platform admins and application operators switch it for any app with step-up and a reference. On the owner's card choice, the same three roles now also change AccessLobby's own sign-up (ADR 031 matrix updated). Identity operators, reviewers and support readers cannot.
- **Alternatives.** Reusing `grant_required` to mean closed (would lock out every existing member who has no grant); a Keycloak realm or client setting per app (needs IAM credentials in the API, ADR 015); letting every operator role switch sign-up (the owner chose the narrower set).
- **Risks and reversal.** An app that never calls `/v1/application-entry` or the receipt check is only stopped at account creation. People who used an app before migration 025 without a recorded session or grant are not members yet. Reverse by deploying the previous API image (columns are then ignored, every app behaves as open) and the previous gateway configuration.

## API-001

**14 December 2026 UTC · Accepted · Owner ("yes", project thread) · The identity API stays REST only**

- **Problem.** The owner asked whether AccessLobby should offer REST, GraphQL or both.
- **Options.** (a) REST only, (b) GraphQL only, (c) both.
- **Decision.** (a). Every API answer is a versioned `contract`, request budgets are classified by method and route ([request budgets](../runbooks/request-budgets.md)), and consumers (Matlao, POII, Enben, WordPress) use only OIDC, `GET /v1/me` and the peer-session endpoints. A code check found no GraphQL dependency or need. If a page later makes too many calls, the fix is one combined REST endpoint for that page.
- **Rationale.** A small, security-focused sign-in API. GraphQL would add a second attack surface, defeat route-based budgets and per-route authority checks, and serve no current consumer.
- **Impact.** The web app keeps calling the API server-side through `identityApi`. The same change removed a duplicate `/v1/admin/access` call from every operator page and loads independent reads together on the app request and operator sign-up pages. Candidate combined endpoints, not built: `GET /v1/applications/{id}/overview` (app, progress, sign-up) and organization name and role carried on the members and invitations answers.
- **Risks and reversal.** None to undo. Revisit only if an external consumer needs flexible queries that per-page REST endpoints cannot serve.

## DAT-001

**17 December 2026 UTC · Accepted · Owner (decision card, project thread, 21:04 UTC) · Download my data is self-service; account deletion is a request an operator completes**

- **Problem.** Real users had no way to get a copy of their AccessLobby data or to delete their AccessLobby account: the identity page said "Not available yet" for both.
- **Options for deletion.** (a) The person requests deletion in their account; the request appears in the operator console and an operator completes it within 30 days using a runbook. (b) Fully automatic deletion, which needs a sign-in service admin key in the API. (c) Keep deletion off and point to support.
- **Decision.** (a) for deletion. "Download my data" is self-service now: `GET /v1/account/export` (contract `accesslobby.account-export.v0.1`, `expensive-export` budget, first-party browser session only) behind `/identity/export`.
- **Rationale.** Meets the need for a deletion route without giving the API a sign-in service admin key (consistent with the 13 December choice in [CON-001](#con-001) and ADR 032), and lets an operator handle organizations and apps the person owns. The export reads only AccessLobby's own tables; name, email and credentials stay in the sign-in service, where the person already sees them.
- **Impact.** The export never includes session IDs, receipt hashes, tokens or other people's IDs. It does include the person's own sign-in provider subject. Deletion: migration `027_account_deletion_requests`, `/v1/account/deletion-request` (request, cancel) and `/v1/admin/deletion-requests` (queue, decision); completing suspends the person and ends their sessions in one transaction; the operator then deletes the sign-in account per the [account deletion runbook](../runbooks/account-deletion.md). The person ID, request record and history stay (no name or email). Keycloak `delete_account` stays off.
- **Risks and reversal.** An export list longer than 1000 rows is cut, with `truncated: true`. Revisit (b) only if deletion volume makes operator handling impractical.

## TSS-001

**18 December 2026 UTC · Part 1 implemented, part 2 proposed · Owner request (project thread, with reference screenshots) · Remind people to turn on two-step sign-in · [ADR 035](../adr/035-two-step-sign-in-reminder.md)**

- **Problem.** Two-step sign-in is only reachable in the sign-in service's console, and nothing tells a person it is off. The owner asked for a reminder after signing in to AccessLobby directly, and for connected apps to show a similar one.
- **Decision.** (1) The website checks the person's own credential list with their own token at each sign-in (as SES-007 does), and shows a modal reminder with "Set up authenticator app" (`kc_action=CONFIGURE_TOTP`) and "Remind me later" (7 days, per browser). Only a clear "off" shows it. `/two-step` is a stable page apps may link to. (2) Proposed: connected apps learn it from the standard `amr` claim (`pwd` without `otp`) and show their own reminder linking to `/two-step`.
- **Alternatives.** An administrator key in the API (owner option A rules it out); account-API access for apps (undoes SCO-001); an API field filled from website visits (wrong for app-only people); a required action (the owner asked for "remind me later").
- **Risks and reversal.** One extra sign-in-service call per website sign-in, 3-second limit, failure shows nothing. Part 2 changes the browser flow's references and must be verified on the engine (existing sign-ins, privileged MFA, PR 162) before apps rely on it. Reverse part 1 with the previous web image.
- **Update, 18 December 2026 22:30 UTC.** Part 2 built after the owner's "complete and merge and deploy" (22:10 UTC). Engine check on Keycloak 26.8.2: `amr` is `["pwd"]` or `["pwd","otp"]` and survives entering another app through an existing sign-in; the step references need a maximum age (30 days used) or the claim comes out empty. Reverse by removing the scope from the apps and the two step configs (the flow itself is unchanged).
- **Update, 18 December 2026 23:50 UTC.** With optional sign-in methods (SIM-001) a security key or a recovery code is also a second step: the website counts them as "on", the reminder gains "Use a different method" (the Security page), and the security-key step carries `hwk` and the recovery-code step `otp`. Apps treat anything but `["pwd"]` as "show nothing", so the new value needs no change on their side.
- **Update, 19 December 2026 UTC.** Reminder redesigned after the owner found "Use a different method" left the dialog open over a scrolled page. Every choice now leaves the dialog; the headline greets the person by first name (from the verified ID token, kept in the same HttpOnly cookie); copy and layout follow Facebook's 2FA notification study (USENIX Security 2021); the Security page leads with the next step (turn on, then recovery codes); "Add security key" (`webauthn-register`) is offered and the engine page names it correctly. See ADR 035.
- **Update, 31 December 2026 UTC.** A connected app's staff test showed that linking to `/two-step` splits set-up into a new tab, a second sign-in and a reminder that stays until the next sign-in. Apps are now told to start set-up from their own sign-in request with `kc_action=CONFIGURE_TOTP` (or `webauthn-register`) in the same tab, and to hide their reminder on `kc_action_status=success` returned to their own callback; `/two-step` is only a fallback. Checked on Keycloak 26.8.2 with the repository realm and theme; no code or realm change. Peer guide section 16, ADR 035.

## SIM-001

**18 December 2026 UTC · Implemented in source · Owner decision of 12 December 2026 ("should be implemented but optional for now; only for users who want it") and the owner's 22:10 UTC "complete and merge and deploy" · Optional two-step sign-in methods and passkeys**

- **Problem.** People could add an authenticator app only in the sign-in service's own console, and had no passkeys, security keys or recovery codes.
- **Decision.** Bring draft PR 162 onto main: an owned `accesslobby-browser` flow (password or passkey on one form, then a second step only for people who configured one: authenticator app, security key or recovery code), and a Sign-in methods section on `/security` that reads the person's own credential list with their own token and opens finite `kc_action` links. Nobody is made to enrol. The built-in `browser` flow is never edited.
- **Alternatives.** Keep the stock console (unbranded, no passkeys); edit the built-in flow (breaks rollback); an administrator key in the API (owner option A rules it out).
- **Risks and reversal.** Every person's sign-in flow changes on the next IAM deploy. `IAM_OPTIONAL_SIGN_IN_METHODS=false` and a redeploy return to the built-in flow with passkeys off. If the privileged MFA helper was applied, re-plan it (see `docs/runbooks/privileged-mfa.md`). Runbook: `docs/runbooks/optional-sign-in-methods.md`.

## SIGNIN-001

**19 December 2026 UTC · Implemented in source · Owner request ("analyze this properly and refine this UI"; the code step "should just be only the auth code field"; scope "all AccessLobby and peer apps auth pages") · One hierarchy on every sign-in page**

- **Problem.** Branded sign-in pages repeated the app name three times, showed a note meant only for unverified accounts to everyone, and later steps repeated the username as a read-only field, which read as a second thing to fill in.
- **Decision.** Shared theme only, no per-app code: the logo (or, without one, the name) leads, the AccessLobby line stays (Chameleon §28: the real sign-in provider stays obvious), one heading in the card. Later steps name the person in a line with "Not you?" that restarts sign-in. Secondary actions share one rounded style. The owner-approved remember-me wording (SES-004) is unchanged, so it sits on its own line instead of beside the reset link.
- **Alternatives.** Override `login.ftl` and `field.ftl` to put the reset link beside the Password label (more upstream files to track); shortening the remember-me label (changes an owner-approved text).
- **Risks and reversal.** Template and stylesheet only; revert the PR. `#kc-attempted-username` keeps its ID (now the name in the line) for tests that read it.

## MEM-001

**21 December 2026 UTC · Implemented in source · Owner request ("lets work on these", 21 December 18:59 UTC, on the audit finding that memberships are reused on rejoin) · Keep the earlier membership term when a person rejoins**

- **Problem.** `organization_memberships` had one row per organization and person. Accepting a later invitation reopened that row and overwrote its role, start and end, so the earlier term disappeared from the record (only `organization_events` kept a trace). Audit EX05.
- **Decision.** Migration `029_membership_terms`, expand-only: `organization_memberships` keeps one current row per organization and person (unchanged, so the previous release keeps working). A trigger copies a left or removed row into the new append-only `organization_membership_terms` table at the moment it is made active again, so the earlier term keeps its own role, start and end whichever release wrote the change. The person's own data export lists the current row and every archived term. The runtime role cannot delete terms.
- **Alternatives.** One row per term with a new primary key (first attempt): it changed the previous release's primary key and broke the production migration rehearsal's expand-only check and rollback; relying on `organization_events` alone (the audit's finding stands).
- **Risks and reversal.** Additive only; the previous API image runs on the new schema (rehearsal passes). Remove the trigger to stop archiving; archived rows stay.

## IAM-PATCH-001

**21 December 2026 UTC · Implemented in source · Owner request ("work on this" on the unpatched production sign-in engine) · Keycloak 26.8.4 and PAR switched off**

- **Problem.** Production and staging run Keycloak 26.8.2-4. 26.8.3 and 26.8.4 fix 55 CVEs between them; the PAR endpoint (CVE-2026-112206) was reachable through the gateway without sign-in.
- **Decision.** Move the official image to 26.8.4-0 (newest patch, includes 26.8.3) rather than stopping at 26.8.3 as first planned. Disable the `par` feature at build time and refuse its path at the gateway, since no AccessLobby client uses PAR (none in the realm template, reconciler or apps). Live operator tools accept 26.8.2 and 26.8.4 during the move.
- **Alternatives.** 26.8.3 only (leaves the 26.8.4 CVEs, including a required-action bypass); gateway block alone (the engine would still advertise PAR in discovery); the owned source build (retained, not the default path).
- **Risks and reversal.** Keycloak migrates its database on first start, so reversal is the previous IAM image plus restore of the pre-install IAM database backup. A client that wants PAR would need the feature back on and the gateway rule removed.

## IAM-PATCH-002

**22 December 2026 UTC · Implemented in source · Security patch under [GOV-001](#gov-001) · The Keycloak image leaves out NSS and SQLite**

- **Problem.** Red Hat published CVE-2026-149235 (HIGH, remote crash of programs that use NSS) on 21 December. No fixed package or rebuilt official Keycloak image exists, so the image audit refused every pull request.
- **Evidence.** In the pinned base only Java's package names NSS, and only NSS uses SQLite. Outside FIPS mode Java opens NSS once at startup to ask whether FIPS is on, and reads `/proc/sys/crypto/fips_enabled` itself when NSS is missing. It never uses NSS for connections.
- **Decision.** A pinned Red Hat UBI build stage works out the files of seven packages (`nspr`, `nss`, `nss-softokn`, `nss-softokn-freebl`, `nss-sysinit`, `nss-util` and `sqlite-libs`), refuses if anything but Java needs them, and updates the package list. The final image deletes the files. The image audit also checks that the libraries are absent. Keycloak itself is still the unmodified official release. The SQLite exceptions and the lapsed glibc exceptions are dropped; two remain.
- **Alternatives.** A dated exception (leaves the flawed code in place and needs the owner); the owned source build (Keycloak, not the operating system packages, and more upkeep).
- **Risks and reversal.** Java in this image cannot run in FIPS mode, so a host with FIPS switched on would stop Keycloak starting. Go back by removing the `packages` stage and the final deletion step once an official image ships fixed packages.

## PG-001

**21 December 2026 UTC · Implemented in source · PostgreSQL is pinned by digest and named in one place**

- **Problem.** PostgreSQL 17.11 was named by a movable tag, and its version was repeated in about 50 exact checks, so each security update was a wide manual edit.
- **Decision.** `compose.dokploy.yaml` holds the one digest-pinned reference. Code reads it; a test keeps the literal copies (workflows, other Compose files, a fixture) equal. Operator tools accept the previous release only while environments move.
- **Alternatives.** Keep exact literals everywhere (every patch touches 25 files); accept any 17.x (loses the exact-engine evidence).
- **Risks and reversal.** Restarting the databases interrupts sign-in briefly during the deploy. Reverse with the previous image on the same data volume; a minor release needs no data conversion.

## ACT-001

**17 December 2026 UTC · Accepted · Owner (project thread) · Apps are activated from the operator console · [ADR 034](../adr/034-activation-from-the-operator-console.md)**

- **Problem.** Queued activation jobs only ran when someone with server access started the private runner with a Keycloak admin session. The DonLoft staging job waited for that. The owner asked that activation complete from the console with no operator server access.
- **Options.** (a) Keycloak admin password in the API's environment; (b) a private always-on worker with its own narrow service account; (c) keep the manual runner.
- **Decision.** (b). A private `activation-worker` service (API image, no port, internal network plus its own DNS egress bridge) runs queued jobs through the unchanged reviewed worker and provisioner. It signs in with the `accesslobby-activation-worker` service account that `iam-config` creates from `ACTIVATION_WORKER_CLIENT_SECRET`, with exactly four realm-management roles and two-minute tokens. Operators see its state and turn it on (step-up) or off on `/admin/activations`. Six jobs an hour by default; every run is audited.
- **Rationale.** Keeps IAM power out of the internet-facing API (ADR 016) and out of the API's environment, while removing the server step.
- **Risks and reversal.** A standing credential with realm-wide client and realm-setting powers in the AccessLobby realm. Turn off in the console, unset the secret and redeploy, or deploy the previous release.

## STG-CD-001

**21 December 2026 UTC · Accepted · Owner ("keep building, merging and deploying everything … nothing should be switched off", project thread, 19:32 UTC) · Staging installs every published main commit by itself**

- **Problem.** The install step was switched off, so people installed staging by hand. It could not simply be switched on: it needed a private runner that a public repository's default runner group settings refuse, and a hand-refreshed approval for every change beyond stylesheets.
- **Decision.** A GitHub-hosted job in the protected `accesslobby-staging` environment (main only) backs up both databases off-host, pins the audited digests and source tag through Dokploy's API, deploys, and runs the public checks. Staging only. This replaces the per-release private qualification for staging; CI's migration rehearsal, engine tests and image audit are the qualification.
- **Alternatives.** Open the private runner group to a public repository (a runner on the shared host is a larger risk than an API call); Dokploy's own auto-deploy (would build from a push before images are audited).
- **Risks and reversal.** Sign-in on staging restarts at every merge. A bad release reaches staging without a person looking; that is its purpose. Set `ACCESSLOBBY_STAGING_CD_ENABLED=false` to pause. Production is unchanged and still needs the owner's yes.

## SEC-004

**21 December 2026 UTC · Accepted · Owner (same request); completes [SEC-002](#sec-002) · The API always uses the least-privilege database role, with a password nobody handles**

- **Problem.** SEC-002 was built but off everywhere, because someone had to generate a password and store three settings per deployment.
- **Decision.** The migration job makes the password itself, keeps it across deploys, and writes the role's connection to a volume that only it (write) and the API (read-only) mount. The API reads `DATABASE_URL_FILE` and no longer receives the owner's password at all. Command-line tools run inside the API container use the same file, except the pinned activation worker and provisioner: their reviewed sources stay byte-identical and the private runner gives them their own connection.
- **Alternatives.** Ask the owner for the three values per deployment (a secret to copy, and off until done); a fixed default password (not a secret).
- **Risks and reversal.** `compose.dokploy.yaml` and the API image must come from the same release: an older image does not read the file. Rolling back means the older commit as well as its digests. Emergency only: `API_DATABASE_URL` overrides the file.

## MFA-001

**21 December 2026 UTC · Accepted · Owner (same request; authenticator codes for operators approved earlier) · Each deploy gives the website the sign-in steps that operator MFA needs**

- **Problem.** `OPERATOR_MFA_REQUIRED` only made the API refuse operators without level 2. Nothing in the deployed realm could grant level 2, so switching it on would have locked every operator out, and governance actions (ADR 031), which always need level 2, could not be used at all. The separate helper (`privileged_mfa.py`) needs a private host session per deployment.
- **Decision.** With the switch on, `reconcile-realm.sh` builds the owned `accesslobby-step-up` flow and binds it to the `accesslobby-web` client only; with it off, it removes the binding. Compose gives the API and `iam-config` the same variable. Level 1 is the ordinary sign-in. Level 2 is a second step done in that request (authenticator code, security key or recovery code), never remembered; an operator with none sets up an authenticator app. One done moments earlier in the same sign-in counts.
- **Consequence for everyone.** The engine now protects second steps with the same levels: removing one, or adding another, on the website asks for an existing one first. Without this, an open operator session could swap the authenticator and pass. A recovery code satisfies it, so a lost phone does not block recovery; someone with neither needs an operator.
- **Any kind of second step (22 December 2026, owner: admins "should be able and allowed to use multiple options and types").** A passkey now also gives level 2, because it checks the person's fingerprint, face or screen lock (user verification is required). The console offers the authenticator app, security key and passkey on the first visit instead of the app only, and people may keep several. This was added before any deployment turned the switch on, because a bound flow with a different shape is refused.
- **Alternatives.** Run the private helper by hand per deployment (stays off); authenticator codes only at level 2 (people who lost a phone could not remove it, found by the sign-in smoke); a separate operator client (the swap stays possible through the website client).
- **Risks and reversal.** Set the variable to `false` and redeploy: the website returns to the realm flow and nobody's credentials change. A bound flow that differs from the reviewed shape stops the deploy instead of being rewritten.

## ALR-001

**21 December 2026 UTC · Implemented in source · Owner request ("do everything that do not need me") · Alerts for errors, failed sign-ins and a broken sign-in journey · [ADR 036](../adr/036-error-and-sign-in-alerts.md)**

- **Decision.** The API and website publish a coarse alarm state; the existing uptime workflow fails on it and GitHub sends the email. A second workflow signs in to staging and production. GitHub runs both only about five times a day in practice, so an ended alarm stays visible for 12 hours.
- **Alternatives.** Installing `monitor.py` on each host (needs host access and mail secrets); a hosted error tracker (new data processor).
- **Risks and reversal.** Counts are in memory and restart with a container. Revert the change; older releases are reported as "no alarm state", not as failures.

## REL-001

**21 December 2026 UTC · Implemented in source · Owner request ("do everything that do not need me", failed releases) · Only the newest main commit publishes**

- **Problem.** Two merges close together made the older commit's publish run fail after about six minutes, and a pull request with a pending image exception merged green but could not be published.
- **Decision.** The publishing jobs run only when the commit CI tested is still main's tip (`workflow_run.head_sha == github.sha`); otherwise the run is skipped. CI refuses pending image exceptions, so approval comes before the merge.
- **Alternatives.** Accept a publisher run filed under a different commit (weakens the identity binding the audit exists for); keep one merge per publish run by hand (people forget, and it slows merging).
- **Risks and reversal.** If the newer commit's CI fails, the older one has no audited images until main is fixed; staging never installed such commits anyway, because promotion takes only main's tip. Revert the two conditions to go back.

## DEP-001

**21 December 2026 UTC · Implemented in source · Packages may move independently of the rehearsal's previous release**

- **Problem.** Two release rehearsals required `pnpm-lock.yaml` to equal release `8f63578`, so no package, including security fixes, could be updated. ESLint and axe-core were kept outside the workspace for the same reason ([LNT-001](#lnt-001)).
- **Decision.** The rehearsals install the previous release's own locked packages, without install scripts, inside their owned temporary directory.
- **Alternatives.** Move the previous release forward on every update (changes what the rehearsal proves); drop the check (loses rollback evidence).
- **Risks and reversal.** The rehearsals need the npm registry and take about 30 seconds longer. ESLint stays in `infra/lint`; moving it back is optional.

## ACT-002

**21 December 2026 UTC · Accepted · Owner ("Everything that is already switched off should be turned on now") · The activation worker is on by default, with a secret nobody handles; amends [ACT-001](#act-001)**

- **Problem.** The worker shipped off until someone generated a secret and stored it in Dokploy for each deployment. It also connected to the database as its owner.
- **Decision.** The migration job makes the secret once on a volume that only it (write), `iam-config` and the worker (read-only) mount, so `iam-config` now waits for `migrate`. The worker uses the API's least-privilege database role ([SEC-004](#sec-004)). The console switch, hourly limit, role check and audit trail are unchanged.
- **Alternatives.** A secret per deployment in Dokploy (off until someone acts; readable by every Dokploy user).
- **Risks and reversal.** A failed migration now also stops the sign-in settings from being reconciled. *Corrected 26 December 2026:* this line said that the previous containers keep running. They do not; see [when the migration fails](../runbooks/staging-auto-promotion.md#when-the-migration-fails). `ACTIVATION_WORKER_ENABLED=false` and a redeploy remove the secret and switch the account off; switching back on makes a new one.

## SIGNUP-001

**22 December 2026 UTC · Accepted · From the owner's request to address the 17 December sign-up audit · Sign-up wording is worked out from every rule that decides entry; clarifies [ADR 033](../adr/033-app-sign-up-open-or-closed.md)**

- **Problem.** Screens described the sign-up switch alone. On an app that needs entry grants they promised entry to people who would be refused, and said "nobody new" about people a grant admits.
- **Decision.** One function describes who can enter from the app's status, entry policy, sign-up switch and the AccessLobby switch. The confirmation shows the result of the change in the same words. For a grant-required app the grant is always named first. The app list tells a person their own reason (`membersOnly`, `grantEnded`).
- **Alternatives.** Change the behaviour so the old words became true (would break the owner's own invitations); keep the detail only in the expandable explanation (people decide from the status and the confirmation).
- **Risks and reversal.** The two API fields are optional and additive, so an older website ignores them. Who to ask for a grant is a separate change. Revert the PR to go back.

## XQG-001

**22 December 2026 UTC · Implemented in source · Owner decision D7 on the ownership review (22 December 01:27 UTC: "Yes, as soon as possible") · AccessLobby keeps its own experience audit and a quality gate on every pull request**

- **Problem.** Known experience gaps, such as a restricted app card that names no route to access, lived in reports outside the repository. The PR template asked about security and evidence but never about people or accessibility.
- **Decision.** [One audit log](../ui/EXPERIENCE-AUDIT.md) with stable `EA-` IDs, severities S1 to S4 and states. Every PR says whether people will notice it; if so it answers ten checks as Verified, Failed, Unknown or N/A. Failed and Unknown must cite a live finding, and an open S1 blocks. The `quality-gate` CI job enforces this, and the existing required `verify` check waits for it, so no ruleset change is needed.
- **Scope.** The owner adopted the experience audit and quality gate for AccessLobby. Other products adopt through their own record. [XQG-002](#xqg-002) adopts the rest of the standard.
- **Alternatives.** A separate workflow on description edits (not a required check without a ruleset change); checkboxes (can be ticked without saying anything).
- **Risks and reversal.** CI proves the answers are complete, not true, and does not re-check a description edited after it passed. Remove `quality-gate` from `merge-gate` to switch it off.

## XQG-002

**22 December 2026 UTC · Implemented in source · Owner decision (22 December 01:36 UTC, "Yes accept all of it", and 01:37 UTC, "accept them all") · AccessLobby adopts the whole Chameleon Experience Standard and its screen rules**

- **Problem.** XQG-001 covered the audit log and a pull request check. The look, words and behaviour rules were spread over the UI pack, and nothing said which parts of the standard had been proven.
- **Decision.** Three maintained records: one versioned [design reference](../ui/DESIGN-REFERENCE.md) that also holds the screen rules, the [experience audit](../ui/EXPERIENCE-AUDIT.md), and one [completion review](../ui/COMPLETION-REVIEW.md) with questions Q01 to Q10 covering all 20 pillars and 34 requirements. An untested check is `Unknown`. Each handoff names its success event and is tested on both sides.
- **Changes to XQG-001.** The pull request table now uses Q01 to Q10 of the standard and a `Handoff` row. The earlier ten checks became hints for those rows. A table with the old IDs no longer passes; copy the new one.
- **Scope.** AccessLobby only. Adoption is not acceptance: the baseline is not complete, and only the owner can accept an S2.
- **Alternatives.** Keeping two sets of ten questions (confusing); testing all 34 requirements in every pull request (the standard advises against it).
- **Risks and reversal.** The baseline goes stale if pull requests do not update it. Restore the earlier table and test to return to XQG-001.

## GOV-001

**22 December 2026 UTC · Accepted · Owner (answer D1 to the 21 December ownership review) · Who decides what: threads build, merge and install on staging alone; production and owner matters wait for the owner**

- **Problem.** Work stalled between owner visits, and the rules for what an agent may do alone were spread across chats and project notes.
- **Decision.** Agents may build, merge green pull requests and let staging install them for code, tests, docs, UI copy within approved designs, dependency and security patches, add-only migrations (after the CI migration rehearsal) and realm or sign-in flow changes. The owner decides, before merge, migrations that drop, rename or rewrite data. The owner approves every production install (one approval may cover several merges; the agent prepares the release note and rollback plan), and alone handles secrets, accounts, admin roles, DNS, Cloudflare, servers and costs; legal text, privacy choices and deleting a person's data; product direction, pricing and onboarding a peer app to production. Changes to `AGENTS.md`, the memory protocol or Chameleon rules are proposed, then the owner decides.
- **Alternatives.** The owner approves each merge (work stops while the owner is away); agents install production too (rejected: production stays behind the owner's approval).
- **Risks and reversal.** A bad merge reaches staging without a person looking; CI, the staging install checks and the merge queue ([DEL-001](#del-001)) are the guard. The owner can narrow any row at any time.

## DEL-001

**22 December 2026 UTC · Accepted · Owner (answer D4 to the 21 December ownership review) · A merge queue and a strict ruleset protect main**

- **Problem.** Several agents merge in parallel. A pull request was tested against an older main, so two green changes could combine into a red main, and merges were spaced by hand.
- **Decision.** The `Protect main` ruleset requires the merge queue (squash; up to three queued changes tested together, merged one by one) and branches that are up to date with main. CI also runs on `merge_group`, so the required checks `verify` and `iam-smoke` report on the exact result that will land. Publishing still runs only for pushes to main, so queue runs never publish. Agents join the queue by turning on auto-merge for a green pull request.
- **Alternatives.** Keep merging by hand with coordinator spacing (slow, still untested combinations); strict ruleset alone (every agent must update and rerun about 20 minutes of CI after each merge).
- **Risks and reversal.** A stuck or failing queue run holds later changes; the failing change is removed from the queue and the rest continue. Remove the merge-queue rule from the ruleset to return to direct merges; the `merge_group` trigger is harmless without it.

## MEM-002

**22 December 2026 UTC · Accepted · Owner (answer D5 to the 21 December ownership review) · Current state in one short STATUS.md, evidence in pull requests; supersedes the reading and update rules of [M-001](#m-001) and [H-003](#h-003)**

- **Problem.** Every session had to read about 380 KB (tracker 68 KB, this log 92 KB, `CURRENT-WORK.md` 220 KB) before starting, and every pull request added to the same top entries of `CURRENT-WORK.md` and the tracker, so parallel pull requests conflicted on nearly every merge. The tracker's state table had fallen days behind (it still named `94baac1` on new staging on 22 December).
- **Decision.** `docs/handoff/STATUS.md` holds current state only (what runs where, work in progress, what waits on the owner, the next action), under 200 lines, rows replaced rather than appended. Each pull request description carries its own evidence. This log stays append-only. `CURRENT-WORK.md` and `IMPLEMENTATION_STATUS.md` are frozen as archives with a banner; their content is unchanged. Agents read `AGENTS.md` and `STATUS.md` before work and search this log by area.
- **What survives.** One shared memory for every tool, no tool-specific records, evidence levels kept distinct, owner decisions logged before they are acted on, and a handoff is incomplete until the repository reflects it.
- **Alternatives.** Keep the three-file read (slow starts and constant conflicts); split `CURRENT-WORK.md` by month (still a shared file every pull request edits).
- **Risks and reversal.** Evidence now spreads across pull requests; `STATUS.md` links the ones that matter for current state. `infra/scripts/test_project_memory.py` enforces the size limit and the archive banners. To reverse, restore the previous `AGENTS.md` and test and resume the archives.

## REL-002

**22 December 2026 UTC · Implemented in source · Owner request (audit item EX01) · Every staging run ends with a report of what it proves**

- **Problem.** A green `Promote audited staging application` run could mean only that a build was ready: run 50518306905 passed with the install skipped.
- **Decision.** A last job runs `infra/operations/release_report.py`. It keeps built, pinned, installed, running, signed in and connected-app action apart and gives one verdict. `verified` needs matching evidence for all of them; a missing, older or different-release receipt never counts. After each install a read-only step compares the running containers' image digests with the release. The report observes only: it neither fails the run nor authorizes anything.
- **Qualification.** The private comparison is shown but not required, because [STG-CD-001](#stg-cd-001) replaced it for staging. One about another release, or a failed one, blocks `verified`.
- **Alternatives.** Fail the run until a sign-in is proven (every release would be red until test accounts exist, and real failures would be missed); trust the pins saved in Dokploy (they say what should run, not what does).
- **Risks and reversal.** Reading containers uses Dokploy's `docker.getConfig`; if the key may not read it, the report says `running_unconfirmed` and the install is unaffected. Remove the `report` job and the read step to go back.

## DEL-002

**22 December 2026 UTC · Accepted · Coordinator request, agreed with the staging-install owner; follows [DEL-001](#del-001) under [GOV-001](#gov-001) · Queued merges wait until main's newest commit is released to staging**

- **Problem.** Publishing and staging promotion take only main's tip ([REL-001](#rel-001), [STG-CD-001](#stg-cd-001)). With the merge queue, merges can land less than one CI, publish and install cycle apart, so each release is superseded before it installs, and staging only updates when merging pauses. Until now the coordinator spaced merges by hand.
- **Decision.** CI job `release-slot` runs only on `merge_group` and is required through `verify`. It waits until the entry is built on main's current tip (its base contains main), then until that commit's push CI, `Publish immutable images` and `Promote audited staging application` have finished with any result. A failed or cancelled run ends the wait, so the pull request that fixes a broken main still gets in. A skipped run counts as not started: when two commits' CI finish close together, GitHub files both triggered runs under main's tip and skips the first as superseded (seen for `6d5046e` on 22 December). A run that has not started five minutes after the previous step finished is treated as not triggered. The job's own 100-minute limit passes with a warning. With automatic staging installs off, the wait ends after publishing. The job has a read-only token (`actions: read`, `contents: read`), checks out only `infra/scripts/release_slot.py` and retries GitHub API errors. The `Protect main` queue builds up to three entries, merges up to three together and allows 180 minutes for checks, since that limit also counts time spent waiting for runners.
- **Grouping.** Entries that waited on the same tip merge as one push or close together. Only the newest of them publishes and installs; entries built after it wait for that install. What is lost: the earlier pull requests of a wave are never installed on their own, so a staging failure after a wave is traced by reading its two or three changes, not by install history.
- **Pace.** One wave per full cycle, which took 45 to 70 minutes on 22 December (CI, publish and promotion, including the wait for runners), with up to three pull requests per wave.
- **Alternatives.** Publish every commit on push and let promotion install older-than-tip commits (keeps installing during a busy queue, but changes the publisher identity binding, promotion checks and the installer's main-tip rule); one pull request per wave (every merge installed alone, about a third of the pace); spacing merges by hand.
- **Risks and reversal.** The waiting job holds one runner per building entry. To undo it, remove the `release-slot` job and its `needs` entry, then set the queue back to merging one entry and a 60-minute limit.

## DEP-002

**21 December 2026 UTC · Implemented in source · Dependabot proposes updates; only green patch groups merge without a person**

- **Problem.** Nothing proposed updates, so Keycloak, PostgreSQL and Next.js fell behind their security releases.
- **Decision.** Dependabot, weekly and grouped, with a cooldown. A daily scheduled Claude task merges a patch group only under the conditions in the [runbook](../runbooks/dependency-updates.md). Production installs keep their separate approval.
- **Alternatives.** Renovate can also edit the workflow copies of an image, but needs a new third-party app with write access. An auto-merge workflow using `GITHUB_TOKEN` starts no CI or publish run on main.
- **Risks and reversal.** Patch releases can still break things; the full CI suite and staging come first. Delete `.github/dependabot.yml` and stop the scheduled task to reverse.

## How to append

**From 22 December 2026, add no entries here.** Each new decision is its own file in [decisions/](decisions/README.md) ([MEM-003](decisions/MEM-003.md)), so pull requests that add decisions never conflict. The rules below are kept for the record.

Use a unique ID, UTC date, status and decision maker. Describe the problem, options considered, selected approach, rationale, impact, risks and reversal conditions. Link the issue, ADR, affected files and evidence. Identify any superseded decision by ID and state what survives. If the choice is unresolved, mark it proposed or open and name the evidence or owner action required. Never invent rationale for an earlier choice. Update the [tracker](IMPLEMENTATION_STATUS.md) separately for implementation and verification.
