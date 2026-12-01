# Bounded account, organization, operator and recovery workflows

Status: implemented candidate; final integrated qualification and actual staging acceptance remain separate gates.

Date: 1 December 2026.

## Context and decision

Round 14 extends twelve workflows within the existing sixty-task readiness scope. It builds on source `a83b74073b2013ea8a19f75f0c6ad21bc271a425`; that release's qualification remains evidence for its own source and scope. This decision introduces no dependency, migration, authentication method or new authorization model. The [runtime guide](../production-readiness/round14-major-workflows.md) maps each package to its implementation and remaining qualification.

Continue the existing boundary: AccessLobby owns durable person identity, Keycloak owns credentials/challenge/OIDC/IAM sessions, and peers own their resource permissions. Account, organization, owner and operator views each derive authority from current server-side records. Navigation, cursors, progress labels, a supplied deployment plan and a successful archive read confer no authority.

## Account and organization reads

Deliberate native sign-in may seal a queryless GET continuation to eight fixed account pages or an exact UUID organization/application-owner detail page. Callback revalidates it through the same finite helper. Existing recipient-bound invitation and privileged operator continuation remain distinct. Fresh reads after authentication establish current access. No action, export, arbitrary URL, query data or mutation is replayed.

Own participating-session results retain the existing receipt-group model. Literal app search and the current-browser filter operate before the fixed twenty-five-row page. An opaque cursor must identify an unexpired group owned by that person and matching the same filters. A changed or foreign anchor fails closed with a first-page recovery path. Current-browser means the verified issuer/session relation; it does not identify a physical device or all IAM/peer sessions.

Organization pages use typed overview, member and invitation projections. Active membership authorizes the roster; a current owner or administrator may read invitation history. Viewer authority is read separately from the roster page, so an owner absent from that page is not demoted by presentation. Each collection returns at most twenty-five rows. Role and UUID-prefix filters never open a platform directory.

Invitation expiry is an as-of projection over stored pending records. Replacement is a deliberate confirmed POST creating a new seven-day invitation for the same existing person and role, after exact-record reread. Existing duplicate, membership, last-owner and role limits remain authoritative. It sends no email, revives no old link and creates no person.

## Operator investigation and owner progress

Operator history adds exact target-type filtering, friendly labels and links only for known record types with valid UUIDs. Unknown recorded values remain text. History pages and the existing bounded CSV share filters and current read authority. Activation queues add validated status/application filters, native pages and an explicit inspection step before the existing attempt-checked retry action. A GET never queues or retries work.

The console still requires current projected platform authority and applicable assurance. Organization/application ownership grants no platform role. `support_reader`, `application_reviewer`, `identity_operator` and `application_operator` retain their existing capabilities; application activation/retry remains an application-operator operation with current review, generation and configuration checks.

The developer portfolio uses a new bounded typed endpoint rather than the legacy unbounded list. Literal name/client search, status and an owned matching anchor apply before twenty-five-row selection. Owner progress projects recorded configuration/proof, the latest review and the latest stored activation job. It distinguishes matching configuration, reviewer independence and current captured owner/requester/reviewer generations. A stale latest job is displayed as stale; it is not silently replaced by an older matching job.

Progress performs no DNS probe, IAM action, worker run or consumer journey. It grants no activation authority. Active registry status and recorded successful activation are not consumer usability acceptance. Entry-grant management remains on its dedicated, freshly authorized owner page.

## Responsive presentation

One render-local current-access lookup supplies desktop, tablet and mobile operator links, including the existing privileged-verification entry case. It is a navigation hint; destination/API gates run anew. No cross-request role cache or role claim is introduced. Account menus retain native destinations and keyboard/outside-pointer dismissal.

Appearance cycles system/light/dark even when optional preference storage throws. An explicit document choice takes precedence over stale storage across client navigation and shell remounts. Persistence across a new document remains best effort when storage is unavailable. Neither appearance nor an offline/PWA shell supplies identity authority; local responsive checks do not establish installed-device acceptance.

## Protected observations and authenticated recovery reading

The deployment inspector compares fixed Docker observations against explicit per-component preserve/candidate choices, a supplied qualified package and a protected supplied pin file. It records runtime reference, source and supported manifest/config identity comparisons separately. It reads no complete environment and makes no rollout choice. Multi-read observations are not atomic; the supplied pin file does not establish independent durable control-plane readback or original release provenance. Preserved tags are observations, not immutable image qualification.

The recovery reader authenticates the existing single-recipient CMS/AES256-GCM backup format against an independently held receipt hash, exact ciphertext and original recipient certificate/key. It publishes a new protected plaintext only after authenticated decryption and real archive-format validation. Database inspection uses `pg_restore --list` without connecting to a database; configuration validation does not extract members onto a host. A rare failure after publication reports that the plaintext was published.

Neither tool deploys, restores, sends mail, installs schedules or changes IAM. Extraction does not establish producer authenticity, corresponding-store atomicity, actual restore, native login, legacy-archive compatibility or provider recoverability. Exact inputs, protected paths, bounds and remaining checks are documented in the [operations guide](../qa/round14-2026-12-01/operations-tools.md).

## Consequences and delivery boundary

Strict typed parsing makes malformed, unsupported and unavailable projections visible instead of silently widening a read. Collection pages are bounded views of changing records, not cross-page snapshots. Current authentication is checked at completion under the existing transaction/request fences; rendered controls remain suggestions until the server validates an action.

Source tests, final-head CI, published-image audit/archive binding, protected-host acceptance and human/provider/device acceptance remain distinct evidence. These source changes select no application rollout and authorize no host action. Existing monitoring evidence remains blocked before SMTP; no message, response or native login-policy acceptance follows from this decision. Production remains NO_GO until the existing gates are met.
