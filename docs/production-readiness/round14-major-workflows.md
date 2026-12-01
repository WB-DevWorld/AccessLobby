# Round 14 workflow runtime and integration guide

This guide describes twelve implemented source packages within the existing sixty-task mission. It supplements the [integration contract](../integration-contract-v0.1.md) and [ADR 020](../adr/020-bounded-account-and-operator-workflows.md); it changes neither `/v1/me` identity meaning nor peer-local resource permissions. Source `a83b74073b2013ea8a19f75f0c6ad21bc271a425` retains its prior qualification within that scope. Round 14 requires its own final integrated source/artifact evidence.

## Package map and qualification handoff

“Pending” below means final immutable integrated qualification, including applicable production-build browser/HTTP checks, exact-head/main CI and source-bound publication/audit/archive verification. It does not erase separate author-local evidence or imply that a local result was executed by this document's author. Actual staging, human, provider and device gates remain open independently; the coordinator records exact results separately.

| Package | Runtime behavior | Principal code files | Qualification at documentation handoff |
|---|---|---|---|
| T01 | Native sign-in resumes a finite interrupted account/detail GET | `apps/web/lib/auth-return.ts`, `apps/web/app/auth/login/route.ts`, `apps/web/components/ui.tsx` | Pending integrated continuation/refusal browser evidence; native host sign-in separate |
| T02 | Own recorded-session literal search, current-browser scope and bounded pages | `apps/api/src/account-session-query.ts`, `apps/api/src/account-sessions.ts`, `apps/web/app/security/page.tsx`, `apps/web/lib/account-sessions.ts` | Pending integrated API/browser evidence, including expired/foreign anchor and completion auth |
| T03 | Membership-authorized organization overview and member workspace | `apps/api/src/organization-workspace.ts`, `apps/api/src/organizations.ts`, `apps/web/lib/organization-workspace.ts`, `apps/web/app/organizations/[id]/page.tsx` | Pending integrated member/manager/foreign-scope and native-page evidence |
| T04 | Manager invitation history, as-of expiry and deliberate replacement | `apps/api/src/organization-workspace.ts`, `apps/web/lib/organization-invitation-action.ts`, `apps/web/app/organizations/[id]/invitations/action/route.ts` | Pending integrated expired/current/duplicate/refusal and native POST evidence; email is outside this workflow |
| T05 | Typed operator investigation and matching history/CSV filters | `apps/api/src/audit-tools.ts`, `apps/web/lib/operator-investigation.ts`, `apps/web/app/admin/audit/page.tsx` | Pending integrated current-role, safe-link, scoped-filter and export evidence |
| T06 | Filtered activation queue and explicit retry triage | `apps/api/src/activation-jobs.ts`, `apps/web/lib/activation-queue.ts`, `apps/web/app/admin/activations/page.tsx`, `apps/web/app/admin/activations/[id]/page.tsx` | Pending integrated filter/current-role/retry evidence; real activation separate |
| T07 | Owner-safe recorded onboarding progress | `apps/api/src/owner-application-progress.ts`, `apps/api/src/application-owner-read.ts`, `apps/web/lib/owner-application-progress.ts`, `apps/web/app/apps/manage/[id]/page.tsx` | Pending integrated generation/configuration/foreign-owner and browser evidence; DNS/IAM/consumer acceptance separate |
| T08 | Searchable twenty-five-row owned application portfolio | `apps/api/src/owned-application-page.ts`, `apps/web/lib/owned-application-page.ts`, `apps/web/app/apps/manage/page.tsx` | Pending integrated literal search/status/owned-anchor/completion-auth and native-page evidence |
| T09 | Current-role operator navigation at responsive placements | `apps/web/components/app-shell.tsx`, `apps/web/components/operator-console-link.tsx`, `apps/web/components/account-menu.tsx` | Pending integrated ordinary/operator/verification-required and responsive keyboard evidence; installed devices separate |
| T10 | Appearance/account controls survive denied preference storage | `apps/web/components/theme-toggle.tsx`, `apps/web/components/account-menu.tsx` | Pending integrated denied-read/write, stale-storage/remount and dismissal evidence |
| T11 | Protected deployment observations and supplied-pin drift comparison | `infra/operations/inspect_deployment.py`, `infra/operations/ci_deployment_inspection.py` | Pending final CI actual Docker fixture; protected-host comparison and durable readback separate |
| T12 | Authenticated own-format archive extraction before separate restore | `infra/operations/recover_archive.py`, `infra/operations/ci_postgres_backup.py` | Pending required PG 17.11 CI extraction/restore evidence; host/native/provider recovery separate |

## Shared authority and response handling

Web account/organization/owner routes use the existing authenticated first-party `accesslobby-web` path. They check current person eligibility, issuer linkage, bearer expiry, person cutoff and recorded shared logout/session state. Store reads and the API's existing completion fence prevent an awaited read from bypassing changed authentication. Owner reads additionally require current ownership. Organization membership, owner status and platform operator authority are separate predicates.

Operator reads retain current database-projected roles and applicable assurance. `support_reader`, `application_reviewer`, `identity_operator` and `application_operator` continue their existing capability model; application retry requires `application_operator`, and review remains independent of ownership. An existing-role `operator_step_up_required` response may reveal the console navigation entry for deliberate verification. A link is never an authorization decision.

Protected responses remain private/no-store. New web models validate exact contract, IDs, enum values, bounded rows, ordering/cursor shape and relevant echoed filters before displaying results. Malformed advertised data, authentication denial or unavailable new endpoints do not trigger an unbounded legacy fallback. Empty matching results and unavailable results have distinct presentation. Native GET filters change a view; mutations require their existing origin-checked deliberate POST/DELETE path and fresh server authorization.

## T01: interrupted GET continuation

`accountLoginReturn` accepts only these queryless paths:

| Kind | Accepted target |
|---|---|
| Fixed account GET | `/account`, `/identity`, `/contexts`, `/apps`, `/apps/access`, `/apps/manage`, `/security`, `/security/history` |
| Organization detail GET | `/organizations/:uuid` with one exact UUID, normalized to lowercase |
| Owned application detail GET | `/apps/manage/:uuid` with one exact UUID, normalized to lowercase |

`AccountAccessState.returnTo` and `accountLoginHref` produce a native `/auth/login` link. The existing sealed flow stores the validated target, and callback revalidates it through `sealedLoginReturn`. State/nonce/PKCE, the short flow expiry and existing prefetch/RSC refusal remain in force. Invitation recipient GET continuation and privileged operator verification use their existing separate validators.

For ordinary queryless allowlisted account GETs, the proxy permits a locally expired or malformed cookie to reach the page's signed-out gate, where `protectedWebSession` is checked again. It starts no OIDC flow, calls no identity API and writes no cookie. A valid envelope's receipt denial and an unavailable receipt check retain their original proxy responses. Background/RSC requests, other methods, queries, action/export subpaths and admin routes retain the existing denial.

Queries, fragments, action/export subpaths, arbitrary prefixes, protocol-relative paths and remote URLs are refused. Search filters and mutation payloads are not carried through sign-in. Returning to an organization or application detail performs fresh membership/ownership reads; it neither restores a removed role nor selects an organization as authority. A confirmed mutation interrupted by authentication resumes its GET view and requires a new deliberate action.

## T02: own recorded participating sessions

`GET /v1/account/sessions` retains the existing `accesslobby.account-sessions.v0.1` response and accepts only scalar `q`, `browser` and `after`. `q` is trimmed, at most 80 characters and free of control characters; search matches app name/client literally, escaping SQL `\`, `%` and `_`. `browser` is `all` or `current`.

The store filters receipt groups before selecting 25 rows plus one continuation probe. `after` is an opaque UUID handle for an unexpired own group matching the same filters. Foreign, unknown, expired or no-longer-matching handles return `invalid_account_session_cursor`; `/security` offers the first matching page. Pages describe current records rather than a frozen multi-page snapshot.

Current-browser compares the verified issuer/SID relationship. Results cover participating recorded app sessions; they are not a device inventory, complete IAM session list or proof that an unreachable peer ended its local session. Existing grouped receipts, expiry, expected-state confirmation and session-ending boundaries remain. The native confirmation POST sends only its existing mutation data to the API, then returns to the first matching page with validated filters. Reloading that GET does not repeat the mutation.

## T03–T04: organization workspace and invitation outbox

| API read | Typed response contract | Current authority / filters |
|---|---|---|
| `GET /v1/organizations/:id/overview` | `accesslobby.organization-overview.v0.1` | Active member; queryless organization/viewer-role projection |
| `GET /v1/organizations/:id/members` | `accesslobby.organization-members.v0.1` | Active member; `role`, `personIdPrefix`, `after` |
| `GET /v1/organizations/:id/invitations` | `accesslobby.organization-invitations.v0.1` | Owner/administrator; `role`, `personIdPrefix`, `status`, `invitationId`, `after` |

Both collections return at most 25 rows ordered by UUID, with a 25-plus-one continuation probe. A person-ID prefix is 4–36 hexadecimal/UUID-layout characters, not free text or a wildcard. Member roles are `owner`, `administrator`, `member`; invitation roles are `administrator` or `member`. Invitation status filters include `pending`, `expired`, `accepted`, `declined`, `revoked`. `expired` projects a pending record whose expiry has passed at the returned `asOf`; it is not a new stored status or a background write. UUID cursors are keyset boundaries within the already membership/organization-scoped query; they are not bearer capabilities or cross-page snapshots.

The web route `/organizations/:id` uses native `section=members` or `section=invitations` views. It reads viewer authority independently of roster position and rechecks current authentication at completion. A member never loads the manager outbox. Unknown/repeated/structured query fields fail validation.

`POST /organizations/:id/invitations/action` accepts bounded origin-checked form intents `create`, `revoke` or `replace`. Replacement requires `confirmReplacement=yes`, rereads that exact invitation and verifies current person/role/eligibility before calling existing invitation creation. The API again enforces current manager authority and duplicate/membership rules. Owners may invite administrators or members; administrators manage member invitations only. Expired/declined/revoked history can offer a new seven-day invitation only when the target is active, not already a member and has no current pending invitation. An accepted invitation is not replaceable through this action.

Success redirects to a stored-record GET; query text alone never asserts success. Replacement preserves the old history and creates a distinct link. It sends no email, creates no identity and adds no hierarchy or delegated platform authority. Existing membership mutations and last-owner protections remain unchanged.

## T05–T06: typed operator investigation and activation triage

`GET /v1/admin/audit` and its existing `/export` accept exact scalar filters `action`, `actorPersonId`, `targetType`, `targetId`, `reference`, `from`, `to`, `after`. `targetType` is a lowercase identifier up to 80 characters, matched exactly. Action syntax, UUID checks, whole UTC date bounds, literal reference search and descending numeric keyset remain. Pages contain 25 events; CSV is at most 1,000 rows and 1 MiB, with fixed fields, formula-safe cells and count/truncation reporting. Export uses the same filters and never creates an audit event. It describes this bounded read, not a snapshot of all records.

`/admin/audit` presents known action names and safe record/actor/history links. Only known `person`, `organization`, `application`, `activation_job` record types and valid UUIDs yield local links; unknown recorded values remain text. Target history carries both type and ID, avoiding unrelated same-ID events. Application/person/job detail pages offer the corresponding scoped history paths.

`GET /v1/admin/activation-jobs` retains `accesslobby.activation-jobs.v0.1` and accepts only scalar `status`, `applicationId`, `after`. States are `queued`, `running`, `succeeded`, `failed`; UUID filters/cursor and input bounds are validated. Results are 25 UUID-ordered jobs with an explicit filter echo; the web model rejects a missing/mismatched echo for a filtered request. Native next/first links retain filters.

The queue directs operators to inspect the current job. `/admin/activations/:id` exposes the existing explicit retry form only when appropriate to the job and current capability. Its existing `POST /v1/admin/activation-jobs/:id/retry` still checks expected attempt and current eligibility/authority; queuing alone does not activate an app. Unknown failure details remain private, and exhausted/non-retryable work directs private investigation. Recorded success requires actual app sign-in/access/logout verification separately.

## T07–T08: owner progress and bounded portfolio

`GET /v1/applications/:id/progress` returns `accesslobby.owner-application-progress.v0.1` only to the current owner. It projects current configuration hash/validity, recorded origin proof matched to the current callback, the latest review and the latest stored activation job. Approval requires matching configuration, independent reviewer and current recorded reviewer person/grant generations. Activation currency also compares its review/configuration and captured owner/requester/reviewer generations. The latest stored job is not a live lease-health observation or a search for an older matching success.

Phases are `active`, `suspended`, `cancelled`, `operator_required`, `domain_required`, `review_required`, `review_rejected`, `ready_for_operator`, `activation_queued`, `activation_running`, `activation_attention`. The DTO omits private operator identities, job claims, raw failures and activation authority. `freshDnsChecked:false` and `consumerUsabilityChecked:false` remain explicit. `/apps/manage/:id` supplies refresh/domain guidance and the existing dedicated entry-grant page when `canManageEntry` permits it. Neither stored progress nor the link substitutes for that page's current owner/admission checks.

`GET /v1/applications/mine-page` returns `accesslobby.owned-applications-page.v0.1`. Its only query fields are `q`, `status`, `after`: literal name/client search up to 120 characters, status `requested|active|suspended|cancelled`, and an owned matching UUID anchor. It selects 25 rows plus one probe under current owner authentication and echoes normalized search/status. The safe projection includes ID, client ID, name, platform, registry status, visibility, admission and creation time. It exposes no proof token, provider credential or activation lease. `/apps/manage` uses this endpoint without falling back to legacy `/v1/applications/mine`.

## T09–T10: responsive navigation and denied-storage behavior

The app shell shares one render-local `/v1/admin/access` visibility promise across its desktop sidebar and tablet/mobile account-menu placements. It shows a link for a validated current read capability/known platform role or the existing verification-required case. Ordinary, denied, unavailable and loading states do not invent a role. Links disable prefetch, and every console/API destination enforces current access again. Account-menu keyboard and outside-pointer dismissal remain presentation behavior.

Theme selection cycles system/light/dark. LocalStorage read/write exceptions do not prevent applying the choice. `document.documentElement.dataset.themeChoice` preserves an explicit choice across client navigation/shell remounts and takes precedence over stale storage; system mode removes the explicit theme. A full new document may lose an unpersisted choice. This is neither an account preference service nor an offline identity cache. Responsive Chromium fixtures require separate actual installed-device/PWA acceptance.

## T11–T12: protected inspection and authenticated extraction

Use the exact protected plan examples and custody requirements in [operations-tools.md](../qa/round14-2026-12-01/operations-tools.md), after independently verifying the qualified tool inventory. These example commands assume a separately installed, qualified package; this source work does not install it:

```sh
python3 /opt/accesslobby-operations/inspect_deployment.py --plan /root/private/deployment-plan.json
python3 /opt/accesslobby-operations/recover_archive.py --plan /root/private/recovery-plan.json
```

The inspector uses input contract `accesslobby.deployment-inspection-input.v1`, protected supplied pins `accesslobby.supplied-deployment-pins.v1`, and output `accesslobby.deployment-inspection.v1`. Each of `api`, `web`, `iam`, `iam-gateway`, `reference-consumer` needs an explicit preserve/candidate choice. Preserve API/web also name the observed source. Candidate references come from supplied qualified package facts and must match exact role-bound linux/amd64 references. Container labels/identity/start/restart, image platform and API/web `GIT_SHA` are bounded fixed Docker projections, rechecked within a 120-second collection deadline. Full environment and secret values are never returned.

Exit 0 means those observations match those supplied inputs; exit 1 means drift/refusal. The output is a new protected mode 0600 report. `observationsAtomic`, `configBytesReadBack`, `durableStateReadbackAccepted`, `releaseProvenanceIndependentlyVerified`, `sourceSelectionMade`, `deploymentAccepted`, `hostRolloutAccepted`, `liveChanges`, `productionReady` remain false. A preserved moving tag does not become immutable proof. Separate actual durable readback, topology/schema/TLS/secret checks and affected journeys still apply. The GitHub-hosted fixture exercises five owned inert containers after the published-image audit; it cannot establish a protected-host rollout.

The reader accepts `accesslobby.cms-recovery-input.v1` and returns `accesslobby.cms-recovery-read.v1`, using the existing `accesslobby.operations.v1` receipt and current single-recipient CMS AuthEnvelopedData/AES256-GCM format. An independently held receipt SHA anchors the exact role/environment/source/capture window/object/ciphertext/original-recipient checks. Original certificate bytes and corresponding independently held RSA private key are required. An optional protected one-line passphrase file avoids putting a key passphrase into arguments, environment or output. Receipts are not signed producer attestations; a co-located untrusted receipt hash is not independent provenance.

Extraction runs in a protected tmpfs directory with a new output, private provisional files, configured byte caps, space reserve and 900-second total bound. DER structure, GCM integrity and actual format validation must pass before publishing plaintext mode 0600. Database inspection uses PostgreSQL 17 `pg_restore --version`/`--list` from the same or a newer minor than the receipt server only; configuration input is a bounded complete tar of regular source-format labels and is validated without extracting members. Legacy formats, links, traversal, duplicates, tampering, wrong keys, truncation and unsafe output refuse. A post-publication failure reports `plaintextPublished:true`; inspect that result before repeating.

Successful extraction leaves `producerAuthenticityEstablished`, `correspondingStoresAtomic`, `databaseRestored`, `genuineLoginVerified`, `scheduledExecutionVerified`, `legacyArchiveAccepted`, `recoverabilityAccepted`, `productionReady` false. The required PG 17.11 CI rehearsal must supply its actual extraction-and-isolated-restore result. Disposable local 17.12 results do not replace it. Matching identity/IAM/config restore, real native login, independently recoverable keys/control plane and provider recovery remain separate work.

## Qualification and live hold

Focused regression suites and fixture sources sit beside the code: account, organization workspace, operator investigation and owner-registry API/web tests; `infra/scripts/round14-account-browser-smoke.mjs`, `round14-org-workspace-smoke.mjs`, `round14-registry-ui.mjs`, `round14-experience-browser.mjs`; and the operations unit/native/required-CI fixtures. Synthetic loopback sign-in or API fixtures qualify their declared local behavior; they do not establish native IAM or protected-host acceptance. Final integrated evidence must identify the exact source/tree and preserve failed/refused fixture results with their scope.

Cursor remains Agent 13 for serialized protected-host work. This document selects no rollout and authorizes no live action. The committed `f724ec32e28440e37e8ca1da9c28f5652c4a3d08` monitoring record remains blocked before any SMTP session: no sent message, SMTP acceptance, inbox arrival, recipient response, operation ID or live outbox. Native login monitoring/event-policy acceptance is still absent. No source test or read-only comparison changes that boundary. Production remains NO_GO.
