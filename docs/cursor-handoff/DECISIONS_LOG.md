# Decisions log

Read [README.md](README.md) first. The binding records are the ADRs in [docs/adr/](../adr/), [PROJECT-CONSTITUTION.md](../../PROJECT-CONSTITUTION.md), [SOURCE-OF-TRUTH.md](../../SOURCE-OF-TRUTH.md), and [OWNERSHIP.md](../../OWNERSHIP.md). This log indexes them and adds decisions that are easy to undo by accident. It does not replace an ADR.

Dates and status words below are taken from those files unless marked. Where an ADR does not record rejected options, this log does not invent them.

## Do not change these without a new ADR and a migration plan

- Durable person UUID is independent of email and of `sub`. ADR 001. Linking by email is forbidden.
- Keycloak is replaceable. Credentials stay in the IAM database. The person link stays in the identity database. Different credentials. ADR 001 and ADR 003.
- Peers own resource authorization. No cross-database foreign keys. [OWNERSHIP.md](../../OWNERSHIP.md).
- One first-party realm per environment for the current MVP. ADR 002 is still provisional. Do not create a realm per application or per organization. ADR 008.
- Interactive sign-in is Authorization Code + PKCE S256. The web session is server-side and capped. No refresh token in this profile. ADR 003.
- AccessLobby accounts use AccessLobby's own identity service. Configured upstream brokers, including disabled or link-only ones, are out. ADR 021, owner decision 29 November 2026. This does not delete existing identity rows and does not remove WordPress migration modes.
- The product is a PWA. Offline shell is not an authenticated session. Owner decision 30 September 2026 in [SOURCE-OF-TRUTH.md](../../SOURCE-OF-TRUTH.md).
- `/v1/me` stays the small identity contract. Organization and roles are not added to it. ADR 006.
- Operator authority is an explicit database grant. It is not an organization role, not "first user," and not a token claim. ADR 015.
- Migrations `007` and `008` stay unused. They belong to the external-preview line excluded by ADR 013.
- Production promotion is a separate decision from merge, publish, and staging install. Issue 10.

## ADR index

| ADR | Standing choice | Trade-off recorded in the ADR or a later decision |
| --- | --- | --- |
| [001](../adr/001-iam-and-identity.md) | Independent identity product. Tables `persons` and `iam_subject_links`. UUID person. Unique `(issuer, sub)`. | Email matching is rejected. Lifecycle semantics were still open when the ADR was written. Later migrations extend the person row. They do not replace the UUID. |
| [002](../adr/002-realm-and-contract.md) | One realm per isolated environment and a small versioned contract. | Global and multi-realm options were not selected. Revisit only with an explicit trust and migration decision. |
| [003](../adr/003-deployment-and-session.md) | Portable Compose, restricted ingress, separate databases, immutable promotion, server session cookies, Code + PKCE. | Local logout does not instantly clear every peer. Restore both databases. |
| [004](../adr/004-peer-transition.md) | Prove the contract with a separate reference consumer. | POII and DonLoft still need their own adoption evidence. |
| [005](../adr/005-peer-join-link-and-logout-choice.md) | Join, deliberate link, and two sign-out scopes. | No silent merge by email. Peers must store their own mappings. |
| [006](../adr/006-personal-and-organization-contexts.md) | Person signs in first. Flat organizations. Explicit roles. Invitations go to an existing person ID. | Membership is not admission and is not a resource grant. |
| [007](../adr/007-peer-membership-projection.md) | `GET /v1/my-organizations` is a self-scoped read for display. | The consumer must recheck before a context-sensitive action. |
| [008](../adr/008-realm-boundaries-and-automation.md) | Register, prove origin, review, then privately provision. | No automatic realm per app. Registry status beats the transitional allowlist. |
| [009](../adr/009-wordpress-connector-pilot.md) | Separate PHP plugin. WordPress keeps local users and commerce. | Not a universal external-publisher product. |
| [010](../adr/010-wordpress-registration-and-session-receipts.md) | Optional receipts for participating sessions. Narrow callback rules. | A total query ban broke normal WordPress callbacks. Arbitrary queries stay excluded. |
| [011](../adr/011-external-identity-closed-preview.md) | Historical preview of app-scoped external identity. | Superseded as a delivery path by ADR 013. Do not revive it to fill migration numbers. |
| [012](../adr/012-external-consent-review-context.md) | Historical consent-review preview. | Same limit as ADR 011. |
| [013](../adr/013-wordpress-first-party-consolidation.md) | Keep the consolidated first-party WordPress connector. | The external preview was not carried forward. |
| [014](../adr/014-private-iam-outbound-network.md) | IAM-only outbound bridge so backchannel delivery survives container recreation. | The bridge is not a destination allowlist. Public ingress stays on the restricted gateway. |
| [015](../adr/015-operator-console.md) | `/admin` uses database roles. Review is separate from IAM activation. | No IAM admin credentials in the public web or API. |
| [016](../adr/016-operator-controls-and-activation-jobs.md) | Optimistic versions, current authority, private worker. | Stale approval must not activate. Queue acknowledgement is not activation. |
| [017](../adr/017-operator-investigation-and-suspension.md) | Suspension drops registry admission and receipts. | It does not delete peer accounts, grants, or IAM clients, and it does not end every browser cookie. |
| [018](../adr/018-account-sessions-launch-links-and-audit-tools.md) | People see their own receipt-backed sessions. Operators get bounded audit export and launch metadata. | A row is not a device. A launch URL is not a permission. |
| [019](../adr/019-operator-round5-and-receipt-clients.md) | First-party web and reference consumer negotiate receipts. Check interval 30 seconds. Grace strictly under 90 seconds. Protected reads do not write the session cookie. | Older peers may omit receipts. A malformed receipt is an error, not a silent downgrade. |
| [020](../adr/020-bounded-account-and-operator-workflows.md) | Filters apply before pagination. Actions recheck authority. | A visible row is not authorization. |
| [021](../adr/021-own-authentication-policy.md) | Own authentication only. | Supersedes optional social login and implied enterprise federation. Inventory surprises are reported, not deleted. |

## Delivery decisions already in force

| Decision | Consequence |
| --- | --- |
| Digest-pinned images, not floating tags, for promotion | [docs/runbooks/deployment.md](../runbooks/deployment.md) and the root README. A rebuilt tag with the same name is not the qualified artifact. |
| Staging CD verifies a publisher, then installs only inside an enrolled policy | [docs/runbooks/staging-delivery-workflow.md](../runbooks/staging-delivery-workflow.md). Candidate verification alone installs nothing. |
| Read-only qualification is manual and refuses mutation | Commit `135b692`. It still requires the workflow on `main`, the private runner, and a matching enrollment file. |
| Five-image publication is not installation | [docs/runbooks/release-checkpoint.md](../runbooks/release-checkpoint.md). API, web, IAM, gateway, and reference consumer have separate pins. |
| Cursor serializes protected live changes for the readiness mission | [docs/production-readiness/README.md](../production-readiness/README.md). A coding session does not gain that role. |
| 72-hour clock is a union of active intervals | Parallel work counts once. Unattended CI waits are excluded. Remaining time is UNKNOWN in this audit. |

## Approaches that were tried and should not be revived casually

- **Email or username as the person key.** Rejected in ADR 001 and the contract.
- **Social login and upstream federation as the account system.** Superseded by ADR 021. WordPress hybrid/JIT/enforced modes are a different question and stay at their accepted settings.
- **External-publisher preview on migrations 007 and 008.** Left reserved. ADR 013.
- **Deleting the reference-consumer cookie at the end of logout in a way that erases a fresh sign-in.** Corrected in the December ledger. The replacement proves the old browser session is denied without a late cookie delete. Do not restore the old assertion.
- **Treating a shared CI request budget as the production budget.** The operator-console fixture was given a larger budget so a revocation check could observe 403 instead of 429. Production defaults stayed put.
- **Inferring a live release from the newest commit.** Public health on 11 December 2026 reported `850c95a`, while this branch is `135b692` and the 5 December checkpoint names `8f63578`.
- **Raising scanner exceptions to clear an image audit.** Previous rounds pinned rebuilt Alpine packages instead of waiving findings. The current failure is a different package set (glibc in the IAM image). Follow the runtime lock process. Do not skip the audit step.
- **Requeueing activation attempt 1** to debug the consumer 502. The ledger forbids it.
- **Sending another monitoring message.** The owner-acknowledged test stays consumed.

## H-001

**11 December 2026 · This working tree · Documentation handoff**

- **Context.** A new agent needs a self-contained package. The same day, PR 140 added a three-file protocol on `docs/shared-project-memory` and called it decision M-001. That branch is not checked out here. Its test `infra/scripts/test_project_memory.py` expects `AGENTS.md` headings and tool files that this checkout does not have.
- **Decision.** Publish the long-form package as `docs/cursor-handoff/`, the nine files listed in [README.md](README.md). Point `AGENTS.md` and `WORKSPACE-GUIDE.md` at it. Keep it out of `docs/handoff/`, which PR 140 already uses. Do not copy PR 140's test onto this branch, because it would fail and it belongs with that pull request. Do not delete PR 140's protocol if the two branches are merged. Reconcile by keeping one reading order, preserving both packages, and extending the structural test so every new local link exists.
- **Alternatives.** Replacing this package with a pointer to PR 140 would ignore the requested architecture, status, issues, development, and next-step documents. Replacing PR 140 with only these files would drop the mandatory tool entry points and the structural test the owner opened today.
- **Consequences.** Two handoff edits exist until someone reconciles them. Application behavior is unchanged.
- **Verification.** File presence and the git/HTTP observations in [README.md](README.md). No test suite was run for H-001.

## How to append

Use the next free ID (`H-002`, then `H-003`). Include UTC date, status (`proposed`, `accepted`, or `superseded`), and who decided. If the decider is the implementing agent, say that. Describe the problem, the options, the choice, why, what it changes, and what would reverse it. Link the ADR or issue. If a choice is only a proposal, do not describe it as accepted. Update [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) separately when behavior or evidence changes.
