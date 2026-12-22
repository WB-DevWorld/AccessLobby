# Refusals and outages read differently (22 December)

**22 December 2026 UTC · Relates to [issue 27](https://github.com/WB-DevWorld/AccessLobby/issues/27) · Branch `claude/project-thread-fus5yf` · Website wording and checks; staging installs it after merge**

- **Changed.** A restricted account links to help instead of naming an unknown administrator. The organization page separates "you cannot open this" from "could not be checked" (EA-013).
- **Checked locally.** Web typecheck and tests, production build, `ui-browser-smoke.mjs` with axe, including a new check that an outage never reads as empty on 11 account pages. Test data only.
- **Next action.** Hosted CI and merge. Then EA-008 for the operator console and sign-in pages, and EA-009.

# Experience Standard adopted, and first gaps closed (22 December)

**22 December 2026 UTC · Relates to [issue 27](https://github.com/WB-DevWorld/AccessLobby/issues/27) · Branch `claude/project-thread-fus5yf` · [XQG-002](docs/handoff/DECISIONS_LOG.md#xqg-002) · Website change; staging installs it after merge**

- **Records.** Design reference 1.0, completion review (20 pillars, 34 requirements, seven handoffs, six journeys), exception rules, findings EA-007 to EA-012, and the Q01 to Q10 plus Handoff table in the PR template and its CI check.
- **Website.** Restricted app cards say who decides and link to what to do (EA-001, now S3). The data download states its 1,000 entry limit (EA-004). Signing in again returns to entry grants, app sign-up, app logo and deletion requests (EA-007).
- **Checked locally.** Web typecheck and tests, production build, `ui-browser-smoke.mjs` with axe, `round14-account-browser-smoke.mjs`, the quality gate and project memory tests. All use test data.
- **Not verified.** Staging, screen readers, real phones and real people.
- **Next action.** Hosted CI and merge, read the pages on staging, then EA-008 and EA-009. The owner runs the [second app study](docs/runbooks/second-app-study.md).

# Experience audit and pull request quality gate (21 December)

**21 December 2026 UTC · Relates to [issue 27](https://github.com/WB-DevWorld/AccessLobby/issues/27) · Branch `claude/project-thread-fus5yf` from main `57c7c28` · [XQG-001](docs/handoff/DECISIONS_LOG.md#xqg-001) · No product change, nothing to deploy**

- **Added.** `docs/ui/EXPERIENCE-AUDIT.md` with six findings (EA-001 to EA-006) read from source and earlier records; a ten-row quality gate in the PR template; `infra/scripts/pr_quality_gate.py` with tests; the `quality-gate` CI job, which the required `verify` check waits for.
- **Tracker.** The open acceptance checks of issues 72, 74, 76, 85 and 90 moved to [issue 237](https://github.com/WB-DevWorld/AccessLobby/issues/237); draft PR 60 closed unmerged, branch kept.
- **Not verified.** None of the six findings is fixed. The acceptance checks in issue 237 were collected, not run.
- **Next action.** Hosted CI, merge, then fix EA-001.

# Keycloak security patch: 26.8.4 and PAR switched off (21 December)

**21 December 2026 UTC · No issue (owner request in the project thread: production's sign-in engine is unpatched, "work on this") · Branch `claude/project-thread-sj950q` · [IAM-PATCH-001](docs/handoff/DECISIONS_LOG.md#iam-patch-001)**

- **Found.** Production `/health/ready` reports `94baac1`, whose IAM image is official Keycloak 26.8.2-4. Keycloak 26.8.3 (15 December, 37 CVEs, including CVE-2026-112206 unauthenticated heap exhaustion through PAR and CVE-2026-114461 WebAuthn passwordless bypass) and 26.8.4 (21 December, 18 more, including CVE-2026-133221 pending required actions such as CONFIGURE_TOTP bypassed via consent and CVE-2026-118425 redirect allowlist bypass) are out. A GET to production's PAR URL returned 405 from Keycloak, so the gateway did not block it (reported by the ownership review thread, 21 December).
- **Changed.** `infra/keycloak/Dockerfile` pins `quay.io/keycloak/keycloak:26.8.4-0@sha256:787cf57b…` (the same index digest Docker Hub serves for `26.8.4-0`; `26.8.2-4` also matches across both registries) and builds with `KC_FEATURES_DISABLED=par`. The gateway returns 404 for `protocol/openid-connect/ext/par` (any case, doubled slashes). CI's gateway step checks four PAR spellings and a POST, and that discovery no longer advertises PAR. Engine-version checks in CI smoke scripts and the image audit expect 26.8.4. The live operator tools (`privileged_mfa.py`, `run-reviewed-activation.mjs` selected profile, `request-fixture-recovery-email.mjs`) accept 26.8.2 and 26.8.4 so they keep working while staging and production move. Theme notices point at 26.8.4: the upstream files they derive from are byte-identical between 26.8.2 and 26.8.4 (checked on raw.githubusercontent.com).
- **Upstream changes checked.** 26.8.4 breaking changes concern client policies (`secure-redirect-uris-enforcer` loopback, `auth-flow-enforcer`) and FGAP client-scope assignment; the realm uses no client policies. keycloak.v2 `theme.properties` now applies `kcContentWrapperClass`/`kcMarginTopClass` margins at every width and the authenticator QR is shown at its own size; the browser theme check covers both pages.
- **Checks (local).** `infra/scripts` Python 352 pass (the scanner helper hash in `published_container_image_audit.py` updated for the changed audit file); `infra/private-iam` 83 pass; `run-reviewed-activation.test.mjs` and `iam-database-recovery.test.mjs` 29 pass. No local engine run: Docker images were not pulled here.
- **CI findings fixed.** Keycloak 26.8.3+ sends at most one reset email per person every 30 seconds (new default cooldown in the Reset Credentials flow), so `iam-human-recovery-smoke.mjs` now waits out 31 seconds between resets for the same person; the cooldown stays on in the product. CI starts the image with `start-dev`, which re-augments, so `KC_FEATURES_DISABLED=par` is set in the final stage too. The native activation driver checks the profile's accepted versions.
- **Not verified.** Hosted CI (image build from quay, image audit, iam-smoke and theme browser checks on 26.8.4); install on new staging; production (needs the owner's yes, with a fresh backup of both databases first; Keycloak migrates its schema on first start, so rollback is restore-from-backup plus the previous image).
- **Next action.** Hosted CI, merge after PR 233's publish run, install the IAM and gateway images on new staging, check `/health/ready`, server version 26.8.4, PAR 404, and one sign-in; then ask the owner for production.

# Operator two-step sign-in and the activation worker's own credential (21 December)

**21 December 2026 UTC · No issue (owner in the project thread: "Everything that is already switched off should be turned on now") · Branch `claude/project-thread-bgud7y` · PR 243 · [MFA-001](docs/handoff/DECISIONS_LOG.md#mfa-001), [ACT-002](docs/handoff/DECISIONS_LOG.md#act-002)**

- **Operator step-up.** `infra/keycloak/reconcile-realm.sh` builds, checks and binds the `accesslobby-step-up` flow on `accesslobby-web` when `OPERATOR_MFA_REQUIRED=true`, and unbinds it when `false`. Both Compose files pass the switch to `iam-config`. New `test_operator_step_up.py` and `iam-operator-step-up-smoke.mjs` (CI `iam-smoke`).
- **Checks (local).** Real Keycloak 26.8.2 and 26.8.4 with the repository realm: switch on, rerun, off, on again; a changed bound flow is refused; the step-up smoke passes, including first setup, one code per fresh sign-in, no carry-over, no silent step-up, and removing a lost authenticator with a recovery code. Reconciler suites pass. Hosted CI passed.
- **Worker credential.** `migrate` makes the activation worker's secret on its own volume (`apps/api/src/worker-secret.ts`); `iam-config` and the worker read it read-only, and the worker uses the API's limited database role. `ACTIVATION_WORKER_CLIENT_SECRET` is no longer used; `ACTIVATION_WORKER_ENABLED=false` switches the worker off. Checked locally: the secret is created once, kept, and removed when switched off; the worker signed in to a real Keycloak and reported `idle`.
- **Not verified.** Any deployment; an operator's real enrolment.
- **Next action.** Merge, install on staging, check that `iam-config` prints `Activation worker account: on` and `/admin/activations` reads **On**. Then set `OPERATOR_MFA_REQUIRED` to `true` on staging, owner sets up an authenticator on the next console visit there.

# PostgreSQL 17.12 security update, pinned by digest (21 December)

**21 December 2026 UTC · No issue (ownership review finding; owner's 21 December 19:32 UTC "keep building, merging and deploying") · Branch `claude/project-thread-78osly` from main `57c7c28` · [PG-001](docs/handoff/DECISIONS_LOG.md#pg-001) · Nothing deployed yet**

- **Changed.** Both databases, CI and the fixtures move from the `postgres:17.11` tag to `postgres:17.12@sha256:1b1eb5b6…` ([release notes](https://www.postgresql.org/docs/release/17.12/)). `compose.dokploy.yaml` is the one source: `infra/operations/postgres_image.py` and `infra/scripts/postgres-image.mjs` read it, and `test_postgres_image.py` fails if a workflow, Compose file or fixture names anything else.
- **Move between versions.** Promotion and the staging inspector accept `postgres:17.11` or the new pin; a deploy may only keep an engine or move it to the pin. The archive inspector runs the 17.12 reader and also reads 17.11 archives, so retained backups stay usable. Remove the 17.11 entries once staging and production both run 17.12.
- **After installing.** No dump and restore. The release notes' reindex cases (GIN, `pg_trgm` GiST, unbounded `bpchar`, `REINDEX CONCURRENTLY` on TOAST) were searched for in the AccessLobby migrations and none is used; Keycloak's own tables were not inspected. Backups are full logical dumps, so the incremental-backup warning does not apply. Take a fresh backup before and after. Rollback is the previous image on the same volume.
- **Checks (local).** `infra/operations` and `infra/scripts` Python suites pass; Node syntax and the fixture unit tests pass. Hosted CI passed every check on a real 17.12 engine at `cc754f0`, before main `46c35a8` was merged in. The branch also cancels a pull request's older workflow runs when a newer commit arrives (pull requests only).
- **Next action.** Hosted CI, merge; staging then backs up and installs it by itself (STG-CD-001). Read back `server_version` there, then the production list.

# Activation from the operator console

**17 December 2026 UTC · Relates to [issue 74](https://github.com/WB-DevWorld/AccessLobby/issues/74) and [issue 44](https://github.com/WB-DevWorld/AccessLobby/issues/44) · Branch `claude/project-thread-x20b7f` · [ADR 034](docs/adr/034-activation-from-the-operator-console.md), [ACT-001](docs/handoff/DECISIONS_LOG.md#act-001)**

- **Request.** The owner asked that app activation complete from the operator console, with no operator server access and credentials handled in the background (DonLoft staging job `675616b6…` was waiting for the manual runner).
- **Built.** `apps/api/src/activation-service.ts` (always-on loop: switch, queue, hourly limit, service-account sign-in and token check, then the unchanged `runActivationJob`); `apps/api/src/activation-automation.ts` and `POST /v1/admin/activation-automation`; migration `028_activation_automation.sql` (was 026; renumbered on 21 December because main took 026 and 027); the automation view on `GET /v1/admin/activation-jobs` (the page still makes one API call); the **Automatic activation** section and switch on `/admin/activations`; `reconcile_activation_worker` in `infra/keycloak/reconcile-realm.sh`; the `activation-worker` service and `activation-egress` network in `compose.dokploy.yaml`; runtime inspector rules for both.
- **Checks (local, at this branch).** API suite with PostgreSQL 16: 359/359 before the new file, then the new `activation-automation.integration.test.ts` 6/6 (queued job activates once with the service account and is audited; switch off, missing secret, IAM refusal, wider roles, wrong `azp` and long-lived tokens never claim the job or spend an attempt; hourly limit; only current application operators change the switch, with step-up to turn on, stale-version refusal and idempotent retry; stale worker report reads as not running). Web suite 365/365 including the new parser, status copy and action-handler tests. `infra/scripts` Python suite 338/338 including 7 new tests for the service-account reconciliation against a fake `kcadm` (no secret creates nothing, removing the secret switches it off, exact roles, extra roles removed, secret never on a command line) and 1 new inspector test. Typecheck, ESLint and `check-activation-pins.mjs` (pins unchanged) pass. Not run locally: `pnpm build` of the web app, native Keycloak (no Docker here); hosted CI covers the build.
- **Alpine pins.** CI's gateway build twice got different bytes for the pinned `busybox-binsh-1.37.0-r32.apk` (digest mismatch), and Alpine 3.24-stable had moved busybox to `r35`. A temporary CI probe (`apk fetch` + `apk verify` against Alpine's signed index, cross-checked with a direct CDN download) gave the r35 checksums, now pinned for `busybox`, `busybox-binsh` and `ssl_client` in the api, web, iam-gateway and reference-consumer Dockerfiles. `libcrypto3`/`libssl3` 3.5.10-r0 were unchanged. The probe workflow was removed in the same branch.
- **Not verified.** The service account against a real Keycloak 26.8.2 (the role set matches the reviewed runner's natively tested temporary client), the worker on staging, and a real automatic activation.
- **Next action.** After merge: (no secret to add since [ACT-002](docs/handoff/DECISIONS_LOG.md#act-002)) deploy the published release, check `iam-config` prints `Activation worker account: on`, the `activation-worker` container is healthy and on only `backend` and `activation-egress`, and `/admin/activations` reads **On**. Production needs the owner's yes.

# Everything switched off gets turned on (21 December)

**21 December 2026 UTC · No issue (owner in the project thread: "Everything that is already switched off should be turned on now") · Branch `claude/project-thread-bgud7y` from main `57c7c28` · [STG-CD-001](docs/handoff/DECISIONS_LOG.md#stg-cd-001), [SEC-004](docs/handoff/DECISIONS_LOG.md#sec-004)**

- **Inventory (read-only, owner's browser).** Off on staging and production: `OPERATOR_MFA_REQUIRED=false`, `IAM_TERMS_ACCEPTANCE_REQUIRED` unset/false, no least-privilege database role. Production search indexing empty. GitHub: staging installs `false`, production uptime unset, Dependabot, secret scanning and private vulnerability reports off.
- **Turned on in GitHub (19:35-19:37 UTC).** `ACCESSLOBBY_PRODUCTION_UPTIME=true`; dependency graph, Dependabot alerts, malware alerts, grouped security updates, secret scanning, push protection, private vulnerability reporting.
- **Built here.** `infra/operations/staging_autoinstall.py` and the `promote-staging.yml` install job; `apps/api/src/database-url.ts`, `migrate.ts`, every API entry point, the API image's credential directory and `compose.dokploy.yaml`.
- **Checks (local).** `infra/operations` 310/310, API 362/362 on PostgreSQL 16, typecheck clean. `migrate` run twice as the owner: same stored password, and the written connection signs in as `accesslobby_api` and is refused a history delete.
- **Not verified.** Hosted CI; the volume's ownership in a real container; the Dokploy key's access to the new staging service; any install by this route.
- **Next action.** Merge, set `DOKPLOY_STAGING_COMPOSE_ID` to the new staging service and `ACCESSLOBBY_STAGING_CD_ENABLED=true`, and watch the first automatic install.

# Publish runs no longer fail on superseded commits (21 December)

**21 December 2026 UTC · No issue (owner request in the project thread: find and fix the failing publish runs) · Branch `claude/project-thread-il6ogx` from main `57c7c28` · [REL-001](docs/handoff/DECISIONS_LOG.md#rel-001)**

- **Found.** Of runs 146–179 of "Publish immutable images", four failed, for two reasons. Runs 178 (`ea431f3`) and 177 (`6fde687`) refused with `public_release_identity_invalid` because two SQLite image exceptions still waited for the owner; approving them (PR 232) fixed that. Runs 172 and 164 refused with `publication_run_untrusted`: they published `86ddb57` and `c18b3e9`, but the next merge landed 37 seconds and 12 minutes later, before their CI finished, and GitHub files a `workflow_run` run under main's newest commit, so the identity could not match (job logs: `HEAD is now at 86ddb57` in a run filed under `cfb036f`).
- **Changed.** `publish.yml` and `publish-iam.yml` skip a superseded commit; the newer commit publishes its own images. The audit ignores such a skipped run when it looks for the IAM image. A pending exception now has its own reason, `image_exception_owner_approval_pending`, and CI's `fast-checks` refuses it before merge.
- **Checks.** `infra/scripts` and `infra/operations` suites pass locally.
- **Not verified.** Hosted CI, and a real superseded run being skipped after merge.
- **Next action.** Merge, then confirm that the next two close merges give one skipped and one successful publish run.

# Faster realm reconciliation on every deploy (19 December)

**19 December 2026 UTC · No issue (deploy downtime: `iam-config` took 3m03s on new staging for `e738302` with nothing to change; the gateway, API and web wait for it) · Branch `claude/project-thread-j44gi7` from main `e738302`**

- **Cause.** Every `kcadm` call starts its own JVM. A converged run made 45 calls (1 sign-in, 42 reads, 2 writes); many reads repeated with no write between them (the owned flow's shape and passkey condition three times, the sign-in references twice, the amr scope twice).
- **Change.** `infra/keycloak/reconcile-realm.sh`: JVM options for `kcadm` (quick compiler tier, serial collector, a class archive written into the run's private directory, JVM messages to stderr only), and an identical successful read since the last write is answered from the run's own copy; any create, update or delete clears every copy. The broker and user-storage guard always reads the engine. Commands and checks are otherwise unchanged.
- **Checks (local Keycloak 26.8.2, repository realm, no-op run).** 45 calls in 44.7 s before, 31 calls in 20.5 s after, same result line, `sign_in_changes=0`. Rollback (`IAM_OPTIONAL_SIGN_IN_METHODS=false`) and restore both converge; with the amr mapper deleted, the run recreated it (`sign_in_changes=1`) and the next run reported 0. `infra/scripts` suite 356/356 (new `test_reconcile_kcadm_reads.py`, which fails on the old script).
- **Merged and on new staging (21 December).** PR 233 squash-merged 19:00 UTC as `57c7c28` (all checks green at base `e738302`). Main CI `50875511270`, IAM publish `50876585527` and Publish immutable images `50879569597` succeeded. New staging deployed through Dokploy at 19:59:19 UTC (only the four digests and `GIT_SHA` changed; Dokploy checked out main tip `8644e7a`, which differs only in documentation; the mounted `reconcile-realm.sh` matched `57c7c28` by checksum). Root-only backups of both databases were taken first (`/root/backups/accesslobby-newstaging-pre-57c7c28-20261221T195442Z` and another at 19:58:24).
- **Measured (probe every 2 s from the owner's PC, so each figure is about ±2 s).** `iam-config` ran 63.8 s (19:59:33.7–20:00:37.5, exit 0), against 3m03s on `e738302`; last line unchanged with `apps_changed=0 sign_in_changes=0`. Sign-in discovery was down 78 s, API `/health/ready` 84 s and the website 80 s. Matlao staging logged eight 503s during the window and none after.
- **Checks.** iam, iam-gateway, api and web healthy with 0 restarts; databases not restarted; migrate exit 0 with 25 recorded migrations (latest 027); API reports `57c7c28`; sign-up 204; realm settings, users (10), persons (9), clients (18), roles and credentials unchanged; preflights 11/11, 14/14, PWA 11/11; no error lines. Staging disk 83% full (13 GB free).
- **Found.** Two sessions prepared the same install at once (only one deployed). One thread should own staging installs at a time.
- **Next action.** Cut the remaining window: `iam-config` is still about 64 of the 78 seconds, and the gateway, API and web each wait on a 10 s health-check interval in turn.

# Sign-in pages refined for AccessLobby and every connected app (19 December)

**19 December 2026 UTC · No issue (owner request in the project thread: "analyze this properly and refine this UI", for AccessLobby's own and every peer app's sign-in pages, with the code step showing only the code field) · Branch `claude/project-thread-uq3yn0` · [SIGNIN-001](docs/handoff/DECISIONS_LOG.md#signin-001) · Nothing deployed yet**

- **Found (owner's Matlao staging screenshots, reproduced on a local Keycloak 26.8.2 with the repository theme).** The app name appeared three times (logo, large name, card heading); the unverified-email note sat above the form for everyone; "Keep me signed in" and "Forgot your password?" wrapped into a cramped two-column row; the passkey button had square corners and touched Sign in (its top margin only applied on wide screens); "Back to sign in" on reset had square corners and top-aligned text; a large empty gap sat above the legal links; on later steps (authenticator code, passkey, password) the engine repeated the username as a read-only box with a restart icon; AccessLobby's own header had a doubled gap between the mark and the name.
- **Changed (shared theme `infra/keycloak/themes/accesslobby/login`, so every app and AccessLobby itself).** Large app name shows only when there is no logo; one card heading; the login email note became a small line after the buttons; remember-me and reset link on their own lines in keyboard order (owner-approved SES-004 label unchanged) (link text unchanged: the sign-in smokes find it by "Forgot your password?"); every secondary button rounded and centred; "New to AccessLobby?" and "Back to sign in" are a quiet line under a divider; tighter card bottom; later steps show "Signing in as <name> · Not you?" (link restarts sign-in) instead of the username box; the code step's heading is "Two-step sign-in" and the code field uses spaced, even-width digits; AccessLobby mark and name centred at every width.
- **Checks (local).** `infra/scripts`: `test_keycloak_theme`, `test_remembered_session`, `test_design_tokens`, `test_optional_sign_in_methods`, `test_app_branding`, `test_realm_account_safety` all pass (`test_app_branding`'s upstream-layout hash updated for the marked username block). Screenshots at 580 and 390 px, light and dark: app sign-in with and without a logo, AccessLobby's own sign-in, sign-up, reset and the authenticator-code step; no horizontal overflow. Text contrast: muted `#5f6c84` on `#f8faff` about 5.2:1.
- **Not verified.** Hosted CI (its iam-smoke and `verify-theme-browser.mjs` against the real engine); the passkey and security-key steps rendered with a real authenticator; the theme on new staging.
- **Next action.** Hosted CI, merge, then the IAM image on new staging, and one Matlao staging sign-in with the authenticator code to confirm only the code field shows.

# Two-step reminder redesign and sign-in methods test (19 December)

**19 December 2026 UTC · No issue (owner in the project thread: "use a different method ... it is as though nothing happens", test the workflow, make it the best for conversion) · Branch `claude/project-thread-j44gi7` from main `becdba3` · [ADR 035](docs/adr/035-two-step-sign-in-reminder.md)**

- **Cause.** The dialog's "Use a different method" was a same-origin link to `/security#sign-in-methods`; on Security it only scrolled the page behind the still-open modal.
- **Change.** Dialog: first-name headline, explanation, "Turn on two-step sign-in" (authenticator app via `action=add-authenticator-app`), "Use a security key instead" (`action=add-security-key`, new, `webauthn-register`), quieter "Remind me later". Security: next-step panel (turn on, then recovery codes, then well protected), two-step card first with "Add security key". Theme: `webauthn-register.ftl` names security keys correctly. Callback stores the checked first name with `off`.
- **Checks (local).** `apps/web` tests 387/387, `tsc`, `infra/lint` clean, `next build`; theme tests 17/17; `round14-account-browser-smoke.mjs` passed. Real engine end to end (Keycloak 26.8.2 + realm template + reconciler, real API on PostgreSQL 16, production web build, Playwright): app setup from the reminder, recovery codes, next sign-in asks for a code with no reminder; security key from the reminder (virtual authenticator); remind-me-later; axe WCAG 2.2 AA clean in light and dark. Screenshots: project files `two-step/v2/`.
- **Base-image finding (not caused by this change).** CI run 50505584896 found two new HIGH findings with no fix, `sqlite-libs 3.34.1-12.el9_9` CVE-2026-154739 and CVE-2026-154740, in the unmodified official `quay.io/keycloak/keycloak:26.8.2-4` base, failing the image audit for every PR. Checked in the same Keycloak 26.8.2 image: no SQLite jar; only NSS (`libsoftokn3`) and NSS test tools link `libsqlite3`; Java uses NSS only in FIPS mode (`fips.provider.1`), which AccessLobby does not use; a running Keycloak maps neither library. Added both to `infra/security/image-audit-exceptions.json` as **owner approval pending**, expiring 2 January 2027; the owner is asked to approve or reject. Owner approved on the project thread's decision card, 19 December 2026 16:47 UTC; both entries now read `owner approved 2026-12-19` (publish refuses a release identity while any applied exception is pending: `require_accepted_findings`).
- **Next action.** Owner's answer on the two exceptions; hosted CI, merge, new-staging install, then a signed-in look in the owner's Edge.

# Optional sign-in methods: passkeys, security keys and recovery codes (18 December)

**18 December 2026 UTC · No issue (owner decision of 12 December, optional only; owner's "complete and merge and deploy", 22:10 UTC) · Ports draft PR 162 onto main after PR 226 · [SIM-001](docs/handoff/DECISIONS_LOG.md#sim-001), [ADR 035](docs/adr/035-two-step-sign-in-reminder.md)**

- **Built.** PR 162's owned `accesslobby-browser` flow, Security page Sign-in methods section, theme pages, runbook `docs/runbooks/optional-sign-in-methods.md`, `infra/scripts/fake_kcadm.py`, merged with main (registration, email change, refresh rotation, app-token limits and the `amr` references). The `amr` references now also cover the security-key (`hwk`) and recovery-code (`otp`) steps; a missing password step is a warning, duplicates fail. The two-step reminder counts a security key or recovery codes as "on" and offers "Use a different method" (Security page).
- **Checks (local).** `apps/web`: 387/387 tests, `tsc --noEmit` clean, `infra/lint` ESLint clean, `next build` succeeded. `infra/scripts`: 79/79 across the realm, sign-in methods, token, registration and theme suites.
- **Not verified.** Hosted CI (its iam-smoke runs `iam-sign-in-methods-smoke.mjs` against the real engine); a passkey or security key on staging; whether a passkey sign-in reports `amr=["pwd"]`.
- **Merged and installed.** PR 228 squash-merged 19 December 2026 01:33 UTC as `d6ec2cc` (supersedes closed draft PR 162). PR 226 (`98d8adb`) on new staging 01:32 UTC (`sign_in_methods=amr sign_in_changes=8`; scope on donloft, matlao, poii). `d6ec2cc` on new staging 02:08 UTC: `sign_in_flow=accesslobby-browser optional_sign_in_methods=true sign_in_methods=amr sign_in_changes=4`, passkey RP ID `stagingiam.accesslobby.com`. 02:13 UTC, owner's Edge, existing sign-in: `/auth/login` returned to `/account`; `/security` showed password set, two-step off, passkeys none.
- **Not verified.** The password form itself on staging (the check reused a sign-in), adding any method, `amr` in a real app's token.
- **Next action.** With a staging test account the owner agrees to: add an authenticator app, a passkey and a security key, sign in with each, and confirm the reminder stops.

# Connected apps can tell whether two-step sign-in was used (18 December)

**18 December 2026 UTC · No issue (owner: "complete and merge and deploy all of these to the extent that I am not needed", 22:10 UTC) · Branch `claude/project-thread-j44gi7` · [ADR 035](docs/adr/035-two-step-sign-in-reminder.md) part 2 · Nothing deployed yet**

- **Engine check** (local `keycloak/keycloak:26.8.2`, throwaway realms, Playwright): password-only `amr=["pwd"]`, with authenticator code `["pwd","otp"]`; unchanged when entering a second app through the existing sign-in, with `prompt=none`, and on returning to the first app. Without `default.reference.maxAge` the engine dropped the methods (empty or `["otp"]` only). Right after setting up an authenticator app in a sign-in, that sign-in still says `["pwd"]`.
- **Built.** `infra/keycloak/reconcile-realm.sh`: `pwd`/`otp` references (30-day age) on the bound browser flow's password and authenticator-code steps; client scope `accesslobby-sign-in-methods` with the AMR mapper (ID and access token), realm default, added to every app that signs people in except the website and the engine's own clients; everything read back, fails closed. Peer guide section 16 and checklist line.
- **Checks.** The real reconciler run twice against the local engine with the repository realm template and a test app: first `sign_in_changes=6`, then `0`; the test app's ID and access tokens carried `["pwd"]`. `python3 -m unittest` of the realm tests: 58 pass (two new tests, fake `kcadm` extended); the whole `infra/scripts` suite has the same 8 import errors with and without this change (modules needing local tools).
- **Next action.** Hosted CI, merge, `iam-config` on new staging (expect `sign_in_methods=amr sign_in_changes=` more than 0 the first time), one Matlao or POII staging sign-in showing `amr`.

# Staging promotion points at the new staging; Dokploy IDs out of Git (18 December)

**18 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) (old staging retirement; remaining gate below) · Branch `claude/project-thread-e7sar1` from main `dcd8a0b` · Source change; automated install stays off**

- **Changed.** `infra/operations/promote_staging.py` checks the new staging origins (`staging.accesslobby.com`, `stagingapi.accesslobby.com`, `stagingiam.accesslobby.com`). The old Compose ID, environment ID and Dokploy application name, which had been committed in this public repo, are removed. Staging now works the same way as production: the Compose ID comes from the protected `DOKPLOY_STAGING_COMPOSE_ID` variable, the application name comes from the private policy's `appName` (recorded by `--snapshot-enrollment` for both targets), and the environment ID comes from the private policy. `promote-staging.yml` public readback points at the new staging. The runbook `docs/runbooks/staging-auto-promotion.md` is updated to match.
- **Checks.** `python3 -m pytest infra/operations/test_promote_staging.py test_private_qualification_workflow.py test_staging_qualification.py`: all passed. A new test asserts that policies without a valid `appName`, or with a malformed environment ID, are refused before any Dokploy call, and that the adapter source names no old origin or private identifier.
- **Not done (needs settings, not code).** The repo variable `DOKPLOY_STAGING_COMPOSE_ID` must hold the new staging Compose ID, and the private staging policy must be re-enrolled (`--snapshot-enrollment`) so it carries `appName`. The new staging Compose service has Dokploy **autodeploy on** (host thread, 22:24 UTC), and the adapter refuses a target with autodeploy on (`staging_target_mismatch`). Whether to switch autodeploy off is the owner's decision. `ACCESSLOBBY_STAGING_CD_ENABLED` stays unset.
- **Flagged.** `infra/scripts/activate-enben-staging.py` still names the old staging's Dokploy application name. It is a one-off for the old staging and will be replaced when Enben moves, using console activation.
- **Next action.** On the owner's decision about autodeploy, set the variable and re-enroll on the private runner, then run `Promote audited staging application` with `promote=false`.

# Matlao activated on production; production sign-up opened (18 December)

**18 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `claude/project-thread-lvme3w` · Records live production changes; no source change**

- **Owner's approval.** "Go ahead with production for the Matlao pilot" (20:16 UTC): activate the Matlao production app, open sign-up and fix the backups. The client secret stays with the Matlao team for their install on 19 December.
- **Read-only check first (20:22-20:26 UTC).** Request `f5bca8d2-428e-4af0-af5c-91229bf063c2`, client `matlao`, requested 19:56 by the owner's account. Callback `https://matlao.com/api/auth/callback`, logout return `https://matlao.com/`, no back-channel, `authenticated_open`, discoverable. DNS proof verified 20:10, and the public TXT record matches. All six containers were healthy with 0 restarts. No production account held `application_reviewer`.
- **Reviewer.** At 21:01:47 UTC, `manage-operator.js` in the production api container granted `application_reviewer` to admin `1janeadmin1` (not the requester), reference `MATLAO-PROD-REVIEWER-20261218`.
- **Review and activation.** Approved in `/admin` by that reviewer at 21:03:23 with reference `MATLAO-PRODUCTION-REVIEW-20261218`. At 21:07:01 the owner ran a root-only helper on the production host. It is pinned to `94baac1` and the api digest, uses the reviewed runner with the selected helper, asks for the Keycloak master admin, prints no secrets and refuses a second run. Checked read-only afterwards: app active and first party; one `matlao` client, public with PKCE S256 until the secret step, standard flow only, `fullScopeAllowed=false`, exact URLs, audience mapper for `accesslobby-api`; 0 temporary clients; 0 master admin sessions. Clients went from 15 to 16, and nothing else changed. A sign-in request for `matlao` shows the sign-in page.
- **Sign-up opened (runbook section 8).** Mail was already tested on 13 December, with verification and reset on. STARTTLS to Forward Email on port 587 worked, and there were no `SEND_*_ERROR` events. Root-only dump at 21:10:59. Then `PUBLIC_REGISTRATION_ENABLED=true` (only that line) and a redeploy at 21:11:52. Checked: web and api recreated on the same digests, the other containers not restarted, all healthy, `iam-config` `registration=true verify_email=true reset_password=true app_tokens=limited apps_changed=0`, `/accesslobby/sign-up` 204 for `accesslobby-web` and `matlao`, the registration form loads from Matlao's sign-in page, data counts unchanged, web unavailable under 15 s. To undo: set it to `false` and redeploy.
- **Backups.** The reported 403 is **not** AccessLobby's. Both production databases reached the off-host bucket every 6 hours with no failure. What failed was Dokploy's own nightly self-backup: its bucket no longer existed in the OVH project, and its old key was refused (`SignatureDoesNotMatch` since 12 December). At 21:40 UTC the owner created a new GRA container for it, with its own S3 user and key, and saved that on Dokploy's self-backup destination. Checked read-only: each key is refused on the other bucket (AccessDenied), and the AccessLobby key still lists its 54 objects. A manual self-backup at 21:50:49 UTC finished `done`, the first success since 11 December: a 56,316,455-byte archive in the new bucket at 21:50:53.
- **Test sign-up and a fourth admin.** The owner signed up a real account at 21:37 UTC, and its verification email arrived. On the owner's yes (21:48 UTC) that account received `platform_admin`, `application_operator`, `identity_operator` and `application_reviewer` at 21:49 UTC (CLI, reference `JANE-ADMIN-GRANT-20261218`). All four read back as active, with matching audit events.
- **Logo.** The owner uploaded the Matlao production logo in the console at 21:58 UTC, and the old self-backup key pair was deleted in OVH (both remaining keys checked working at 21:52).
- **Not done.** The client secret (Matlao team, 19 December, [confidential-client-secret runbook](docs/runbooks/confidential-client-secret.md)). Production is still the pilot-only d2-8 ([HOST-001](docs/handoff/DECISIONS_LOG.md#host-001)).
- **Next action.** The Matlao team's client secret step on 19 December. Pass condition: a Matlao production sign-in with the confidential client. Check that the 00:00 UTC Dokploy self-backup also lands.

# Two-step sign-in reminder (18 December)

**18 December 2026 UTC · No issue (owner's request in the project thread, with two reference screenshots) · Branch `claude/project-thread-j44gi7` from main `8b94bf3` · [ADR 035](docs/adr/035-two-step-sign-in-reminder.md), [TSS-001](docs/handoff/DECISIONS_LOG.md#tss-001) · Nothing deployed**

- **Built (part 1, website).** `apps/web/lib/two-step.ts` (check with the person's own token, `GET <issuer>/account/credentials?type=otp`, 3 s, redirects refused, unclear answers are "unknown"); callback runs it alongside the account lookup and keeps only `off` in an HttpOnly cookie; `components/two-step-prompt.tsx` + `two-step-dialog.tsx` show a modal on account pages from that cookie (no API call); `/auth/login?intent=two-step` starts `CONFIGURE_TOTP` and returns to `/two-step`; `/two-step/later` (same-origin POST) hides it 7 days; `/two-step` public page; `/identity` links to it.
- **Checks.** `pnpm --filter web test` 367/367 (new `test/two-step.test.ts`, callback fixture asserts the cookie), `tsc --noEmit` clean, `infra/lint` ESLint clean, `next build` succeeded. Dialog screenshots taken light, dark and phone from the built CSS (static harness, not a live sign-in).
- **Not verified.** The account API answer shape and the `CONFIGURE_TOTP` pages on the pinned engine, a real sign-in on staging, axe on the dialog.
- **Proposed (part 2, apps).** `amr` claim (`pwd` without `otp` means off); peer guide section 16 marked "coming". Needs an engine check (existing sign-ins keep `otp`, privileged MFA, PR 162) before build.
- **Merged and installed.** PR 222 squash-merged 21:19 UTC as `0055e78`; main CI, image publishing and staging promotion succeeded 21:46 UTC; new staging on `0055e78` since 21:52 UTC (health 0 restarts, migrate 25, preflights 11/11, 14/14, PWA 11/11).
- **Staging check, 21:56 UTC** (owner's staging account, fresh sign-in, in her Edge): the reminder showed on the first account page with all three choices; "Remind me later" returned to the page with no reminder, and other account pages stayed clear; `/two-step` showed "Turn on two-step sign-in". Not tried: finishing an authenticator-app setup (it would change the owner's account).
- **Next action.** On the owner's yes, set up an authenticator app on a staging account and confirm the reminder stops; then part 2 (`amr`) engine check.

# Frontend ready for real users: page audit and "Download my data" (17 December)

**17 December 2026 UTC · No issue (owner request in the project thread: make every frontend page ready for real users) · Branch `claude/project-thread-lgrshe` · Source change; merged 18 Dec 20:34 UTC as `9e719b4` (PR 221); on new staging 21:16 UTC; production not deployed**

- **Merged and on new staging (18 December).** PR 221 merged at 20:34 UTC as `9e719b4` (all 22 checks green on head `197edd7`). Main CI, Publish immutable images run `50386171237` and IAM run `50383460864` succeeded. Promote audited staging application run `50387828228` skipped pin and install (staging CD off). The host thread deployed new staging through Dokploy at 21:16:27 UTC after a root-only database dump and pre-pull, changing only the four digests and `GIT_SHA`. Migrations 026 and 027 were rehearsed on a copy first. Checked 21:18–21:20 UTC: iam, iam-gateway, api and web healthy with 0 restarts, migrate exit 0 with 25 migrations, `iam-config` app_tokens=limited apps_changed=0, sign-up 204, preflights 11/11, 14/14 and PWA 11/11, no error lines. `platform_legal_links` has 0 rows (no support contact set yet) and `account_deletion_requests` is empty. **Not yet checked signed in on staging** (download, deletion request, support contact); the owner's browser was busy with production work.
- **Next action.** Signed-in staging check of `/identity/export`, a deletion request with operator completion, and the support contact at `/admin/legal`. The owner sets the real support address and supplies legal text. Production needs the owner's yes.

- **Audit (local, base `8b94bf3`).** Real PostgreSQL 16, the real API and the production web build, with a synthetic loopback OIDC issuer (same pattern as `infra/scripts/operator-console-smoke.mjs`). All 39 page routes opened as signed out, new person, invitee, organization member and owner with every operator role, at 1280 and 360 px, with axe-core 4.11 (WCAG 2.0-2.2 A/AA). Result: every page 200 (unknown route 404 page), no page errors, no broken images, no horizontal overflow, no axe violations. Not covered: live Keycloak pages, emails, staging data.
- **Gaps found.** (1) Download my data and Delete my account said "Not available yet". (2) No real support contact; help, recovery and verify-email say "contact the administrator who invited you". (3) Pilot wording on help, privacy and the footer. (4) `/legal/privacy` and `/legal/terms` redirect to the GitHub drafts marked "NOT YET IN FORCE" until an operator saves links at `/admin/legal`; the legal text is the owner's.
- **This change.** `GET /v1/account/export` and `/identity/export` (self-service JSON, [DAT-001](docs/handoff/DECISIONS_LOG.md#dat-001)); the identity page's Your data card; pilot wording removed from help, privacy and the footer. Checks: API 355/355 and web 364/364 tests (PostgreSQL 16), typecheck, ESLint, Python 330/330, web build; the audit walk downloaded `accesslobby-my-data.json` in Chromium as an organization member.
- **Support contact (gap 2), same branch.** Migration `026_platform_support_contact` allows a `support` row in `platform_legal_links` (an https page or a plain `mailto:` address, no query). Operators with the application operator grant set it at `/admin/legal`, audited as `legal_link`/`support`; `GET /v1/legal-links` gains `support` (null until set). Help, recovery, verify-email and privacy show it; without it they say to contact the app or organization that gave access. An older web release's form (no support fields) leaves it unchanged. Checks: API 357/357, web 365/365, ESLint, typecheck; in Chromium an operator saved `support@accesslobby.com` and `/help`, `/recovery` and `/privacy` showed the mailto link.
- **CI on PR 221, first push.** Image builds failed at `ADD --checksum` of Alpine `busybox-binsh-1.37.0-r32.apk` from dl-cdn.alpinelinux.org (digest mismatch: served `cf9be91f…`, pinned `d07c503f…`). Not caused by this change; affects every image build. Unverified whether the CDN or the package changed. Re-pinning to `cf9be91f…` (commit 559bf41) was wrong: CI then got `cf9be91f…` for busybox and ssl_client too, so it is the CDN's answer for a missing file. Alpine 3.24-stable now ships busybox `1.37.0-r35` (aports APKBUILD pkgrel=35); r32 files were removed. Reverted. Fix needs the r35 apk SHA-256 values for busybox, busybox-binsh and ssl_client; dl-cdn.alpinelinux.org is blocked from the agent container. 18 Dec 19:51 UTC: Jane ran the r35 hash command on her PC (three different hashes; sizes 505165, 1567 and 4685 bytes); the four runtime Dockerfiles now pin busybox, busybox-binsh and ssl_client `1.37.0-r35`. apk still verifies signatures; CI is the build evidence. Image builds then passed. Application and release tests failed twice (same cause) in operator-console-smoke: the recovery heading was never visible with page scripts disabled. Cause: recovery/page.tsx became async (support contact read) and recovery/loading.tsx made Next stream the "Loading account help" skeleton first; without scripts the real content stays in a hidden boundary. Fix: removed recovery/loading.tsx (the page renders whole; the legal-links read is capped at 2 s). Local: standalone /recovery now returns the real h1 first; operator-console-smoke recovery checks PASS (its later capacity step needs PostgreSQL 17, local is 16).
- **Account deletion (DAT-001), same branch.** Migration `027_account_deletion_requests`; the person requests (ticked confirmation) or cancels on `/identity#your-data`; operators see `/admin/deletion-requests` (waiting oldest first, closed newest first, 25 per page); an identity operator completes (suspends the person and ends receipts in one transaction, refused while they hold an operator role, never their own) or declines, audited as `deletion_request`. [Runbook](docs/runbooks/account-deletion.md) covers ownership hand-over and deleting the Keycloak user. Checks: API 360/360, web 369/369, ESLint, Python; in Chromium a person requested deletion, an operator completed it, the person became suspended; axe found no violations on both pages.
- **Next action.** Get the Alpine checksum fixed (owner's choice on the card), then CI green, merge, install on new staging; check `/identity/export`, a deletion request and the support contact signed in. Owner sets the real support address at `/admin/legal`.

# DonLoft staging registration on the new staging (17 December)

**17 December 2026 UTC · No issue (owner's request, relayed from DonLoft's session) · Branch `claude/project-thread-mbx9ly` from main `8b94bf3` · Records staging operations; no source change**

- **Request.** Filed by the owner from her `wbdevworld` account on `https://staging.accesslobby.com/apps`: application `eafb04c1-4d0c-41c0-858f-e49f0b03f104`, client `donloft-staging`, first party, `hidden`, `grant_required` (DonLoft's choice while testing), callback `https://staging.donloft.com/auth/callback`, sign-out return `https://staging.donloft.com/server/`, back-channel `https://staging.donloft.com/auth/backchannel-logout`. Scopes are not a request field; `openid profile email` come from the realm's default client scopes.
- **DNS and review.** Read back read-only on the staging host at 17:10 UTC: DNS proof at `_accesslobby-verify.staging.donloft.com` verified 17:02:08 UTC; review 4 approved 17:02:59 UTC by a non-owner reviewer (`1janeadmin1`), reference `DONLOFT-STAGING-REVIEW-20261217`, fingerprint matching the current row; no `donloft-staging` client yet. The console queued activation job `675616b6-6000-4d77-afb4-7598b574fa1d` at 17:03 UTC.
- **Activated about 19:09 UTC by the owner** (script output: approved fingerprint and queued job matched; activated through the job; job succeeded; active, hidden, `grant_required`; public PKCE client, limited tokens, exact addresses; temporary access removed; DONE). **How:** A root-only host script, `/root/accesslobby-ops/activate-donloft.sh`, pinned to `94baac1`, consumes job `675616b6` through the release's own `runActivationJob` (the `activation-worker --job` path), so the job and the app activation commit together and the console shows Succeeded. It creates a public PKCE S256 client with no secret and `fullScopeAllowed=false`, asks for the Keycloak master admin at the prompt, checks before and after (exactly one queued job for the app with the review's hash; afterwards `activation_job_id` set and the job succeeded) and refuses a second run. An earlier draft called `provision-app.js --activate-first-party` directly; that would have left the job to fail later as `activation_application_unavailable`, so it was changed before the owner ran it.
- **Given to DonLoft.** Issuer `https://stagingiam.accesslobby.com/realms/accesslobby-first-party`, API `https://stagingapi.accesslobby.com`, client `donloft-staging`, no client secret (public PKCE client, DonLoft's design).
- **Found.** Operators can queue activation in the console, but no always-on private worker runs queued jobs, so each activation still needs someone on the host ([ADR 016](docs/adr/016-operator-controls-and-activation-jobs.md) lists the scheduler as deployment work). The owner asked for console-only activation; a separate thread takes that up.
- **Not done.** An independent readback after the run, granting the owner's test account entry at `/apps/manage/eafb04c1-4d0c-41c0-858f-e49f0b03f104/grants`, logo, and DonLoft's own switch and tests.
- **Next action.** Grant the owner's test account entry; DonLoft switches staging to AccessLobby sign-in and runs its end-to-end tests.

# Matlao and POII on the new staging; new staging on 94baac1 (16 December)

**16 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `docs/new-staging-94baac1-20261216` · Records staging operations; no source change**

- **POII staging activated.** The owner approved and activated the POII staging app at 11:13 UTC through a root-only helper on the staging host that asks for the Keycloak master admin at the prompt and never prints secrets. Checked: app active, first party, hidden, `grant_required`.
- **Matlao staging moved to the new staging** ([move runbook](docs/runbooks/move-matlao-to-new-staging.md)). The Matlao app was activated as `authenticated_open` with a confidential client. At 11:17 UTC a root-only helper backed up Matlao's environment file, set a new client secret without displaying it, pointed Matlao at the new issuer and restarted only Matlao's API. A first attempt stopped safely at step 3 of 7 (a hash comparison included a trailing newline); fixed and rerun. First successful sign-in and code exchange at 11:21 UTC, no errors in Matlao's API. A signed-in user without a Matlao invite lands on Matlao's own invite page; that is Matlao's access rule, not an AccessLobby fault. Old-staging accounts do not carry over.
- **New staging `c4834e1` to `94baac1`** (same release as production). Before: root-only dump of both databases with checksums, images pre-pulled, helper scripts paused. Only the four digests and `GIT_SHA` changed; `PUBLIC_REGISTRATION_ENABLED=true` kept. Deployed 11:24 UTC; checked 11:27-11:29 UTC: all four services healthy, 0 restarts, databases not restarted, migrate exit 0 with 23 migrations, `iam-config` exit 0 with `app_tokens=limited apps_changed=1` (POII staging client now limited; Matlao, website and API clients unchanged), persons, users, clients, events, apps and role counts identical to the backup, sign-up 204, preflights 11/11, auth pages 14/14, PWA 11/11, no log errors. About 90 s downtime; Matlao's API logged one 503 during it and none after.
- **Found.** A request for `/sw.js` during the deploy gap left the CDN serving a cached 404 for about 3 minutes; it cleared by itself. Not a release fault.
- **Helpers.** The staging helper scripts stay paused and pinned to `c4834e1`, so they refuse to run on the new release until re-pinned or retired.
- **Not done.** Enben, the reference consumer and WordPress test sites still use the old staging; the old staging is not retired. Closing one app's sign-up while signed in, the two-browser sign-out test, a finished password reset, an uptime monitor, admin MFA.
- **Next action.** Move the next app (Enben) per the move runbook, then the old-staging retirement on the owner's yes.

# Production on 94baac1; off-host restore test passed (15 December)

**15 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `docs/production-94baac1-restore-20261215` · Records deployments and a restore test; no source change**

- **Old staging.** `94baac1` (PR 212) installed 14 December 22:16 UTC after a backup and pre-pull. Dokploy checked out `94baac1`, so the api received `PUBLIC_REGISTRATION_ENABLED=true` from compose. Checked: healthy, 0 restarts, 23 migrations, `iam-config` `app_tokens=limited apps_changed=0`, `/accesslobby/sign-up` 204 for `accesslobby-web`, a registered app and no app, preflights 11/11, 14/14, 11/11, data and Keycloak configuration identical to the backup, no log errors. About 78 s sign-in downtime.
- **Production.** On the owner's yes (decision card, 15 December 14:21 UTC), `3f18f4b` to `94baac1`. Before: Dokploy off-host backups of both databases at 14:30 UTC confirmed present; a root-only local dump with checksums; images pre-pulled. Only the four digests and `GIT_SHA` changed. Deployed 14:32 UTC; checked 14:35 UTC: all services healthy, 0 restarts, databases not restarted, api has `PUBLIC_REGISTRATION_ENABLED=false`, 23 migrations, `iam-config` `registration=false app_tokens=limited apps_changed=0`, `nginx -t` valid, `/accesslobby/sign-up` now 403 for `accesslobby-web` and with no app (was 204), the registration page refused at the gateway (403), data and Keycloak configuration identical to the backup, preflights 11/11, PWA 11/11, auth pages 13/14 (expected while sign-up is closed), no log errors. About 64 s downtime. At 14:49 UTC the owner was signed in and `/admin` loaded with all sections.
- **Off-host restore test (go-live runbook section 9): passed, 15 December 14:52-14:55 UTC.** The two off-host backup files from 14 December 20:39 UTC, downloaded by the owner, restored on the owner's computer only, in Docker on an internal network with no published ports. Both files are valid gzip of `pg_dump` custom format and unpack to the exact sizes of the on-host dump taken at the same time. `pg_restore --exit-on-error` exit 0 into two empty PostgreSQL 17.11. Counts match production at backup time (20 migrations, 4 persons, 0 apps, 15 clients, 43 sign-in events, all role counts; sign-up closed, verify and reset on). The `94baac1` API migrations then took it to 23 with counts unchanged; Keycloak `94baac1` served the restored realm; the release's `iam-config` with production's flags exited OK. A throwaway user created in the copy only signed in through `accesslobby-web` (login page, code, token exchange, `/v1/me` 200, renewal 200) in 1.5 s. Restore to sign-in about 2.5 minutes. Everything torn down afterwards.
- **Not covered by the restore test.** A restore onto the production server or through Dokploy's restore button, email sending (disabled in the copy), and the web app (only Keycloak and the API were started). The release images were copied from the staging server and checked layer by layer, because the owner's computer has no registry login.
- **Staging images.** On the owner's yes to remove old unused images, nothing was left to remove: the older release images, including the previous release of each staging, had already been cleared by an unknown process. Rolling a staging back now needs a fresh pull first.
- **Not done.** Finishing a password reset, an uptime monitor, admin MFA, and the POII staging activation (waiting for the owner's command). On staging: closing one app's sign-up while signed in, the two-browser sign-out test, and Enben and WordPress sign-ins with the new token form (Matlao staging sign-ins succeed).
- **Next action.** Launch-day steps when the owner chooses: open sign-up (`PUBLIC_REGISTRATION_ENABLED=true`, redeploy) and the owner's opt-in to search indexing.

# Matlao staging switched to the new staging

**16 December 2026 UTC · No issue (owner's request, 15 December) · Follows [the move runbook](docs/runbooks/move-matlao-to-new-staging.md) · Records live changes; no source change**

- **Owner's choices.** Testers start fresh, with no account copy (15 December 14:40 UTC). Matlao staging is open to anyone signed in, as on the old staging (16 December 10:35 UTC). Standing rule (11:07 UTC): final deployments are managed in Dokploy.
- **Request.** Application `311229a4-ea68-495d-a31a-ea08ba2e772a`, `matlao-staging`, first party, callback `https://staging.matlao.com/api/auth/callback`, logout return `https://staging.matlao.com/`, no back-channel. DNS proof verified 09:28 UTC, with a second TXT value at `_accesslobby-verify.staging.matlao.com`; the old staging's value is kept. Review `MATLAO-STAGING-REVIEW-20261216` by a non-owner reviewer, repeated after the admission change, because admission is part of the reviewed fingerprint.
- **Activated** 10:47 UTC by a root-only host script run by the owner (provision-app first-party activation, with the Keycloak master admin from the service environment). Read back 10:48: active, `authenticated_open`, one public PKCE S256 client with the right URLs and audience mapper, no temporary clients left. Token scope stays wide (`fullScopeAllowed=true`) until new staging runs a release with PR 208.
- **Switched** 11:16 UTC. Matlao staging is not in Dokploy: it is plain Docker Compose on the staging host, deployed by a systemd timer with `--env-file /etc/matlao/staging.env`. One script held Matlao's deploy lock, rotated a fresh secret on the client (shown to nobody; 401 without it), backed up the env file, rewrote only `ACCESSLOBBY_ISSUER`, `ACCESSLOBBY_API_URL` and `ACCESSLOBBY_CLIENT_SECRET`, recreated only `api`, and checked discovery and the log. `ACCESSLOBBY_ACCOUNT_URL` already pointed at `https://staging.accesslobby.com/identity#account-settings`. An earlier run of that script stopped on its own extra check, which hashed the database output including a trailing newline; it was fixed before the rerun.
- **Observed.** `LOGIN` 11:21:37 and `CODE_TO_TOKEN` 11:21:38 for `matlao-staging` on new staging, without error; no Matlao events on old staging since then. Matlao then showed its own invite-only join page for the new Matlao account.
- **Not done.** Matlao's invite or admin role for the owner's new account (Matlao side), logo upload, renewal, both sign-out choices and the other runbook step 7 tests, moving Matlao staging into Dokploy (Matlao side), Enben, the reference consumer and WordPress test sites, repointing this repository's staging automation, and retiring the old staging (owner's yes).
- **Undo.** Restore the env backup taken at 11:16:48 UTC on the staging host and recreate Matlao's `api`. The old staging's client is untouched.

# Moving Matlao to the new staging

**15 December 2026 UTC · No issue (owner's question: when does Matlao move to staging.accesslobby.com and the old staging retire) · Branch `claude/project-thread-e7sar1` from main `94baac1` · Docs only, nothing deployed**

- **Found.** GO-001 (12 December) set the new staging names and said the realjanelove.com staging "retires later", after its apps move. No date or runbook existed. Matlao, Enben, the reference consumer and WordPress test sites still use the old issuer; this repository's staging preflight, promotion workflow, `promote_staging.py` and the PWA browser script still name the old origins.
- **Change.** [Move Matlao to the new staging](docs/runbooks/move-matlao-to-new-staging.md): realm precheck, read the old client, request, activate, logo, new secret, switch Matlao, tests, other apps, repoint automation, then retire the old staging on the owner's yes with a final backup and a stopped (not deleted) service first.
- **Not done.** No step of the runbook. Old-staging accounts do not carry over (separate databases and realms; Matlao matches by subject and person ID); the owner is asked whether testers start fresh.
- **Next action.** Owner's answer on accounts; then steps 1 and 2 (read-only) on both stagings.

# Sign-up answer respects the realm-wide closed state

**14 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `claude/project-thread-2dc11h` from main `609b45e` · Source only until a release is installed**

- **Why.** Found in the 14 December production deploy: `/accesslobby/sign-up` (and the gateway's `GET /v1/public/registration`) answered 204 while the realm's registration was off (`PUBLIC_REGISTRATION_ENABLED=false`). The API never received that variable, so with no saved operator choice it reported open.
- **Change.** `apps/api/src/config.ts` reads `PUBLIC_REGISTRATION_ENABLED` (unset = closed; only `true`/`false`). `registrationOpen()` in `platform-registration.ts` answers deployment limit, then AccessLobby switch, then app switch; a closed deployment answers 403 without a database read. `compose.dokploy.yaml` and `infra/compose.production.yaml` pass the variable to `api` with the same default as `iam-config` and `web`; CI asserts it. ADR 033 section 4 and `docs/runbooks/operator-console.md` amended.
- **Checks (local).** See the PR's Evidence section.
- **Not done.** No deployment. After install, `GET https://<iam>/accesslobby/sign-up?client_id=accesslobby-web` must answer 403 in production (closed) and 204 on a host with `PUBLIC_REGISTRATION_ENABLED=true` and open switches.
- **Next action.** Hosted CI; merge in the coordinator's slot; install (production needs the owner's yes); run the two checks above.

# Production, old staging and new staging updated (14 December)

**14 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `docs/production-3f18f4b-20261214` · Records deployments; no source change**

- **New staging.** `b7c3cb4` (PR 201, app sign-up) installed at 03:53 and `c4834e1` (PR 205, sign out other devices) at 05:03 UTC, each after a root-only backup, a pre-pull and, for 025, a rehearsal on copies. Both checked: all four services healthy with 0 restarts, 23 migrations (latest 025), `iam-config` exit 0, gateway `nginx -t` valid, preflights 11/11, auth pages 14/14, PWA 11/11, data and role counts unchanged, no log errors. `/accesslobby/sign-up` answered 204 (open) for no app, a registered app, an unknown app and a malformed name, with `Cache-Control: no-store`; POST 403.
- **Old staging.** `3f18f4b` (includes PR 208, connected apps get limited tokens) installed at 10:55 UTC after Matlao confirmed it accepts `aud` as text or a list. Backup and rehearsal on copies first. Checked: healthy, 0 restarts, 23 migrations, `iam-config` last line `app_tokens=limited apps_changed=8` (the 8 app clients; the website and API clients untouched), clients, redirect addresses, mappers and credentials identical to the backup, preflights 11/11, 14/14, 11/11. Sign-in unavailable for about 1 min 45 s. The WordPress plugin already accepts `aud` as text or a list (`integrations/wordpress/src/TokenValidator.php`).
- **Production.** On the owner's yes (decision card, 20:38 UTC), `bf888d6` to `3f18f4b`. Before: Dokploy off-host backups of both databases at 20:39 UTC, confirmed present in the bucket; a root-only local dump with checksums on the server; images pre-pulled; migrations 023-025 and the realm reconcile rehearsed on isolated copies (exit 0, repeat run clean, old migrate step still passes). Only the four image digests and `GIT_SHA` changed in the environment; sign-up, verify-email and reset settings unchanged. Deployed 20:43 UTC. Checked 20:45 UTC: all four services healthy with 0 restarts, databases not restarted, 23 migrations (latest 025), `iam-config` exit 0 with `registration=false` and `app_tokens=limited apps_changed=0` (no apps yet), `nginx -t` valid, persons, IAM users, clients, sign-in events, role counts and Keycloak clients, users, credentials and mappers identical to the backup, no log errors, preflights 11/11, PWA 11/11, auth pages 13/14 (registration page 400, expected while sign-up is closed). Downtime about 63 s.
- **Found.** In production `/accesslobby/sign-up` answers 204 while the realm's registration is closed: it reports only the operator switch. Passed to the sign-up work as a follow-up.
- **Not done.** A real sign-in on production since the update (owner asked). The off-host restore test with a sign-in (runbook section 9), now using the 20:39 UTC files. On staging: closing one app's sign-up while signed in; the two-browser sign-out test; one real sign-in each on Matlao, Enben and one WordPress site with the new token form. POII staging activation is waiting for the owner's command.
- **Next action.** Owner signs in to production and opens `/admin`, and downloads the two 20:39 UTC backup files for the section 9 restore.

# Image-publishing workflows use pinned actions

**14 December 2026 UTC · No issue (CodeQL triage follow-up, owner's standing instruction to continue) · Branch `claude/project-thread-wmv7e1` · CI only, nothing deployed**

- **Evidence.** The local CodeQL actions scan ([triage](docs/qa/follow-ups-2026-12-13/codeql-triage.md)) flagged third-party actions referenced by movable tags in `publish.yml` and `publish-iam.yml`, which hold registry write access.
- **Change.** All 22 `uses:` lines in `publish.yml` and `publish-iam.yml` (actions/checkout, download-artifact, upload-artifact, docker/login, setup-buildx, build-push) point at a full commit SHA with the version in a comment. The same versions the tags resolved to today, so behaviour does not change. `wordpress.yml`'s `shivammathur/setup-php` (2.40.0) and `pnpm/action-setup` (v4.3.0) are pinned the same way. SHAs resolved with `git ls-remote` on each action's repository.
- **Checks.** `actionlint` passes on the three workflows. A local CodeQL 2.27.6 actions scan shows no unpinned-tag finding left in them. The 4 `untrusted-checkout` findings remain and stay mitigated (publishing runs only after a successful CI push to `main` in this repository).
- **Not checked.** A publish run: it happens on the next merge to `main`.
- **Next action.** Hosted CI, merge, then confirm the next `Publish images` run passes. Pins are updated by hand (or by Dependabot if the owner turns it on).

# Sign-in theme check: no failure on an unready screenshot

**14 December 2026 UTC · No issue (CI reliability of the `Keycloak theme` workflow) · Branch `claude/project-thread-wmv7e1` · CI only, nothing deployed**

- **Evidence.** `iam-theme` failed on main `f65df71` (job 151141187217, 13 December 16:21 UTC) with `page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot`, the same Chromium error as PR 183's `iam-theme` job. The job printed only that error, not the qualification summary. So it escaped the per-case `try`, most likely at the logo drawing (`setContent` and an immediate `screenshot()` on a fresh page, before Chromium produced a frame). The re-run passed.
- **Change.** `infra/scripts/verify-theme-browser.mjs`: every capture goes through `capture()`, which waits two animation frames, then retries only that exact error, at most twice, with 250 and 500 ms pauses. Any other error, or a third refusal, still fails. `report.json` records `captureRetries`. No assertion changed.
- **Checks.** A local run against Keycloak 26.8.2 (Docker Hub) with the theme and the CI realm passed all 46 cases with 0 retries. A fake-page test: one refusal then success returns the image, three refusals fail, any other error fails at once. `node --check` passes, and ESLint does not cover `infra/scripts`.
- **Next action.** Hosted CI, then merge in the coordinator's slot. If `iam-theme` fails again, read `captureRetries` in the uploaded `report.json`.

# Connected apps get limited tokens

**14 December 2026 UTC · No issue (found during SES-007, owner's standing instruction to continue) · Branch `claude/project-thread-3eoicm` after PR 205 · Source only, nothing deployed**

- **Change.** `provision-app.ts` (new apps, readback), `reconcile-realm.sh` (existing apps), activation runner pin with the installed build still accepted, peer guide rule 9. Reason and effect for apps: [SCO-001](docs/handoff/DECISIONS_LOG.md#sco-001).
- **Local Keycloak 26.8.2 with the real script.** A public and a confidential test app were limited; nothing else about them changed, including the confidential app's secret, addresses and mappers. The website, the engine's clients and a service-only client were untouched. A second run changed nothing. An app signed in before the change renewed and signed in again with the same person, email, `sid` and `auth_time`.
- **Checks.** 59 realm and theme script tests on Linux; `check-activation-pins.mjs`; API tests with PostgreSQL 17.11 on Windows (the known Windows-only request-file tests fail, as on main).
- **First hosted run failed, fixed.** A hand-written client in `app-onboarding-live-smoke.mjs` lacked the new setting. `organization-journeys.test.ts` could start with a token about to expire and now allows up to two seconds. The onboarding and activation worker live checks then passed locally against real Keycloak and PostgreSQL.
- **Not checked.** Any deployed environment, and each connected app's own reading of the access token.
- **Next action.** Hosted CI, merge in the coordinator's slot, install on staging, then sign in and renew once with Matlao and one WordPress site.

# Sign out other devices also closes sign-in settings

**14 December 2026 UTC · No issue (owner "yes", SES-007) · Branch `claude/project-thread-3eoicm` after PR 204 · Source only, nothing deployed**

- **Change.** `apps/web/lib/account-devices.ts` and `/security/devices/action`: after the API confirms, the website ends the person's other Keycloak sessions with their own token. One new message for a last step that was not confirmed; shorter card text. Reason and dependency: [SES-007](docs/handoff/DECISIONS_LOG.md#ses-007). Also renumbers the decision of PR 204 to EML-002, because EML-001 was taken.
- **Two browsers (local Keycloak 26.8.2 with the realm template, PostgreSQL 17.11, real API and website, a test app, Edge).** Before: the second browser had the settings page open and could save a name. After the button in the first: the second browser's settings page got 401 for reading and saving and then asked for the password, its app receipt was 401 and its renewal refused. The first browser, its settings page and its app kept working without a password. The second browser worked again after the password.
- **Checks.** Website 356 of 356 and type check; API type check; builds; `ui-browser-smoke.mjs` with axe-core 4.11.0 passed. The card was viewed in dark at 1280 px.
- **Staging, read only.** On both realms `accesslobby-web` has the needed role access, and every account has the default role. The action was not tried there.
- **Not checked.** Any deployed environment; a real outage of the last step (covered by unit tests).
- **Next action.** Hosted CI, merge in the coordinator's slot, install on staging, then the two-browser test with sign-in settings open on the second browser.

# App sign-up open or closed

**13 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `claude/project-thread-2dc11h` from main `6a7b837` · Source only until a release is installed**

- **Why.** Owner request of 13 December 2026: each app's admin opens and closes sign-up for their app; AccessLobby admins and operators do it for AccessLobby and every app; default open. Card choice 19:00 UTC: platform owners, platform admins and application operators ([SUP-001](docs/handoff/DECISIONS_LOG.md#sup-001), [ADR 033](docs/adr/033-app-sign-up-open-or-closed.md)).
- **Change.** Migration `apps/api/migrations/025_application_signup.sql` (023 and 024 belong to PRs 197 and 202); `apps/api/src/application-signup.ts` (owner and operator routes, gateway answer, audit); `applications.ts` entry and visible list enforce it; `operators.ts` and `platform-registration.ts` use the three sign-up roles; `infra/iam-gateway/default.conf` passes `client_id` to the check. Web: sign-up card on `/apps/manage/[id]`, `/admin/applications/[id]/signup`, "App sign-ups" table on `/admin/registration`, app cards say "Not taking new members". Peer docs list `application_signup_closed`.
- **Checks (local, 13 December 2026).** API: 339/339 tests against PostgreSQL 16 (`TEST_DATABASE_URL`), new `application-signup.integration.test.ts` 3/3, also with `TEST_RUNTIME_ROLE=1`. Web: 351/351 tests, typecheck, production build. `registration_gate_smoke.py` passed with the real gateway image, including six new `client_id` cases. `operator-console-smoke.mjs`: the new owner and application-operator sign-up check passed with axe-core 4.11.0 (no WCAG 2.2 AA violations on the three pages) and no overflow at 360 and 1440 px; the run then stopped at the capacity preflight, which requires PostgreSQL 17.11 (this container has 16), before and after this change.
- **Register link follow-up (coordinator request, same PR).** `login/resources/js/accesslobby-signup.js` and a `template.ftl` block hide Keycloak's Register link when the gateway's new `/accesslobby/sign-up` answers 403 for the page's validated client. Checks: `test_keycloak_theme`, `test_app_branding`, `test_realm_account_safety` pass; `registration_gate_smoke.py` passed with six status cases; the script's 403, 204 and failure behaviour checked in Chromium on a synthetic page. The real Keycloak page check was added to `verify-theme-browser.mjs` and `keycloak-theme.yml`; it runs only in CI (quay.io is not reachable here).
- **Merged.** [PR 201](https://github.com/WB-DevWorld/AccessLobby/pull/201) squash-merged as `b7c3cb4` on 14 December 2026 03:20 UTC after main was merged in (PRs 198, 199, 203, 204; ESLint, typecheck, API 351/351 and web 360/360 passed locally). Hosted CI 22/22 green on head `3b1d3e9`. On `b7c3cb4`: CI, Keycloak theme, CodeQL, the IAM image publish and "Publish immutable images" (run 49206916473) succeeded.
- **Not done.** No deployment and no live check.
- **Next action.** The go-live thread installs on staging; then sign in on staging as a new person to a closed app (refused) and as a member (admitted).

# Action emails: expired links, the wrong account and the page the link opens

**13 December 2026 UTC · No issue (Chameleon UI guide: emails and their landing pages are product surfaces) · Branch `claude/project-thread-ow1xe0` from main `4668473` (PR 196 merged) · Source only, not deployed**

- **Why.** Emails said how long a link works but not what to do once it expired, and did not address a reader who is not the account holder. An administrator-sent action email (for example verify email) opened Keycloak's default "Perform the following action(s) / » Click here to proceed" page, seen in production, with engine step names such as "Update Password" and a way back that could lead to Keycloak's own account console.
- **Change.** Email messages: the expiry line adds "If it has expired, go back to where you started and ask for a new email"; the ignore line starts "Not your account, or you did not ask for this?" and ends "Nothing changes unless the link is used". Email step names are plain lower-case phrases ("choose a password, verify your email address"). New `login/info.ftl` (derived from the 26.8.2 base page, Apache-2.0 notice): heading "Finish setting up your account", the steps as a list, one primary Continue button; confirmations ("Email verified", "Your account is up to date") end with one primary button back to the app, or to the AccessLobby website when the only client is Keycloak's account console. Login messages give plain step names and titles. `accesslobby.css` styles the step list and the button (hash updated).
- **Local evidence.** `python3 -m unittest discover -s infra/scripts -p 'test_*.py'` OK, including two new theme tests; text and HTML emails and three `info.ftl` cases (steps with Continue, a confirmation with only the account console, a named app) rendered with FreeMarker 2.3.33 against a stub layout.
- **Not checked.** The page inside a real Keycloak and real mail clients.
- **Next action.** Hosted CI, merge in the coordinator's slot, then on staging send an admin verify-email action and check the email and the page it opens, light and dark.

# ESLint for the API and web app; staging load test; CodeQL triage

**13 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `claude/project-thread-wmv7e1` · Source only; the load test is staging evidence**

- **ESLint (launch review A25; decision [LNT-001](docs/handoff/DECISIONS_LOG.md#lnt-001)).** `infra/lint/` (ESLint 9.39.5, `typescript-eslint` 8.75.0, `eslint-config-next` 16.4.6, exact npm lock) and a `verify` step in `ci.yml`. `pnpm-lock.yaml` and `apps/*/package.json` are unchanged, as the migration rehearsal requires. First run: 257 findings. Fixed without behaviour change: `sendRejection` takes a typed `RejectionResponse` instead of `any`, an unused import in `apps/web/lib/legal-links.ts` (the re-export stays), an unused test constant, and two empty `catch` blocks in API live-smoke scripts now carry a comment. The rest are the named exceptions in LNT-001. Now 0 errors and 0 warnings on 354 files. A probe file confirmed that unused variables, `any` outside the boundary and conditional hooks still fail. Web tests 345/345, `request-budget-gate` 6/6, both typechecks clean, `npm audit` 0 for `infra/lint`, `actionlint` 1.7.12 clean.
- **Load test on new staging (`50935c1`), 15:20–15:40 UTC.** About 5,000 anonymous GETs at 1, 5 and 10 at a time from the built-in browser on the owner's computer, with 0 errors. The 95th percentile was about 210 ms for API health at 58 requests a second, 263 ms for sign-in discovery at 47 a second, and 556 ms for rendered pages at 28 a second. Details and limits are in [the report](docs/qa/follow-ups-2026-12-13/load-test.md). Production was not touched.
- **CodeQL first results.** The Security tab and API refuse this session, so CodeQL CLI 2.27.6 was run locally with the workflow's suites on `50935c1`: 74 findings, none a confirmed vulnerability in the services. Worth fixing: 14 unpinned third-party actions in the publishing workflows. Triage and gate recommendation are in [the report](docs/qa/follow-ups-2026-12-13/codeql-triage.md).
- **Not done here.** Staging install of PRs 190 and 193 and the PR 187 log-line check (operator with host access); branch protection and required checks (owner; `main` currently answers "Branch not protected").
- **Next action.** Hosted CI on this PR, merge in the coordinator's slot, publish and install. Then the owner (or someone with Security tab access) dismisses the triaged CodeQL alerts, and pins the publishing workflows' actions by SHA, before making `CodeQL` and `merge-gate` required.

# Production installed on its own server (13 December)

**13 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `docs/production-d2-8-live-20261213` from main `a36ac04` · Docs only**

- **Why.** Owner decision of 13 December: production runs on its own OVH server, deployed from the existing production Dokploy as a remote server (same pattern as Nextcloud), with Dokploy itself staying where it is. Decision [PRD-001](docs/handoff/DECISIONS_LOG.md#prd-001).
- **Host.** Ubuntu 24.04, security updates and unattended upgrades, 2 GB swap, Docker log rotation, monthly image prune. Dokploy's remote-server setup installed Docker, Swarm and Traefik. Image pulls use a separate registry entry with its own token, scoped to this server; the shared registry entry used by another product was not changed.
- **Firewall (owner's typed yes, 17:37 UTC).** Web ports 80/443 accept only Cloudflare's published ranges (IPv4 and IPv6); Docker Swarm ports 2377, 7946 and 4789 are closed to the network; SSH unchanged. Applied with a 10-minute automatic undo, tested, made permanent as a systemd unit, then tested again after one restart. Undo: disable that unit. Keep `app`, `api` and `accounts` Proxied, and re-check Cloudflare's ranges a few times a year.
- **Install (owner's yes, 17:43 UTC).** Release `bf888d6` (publish run 49131763942) with its four digests, sign-up/verify/reset off. Containers healthy, 0 restarts, migrations 20 (latest 022), realm imported with 0 users and 8 clients, Let's Encrypt certificates for all three names. Preflights 11/11, PWA 11/11, auth pages 13/14 (registration page, expected while off).
- **Backups.** Both databases every 6 hours to the off-host destination for this environment, keeping 28 of each. The first manual run of each exists off-host with sizes matching local dumps. A restore of fresh local dumps into isolated throwaway Postgres 17 containers matched every table and row count. **Runbook section 9 is not complete:** a restore from the off-host files, with IAM and API started against it and a test sign-in, is still owed.
- **Mail.** The owner typed the SMTP password into the realm in the IAM container (port 587, STARTTLS). A verification email reached the inbox with the right sender and design, and its link confirmed the address on the production issuer. Forward Email recorded SMTP 250. The test account was deleted.
- **Switches (owner's yes, 18:31 UTC).** Fresh backup first, then sign-up, email verification and password reset set to true; `WEB_SEARCH_INDEXING` set back to empty per [SEO-001](docs/handoff/DECISIONS_LOG.md#seo-001) (robots now `Disallow: /`, home page `noindex`). Preflights 11/11, auth pages 14/14, PWA 11/11.
- **Owner and admins.** The owner signed up, confirmed the email and signed in and out. On the owner's typed yes (18:45 UTC) their person received `platform_owner`, `identity_operator` and `application_operator`; on a second typed yes (18:54 UTC) the three named admins received `platform_admin`, `identity_operator` and `application_operator`. All read back as active; `/admin` loads for the owner and an admin.
- **Sign-up closed until launch (owner's yes, 18:55 UTC).** `PUBLIC_REGISTRATION_ENABLED=false` and a redeploy; verification and reset stay on. Auth pages 13/14 (only the registration page, as expected). Launch day needs it set back to `true` and a redeploy.
- **Not done.** Password-reset journey in production; finishing a password reset (the reset email was sent; the owner kept their password); no account holds `application_reviewer` in production yet; off-host restore with a sign-in; `ACCESSLOBBY_PRODUCTION_UPTIME`; admin authenticator codes right after launch; owner's opt-in to search indexing at go-live; the old shared-host production service stays undeployed.
- **Next action.** The owner downloads the two 18:57 UTC off-host backup files so the isolated restore with a test sign-in (runbook section 9) can run.

# A changed email must be confirmed first

**14 December 2026 UTC · No issue (owner request of 13 December, EML-002) · Branch `claude/project-thread-3eoicm` after PR 202 · Source only, nothing deployed**

- **Change.** `infra/keycloak/reconcile-realm.sh` switches on the engine's `UPDATE_EMAIL` step with forced confirmation and checks it by read-back. New sign-in texts in the login theme, one sentence on `/identity`, one check in the hosted realm step. Reason and accepted behaviour: [EML-002](docs/handoff/DECISIONS_LOG.md#eml-002).
- **Staging, read only (14 December).** Both staging realms: `verify_email` on, `UPDATE_EMAIL` off, the same state as the local "before" test.
- **Before, local Keycloak 26.8.2 with the realm template, a mail catcher, a test app and Edge.** Saving a new email through the account page's own API: stored at once as unverified; the app's renewed token said `email_verified: false`; new sign-ins stopped at "Verify your email".
- **After, the real script run on that realm, with realm verification on and off.** A direct edit is refused (400, read-only). Through the new step: old address stays verified in renewed tokens until the mailed link is opened, then the new one is verified. Entering the old address while a change waits cancelled it, signed the person in, and the old link no longer worked.
- **Checks.** Realm script tests on Linux (Python 3.12), `test_project_memory.py`, `git diff --check`.
- **Not checked.** A real email change on staging, the account page's own button (its API and the step it opens were tested), Matlao's or WordPress's reaction.
- **Matlao, reported by the owner (14 December), not checked here.** It matches people by the AccessLobby subject and person ID, never by email, and stores an email only when it is verified.
- **Next action.** Hosted CI, merge in the coordinator's slot, install on staging, then one real email change there with Matlao.


# Sign out other devices

**13 December 2026 UTC · No issue (owner "go ahead", SES-006) · Branch `claude/project-thread-3eoicm` merged with main `b686917` (PR 197) · Source only, nothing deployed**

- **Change.** Migration `024_sign_out_other_devices`, `apps/api/src/account-devices.ts`, the ended-session rule in every store, `/security` card, `/security/devices/action`, history and help text. Reason, limit and correction to SES-003: [SES-006](docs/handoff/DECISIONS_LOG.md#ses-006).
- **Checks (local, Windows, PostgreSQL 17.11).** API 346 of 348 passed; the two failures are the request-file mode and symlink tests, which fail on Windows on main too. Website 354 of 354. Both type checks and builds passed.
- **Two browsers (local Keycloak 26.8.2 with the realm template, real API and website, Edge).** Both signed in to AccessLobby and a test app, the second with the 30-day box. After "Sign out other devices" in the first: the second browser's receipt 401; its renewed token and its silent sign-in, which Keycloak still allowed without a password, both 401 `session_ended`; its website offered the password sign-in; after the password it worked again in both. The first browser's website, receipt and renewed token kept working. The first run of this test exposed the same-`sid` fault now fixed.
- **Sign-in service page.** In a separate plain local realm, Device activity lists each device with its own Sign out; "Sign out all devices" also signs out the current one. The template realm's account page failed to open locally, so the card's last step was not tried with it.
- **Hosted CI, first run.** All 348 API tests passed. `round14-account-browser-smoke.mjs` timed out: the new card moved "Find sessions" below the first screen, and the page's smooth scrolling never settled for the test driver with scripts off. The check now asks for reduced motion and passes locally, all 8 steps.
- **Not checked.** Any deployed environment, Matlao's or WordPress's reaction, screen readers. Hosted CI is in the pull request.
- **Next action.** Merge in the coordinator's slot, install on staging, repeat the two-browser test there with Matlao.

# Connected apps and Disconnect

**13 December 2026 UTC · No issue (owner "yes to both", ADR 032) · Branch `claude/project-thread-fc299f`, base `38d0e35` · Source only, nothing deployed**

- **Change.** Migration `023_person_application_connections` (table, backfill from unexpired receipts, `account_security_events` allows `app_disconnected` with count 0). `apps/api/src/account-connections.ts`: `record` (called from `GET /v1/me` for non-first-party clients, throttled to 5 minutes, never blocks sign-in; a token issued after a disconnect reconnects), `connections`, `disconnect` (person row locked for update, version check, deletes that client's receipts across all sessions, records history). Routes `GET /v1/account/connections`, `POST /v1/account/connections/:clientId/disconnect`, first-party only. Web `/apps/connected` with every state (loading, empty, failure, signed out, restricted, notices for done, already done, changed, gone, uncertain), confirm checkbox and dialog, plain explanation of Disconnect versus deleting inside an app; links from `/apps`, the account menu and `/identity`; history shows "App disconnected". Checkbox targets in confirm forms raised to 24 px (WCAG 2.5.8). Peer guide section 15.
- **Checks (local, PostgreSQL 16).** API `tsc` passed; `node --test test/*.test.ts` 335 of 335 passed with `TEST_DATABASE_URL`; the new file and migration, history and runtime-role tests also passed with `TEST_RUNTIME_ROLE=1` (13 of 13). Web `tsc` passed; 350 of 350 tests passed; `next build` passed; `infra/scripts/ui-browser-smoke.mjs` with axe-core 4.11.0 passed every check, including `/apps/connected` at 320–1920 px and light/dark WCAG. Hosted CI is in the pull request.
- **Staging, signed in, read only (13 December 2026 about 17:55 UTC, owner's own sign-in in the built-in browser; nothing saved or changed).** `/identity` on staging shows the PR 180 "Account settings" section and its link opens the console. The console (stock Keycloak look, title "Account Management") offers: Personal info with username locked and email, first and last name editable; Signing in with password "Update" and an authenticator app (not set up), no passkeys; Device activity listing the signed-in browser with clients and expiry; Applications listing only AccessLobby's own clients. Not tried: saving a changed email (whether it re-verifies) or setting up an authenticator. `/identity` named "passkeys" although none are offered; corrected here.
- **Not checked.** Any deployed environment. A real peer's reaction to an ended receipt after Disconnect.
- **Next action.** Owner review and merge in the coordinator's slot. On staging: sign in to a peer, see it on `/apps/connected`, disconnect, confirm the peer signs out on its next receipt check and keeps its data, then sign in again and see it return.


# Shared design tokens for the web app, sign-in pages and emails

**13 December 2026 UTC · No issue (Chameleon UI guide gap: one role-semantic token set, CT-01) · Branch `claude/project-thread-ow1xe0` from main `38d0e35` · Source only, not deployed**

- **Why.** The web app (`style.css`, primary `#0d5ae5`) and the Keycloak theme (`accesslobby.css`, `#1558d6`) kept separate raw colour sets that drifted, and emails hard-coded a third copy. Input edges used decorative borders under 3:1 (WCAG 1.4.11), the web dark mode kept a light-mode red for errors, and `refinement.css` overrode three colours only for the manual dark switch, not for the system setting.
- **Change.** One source, `design/tokens.json`: 24 role-named colours (light and dark), radii, touch target and font stacks, plus the contrast pairs that must pass AA. `infra/scripts/design_tokens.py` writes `apps/web/app/tokens.css`, `login/resources/css/tokens.css` and `email/html/accesslobby-tokens.ftl` (plain values for inline email styles); `--check` fails when stale or when a pair falls below AA. Existing short names (`--primary`, `--al-blue` and so on) stay as aliases of the tokens, so no component rule changed except form-control borders (now `--color-border-control`) and sign-in links (now the accent text token, so dark-mode links stay readable when buttons use the fill colour). The sign-in stylesheet list carries `tokens.css?v=<hash>` before `accesslobby.css?v=<hash>`.
- **Visible differences.** The owner chose (13 December, 17:32 UTC) to keep both blues: the web app stays `#0d5ae5`, sign-in pages and emails stay `#1558d6` (dark `#6f9dff` with dark button text), through a `signin` value on the blue roles. Sign-in and emails take the shared neutrals (slightly different greys); input edges are darker in both apps; dark-mode error red in the web app is `#ff8a8a`.
- **Local evidence.** `test_design_tokens.py` 7/7 and `test_keycloak_theme.py` 12/12; `design_tokens.py --check` exit 0; `pnpm --filter ./apps/web build` passed; computed styles on `/help` in Chromium resolve every alias in light and dark; all five HTML and the text email templates rendered with FreeMarker 2.3.33 and contain only token values; a static mock of the sign-in markup with both stylesheets shows the colours in both modes (PatternFly not loaded, so layout not judged).
- **Not checked.** Real Keycloak pages and real mail clients; the native recovery smoke in CI renders both emails against a real engine.
- **Next action.** Hosted CI, merge in the coordinator's slot, then check the sign-in page and a verification email in light and dark on new staging.


# Activation runner pin follows the current provisioner

**13 December 2026 UTC · Relates to [issue 8](https://github.com/WB-DevWorld/AccessLobby/issues/8) · Branch `claude/project-thread-4ln6pj` from main `6a7b837` · Source only**

- **Why.** Activating `poii-staging` on new staging: the go-live thread found that `run-reviewed-activation.mjs` pins the compiled `provision-app.js` at `129cca64…`, while the `a36ac04` API image holds `1c45e80b…`, so the runner refuses before doing anything.
- **Cause.** `2e9f5c5` (1 December) changed `apps/api/src/provision-app.ts` after the pin was set in `71068ab` (30 November). The change only tightens `matchesClient`: it refuses a client with more than one audience-writing mapper and checks the mapper's name and protocol. Nothing else in the file changed.
- **Reproduced.** Built `apps/api` with the locked TypeScript 5.9.3 at `71068ab` and at `6a7b837`: `provision-app.js` is `129cca64…` and `1c45e80b4a9914f904844be58eaee605d773e1b648e2e524baa42780cf149320` respectively; `activation-worker.js` is `ecde548e…` at both, matching the existing worker pin.
- **Change.** Provisioner pin updated in `infra/scripts/run-reviewed-activation.mjs` and the runbook. The runner accepts exactly two provisioner builds, the current one and `129cca64…`, because the `native-operator` CI fixtures run the reviewed 28–30 November API images, which hold the earlier build; the first push failed those two jobs with the single new pin. New `infra/scripts/check-activation-pins.mjs`, run in CI right after `pnpm build`, fails when either compiled file stops matching its pin (checked: exit 1 with the old pin, exit 0 with the new one).
- **Checks.** `run-reviewed-activation.test.mjs` 19/19; `test_project_memory.py`; `git diff --check`.
- **Not done.** No activation was run. The native driver's own image check is unchanged.
- **Next action.** Merge in the coordinator's slot; then the go-live thread activates `poii-staging` after the first-party review.

# Production pilot host: own OVH d2-8 (assessment and owner decision)

**13 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `claude/project-thread-a5x4w8` · Docs only, nothing provisioned or deployed**

- **Assessment (read-only).** Repository at `bf888d6` (caps in `compose.dokploy.yaml`, go-live runbook sections 2, 6 and 9) and current provider pages from 13 December. The d2-8 fits with about 1.7 GiB of about 7.6 GiB spare in the worst case, but it is OVH's test and development range: shared 2 GHz Haswell cores, a 99.95% SLA, 50 GB of disk, and no larger d2 to resize to. [Report](https://claude.ai/artifact/Y3JV4YWGCRGG71Tvhi5Fei).
- **Owner decisions, 16:20 and 16:28 UTC.** Pilot only on its own d2-8, deployed from the existing Dokploy panel as a remote server (as with Nextcloud) ([HOST-001](docs/handoff/DECISIONS_LOG.md#host-001)). The deploy prepared on the shared host is paused.
- **Not done.** No instance ordered, no remote server added, no DNS changed. The shared-host production Dokploy service still exists, undeployed.
- **Next action.** The owner orders the d2-8 outside GRA and adds it as a Dokploy remote server, then follows go-live runbook section 6 (see its HOST-001 note) and section 9.

# POII sign-in brief and registration runbook

**13 December 2026 UTC · Relates to [issue 8](https://github.com/WB-DevWorld/AccessLobby/issues/8) · Branch `claude/project-thread-4ln6pj` from main `bf888d6` · Docs only**

- **Why.** Owner request of 13 December 2026: POII should start using AccessLobby for sign-in; prepare what the POII sessions need, and the AccessLobby side in a form this project can carry out later.
- **Read.** POII main `1e07a02` (ADR-0012, ADR-0016, its registration request, `.env.example`, live facts), Matlao in ContentDomains main `b3d542c` (`apps/api/src/auth/README.md`), and this repository's peer guide, contract, onboarding, client secret runbook, ADR 028 to 030 and 032.
- **Found.** POII has a Better Auth plugin for AccessLobby: Code + PKCE, pinned issuer, token and `/v1/me` checks, explicit owner-only linking, a verified back-channel endpoint. It does not use session receipts, `/v1/application-entry`, refresh-token renewal, `email_verified`, `max_age=0` on Connect or `/v1/session/end`, and its sessions last 14 days regardless of AccessLobby. POII's own "Disconnect" (unlink) clashes with ADR 032's meaning. No AccessLobby client exists for POII in any environment.
- **Change.** New [register POII runbook](docs/runbooks/register-poii.md) (values for staging and production, eleven steps, undo, evidence) and its index line; status row and checkpoint. The POII-side brief is the owner's private document "POII sign-in with AccessLobby: integration brief".
- **Checks.** `test_project_memory.py` and `git diff --check`, results in the PR.
- **Not done.** No registration, DNS, realm, secret or POII change. Nothing about POII was run or observed live.
- **Next action.** The owner answers the brief's open questions; POII implements and tests its changes; then runbook step 1 on new staging.

# API waits for the sign-in service instead of restarting

**13 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `claude/project-thread-wmv7e1` from main `bf888d6` · Source only until a release is installed**

- **Why.** On new staging the API restarted twice during the `50935c1` install: at startup it fetched the public OIDC discovery document once, with a 5-second limit, and exited if the sign-in service or its public route (Traefik, Cloudflare) was not answering yet.
- **Change.** `apps/api/src/auth.ts`: `awaitDiscovery` retries an unavailable service (refused or failed connection, timeout, any non-2xx) after 1, 2, 4 and 8 s, then every 10 s, for up to `OIDC_DISCOVERY_WAIT_SECONDS` (default 180, 0–900, `config.ts`). Each wait writes one JSON line, `oidc.discovery_waiting` with the attempt, the failure kind (for example `HTTP 404` or `EAI_AGAIN`, never the address) and the next delay, then `oidc.discovery_ready` with the attempts and time waited. A wrong issuer or key origin still fails at once. After the deadline the API exits as before. The 180 s default matches the `api` health check's start period from PR 190.
- **Checks.** New `apps/api/test/discovery-wait.test.ts` (5 tests: recovery after refused connection, 404 and 502; backoff and deadline; mismatches fail without waiting; zero wait tries once; the setting's bounds). `auth.test.ts` still passes; API typecheck clean. Local Docker stack with the public route (a TLS front standing in for Traefik) stopped for 40 s: main's API restarted 8 times, this API 0 times, with 6 waiting lines, then `oidc.discovery_ready` after 7 attempts and 47 s.
- **Next action.** Hosted CI, merge in the coordinator's slot after 191 and 192, publish, install on new staging, then the API's restart count stays 0 and its log shows either no waiting lines or a short run of them ending in `oidc.discovery_ready`.

# Production prepared on 13 December; new staging on 50935c1

**13 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `docs/production-prep-20261213` · Records operations; production not deployed**

- **New staging, 07:06 UTC.** Installed release `50935c1` (PRs 187, 188, 189) after a checksum-verified on-host backup. Digests from publish run 49077928183. Migrate exit 0, 20 migrations (latest 022), persons, IAM users, clients and roles unchanged; preflights 11/11, 14/14 with `--check-auth-pages`, PWA 11/11. Both sign-in icons carry `?v=` hashes and match the source; the API returns CSP, referrer-policy, nosniff and frame-options on 200, 401 and 204, without `X-Powered-By`. Not checked: the new server-error log line. Rollback target `9a81c4b`.
- **Follow-up from that install.** The four app containers have no health check, and the API restarted twice at startup while IAM came up. Worth adding health checks and a wait for IAM.
- **Production, owner-guided (14:04–15:40 UTC).** A new Dokploy project and compose service from `main` with `./compose.dokploy.yaml`, autodeploy off, never deployed. Environment follows the production column of the [go-live runbook](docs/runbooks/go-live-accesslobby-com.md) section 3: release `50935c1` digests, sign-up, verification and reset `false`, `WEB_SEARCH_INDEXING=allow`, `OPERATOR_MFA_REQUIRED=false`, and five fresh secrets entered by the owner (format checked without reading values). The realm was rendered from main for `app`/`api` and mounted at `keycloak-import/accesslobby-first-party-realm.json` (no users, no secrets). Domains: `app` → web:3000, `api` → api:3001, `accounts` → iam-gateway:8080, HTTPS with Let's Encrypt. A new off-host backup destination for this environment passed Dokploy's connection test; the old destination pointed at a bucket that does not exist. Email alerts for build errors, backups and restarts passed a test on SMTP port 587 (465 does not connect from this host).
- **Host checks, production.** Memory leaves about 4 GB at the 4.4 GiB worst case; disk 53%; DNS for the three names resolves to Cloudflare; Dokploy database and configuration backed up on-host with checksums (not restore-tested; settings are encrypted with a key outside that backup, so the owner keeps the secrets in a password manager). Pulling the four images is refused with root's own registry login on the host, but Dokploy's own saved login (the one POII already uses, user `wbdevworld`) pulled all four at 15:48 UTC; deploys use Dokploy's login, so no token change was needed. POII and AccessLobby now depend on that one token.
- **Hardening, both hosts (owner's written yes, 15:30 UTC).** 2 GB swap and `vm.swappiness=10` added on both. Port 11000 was already blocked on production. Cloudflare-only origin rules were **skipped**: 13 hostnames on the two hosts are not proxied and would go offline. SSH settings unchanged. Before-copies are kept privately on each host.
- **Cloudflare.** The owner set Browser Cache TTL to "Respect Existing Headers"; staging's manifest now keeps `max-age=0`.
- **Owner decisions.** Admin authenticator codes on production right after launch; SSH password logins stay.
- **Next action.** The owner's explicit yes, then the first production deploy, smoke tests and a private sign-in test; schedule the production database backups; Keycloak SMTP on port 587, then the sign-up, verification and reset switches; admin accounts and authenticator codes; set `ACCESSLOBBY_PRODUCTION_UPTIME=true`; restore test.

# Health checks for every long-running container

**13 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `claude/project-thread-wmv7e1` from main `50935c1` · Source only until a release is installed**

- **Why.** Follow-up from the production-readiness audit: on new staging the four app containers had no health checks, so Docker, Dokploy and Traefik could not tell a starting or broken container from a working one.
- **Change (`compose.dokploy.yaml`).** `iam`: management port `/health/ready` over bash `/dev/tcp` (the image has no curl or wget), every 15 s, start period 180 s. `iam-gateway`: the realm discovery document through the gateway itself (busybox `wget`), every 10 s. `api`: `/health/ready` (answers and queries the database) with Node `fetch`, every 10 s, start period 180 s. `web`: `/robots.txt` with Node `fetch`, every 10 s. Order now waits on health: `iam-gateway` on a healthy `iam`; `api` on a healthy `iam-gateway`; `web` on a healthy `api`. Traefik routes only to healthy containers. CI's Compose validation asserts the checks and the order; the go-live runbook's deploy step describes them.
- **Local evidence (Docker 29.9.3, Keycloak 26.8.2 from Docker Hub with the theme, locally built API and web, a TLS front standing in for Traefik).** With main's Compose all services started (API restarts 0 here, because the local route is instant). With this Compose `docker compose up -d` waited on each health stage and finished in 72 s; all six long-running services reported `healthy`, 0 restarts, every probe exit 0. Negative probes: Keycloak `/health/missing` exit 1; API with `identity-db` stopped exit 1; gateway with `iam` stopped exit 1 (timeout).
- **Not checked.** The Dokploy host's own Docker and Traefik versions; the staging install shows that.
- **Next action.** Hosted CI, merge in the coordinator's slot, publish, install on new staging, then `docker ps` shows `(healthy)` for `iam`, `iam-gateway`, `api` and `web`.

# Real cause of the private IAM console CI failures: host network churn

**13 December 2026 UTC · No issue (CI reliability of the `private-iam-console` release gate) · Branch `claude/project-thread-2t4mnt` · Source only, not deployed**

- **Evidence.** Main `891da5a`, run 49071613594, failed at `trusted_browser_login_redirect` after PR 188. Its `failureEvidence` line: page still on the master console with `readyState` complete, one main-frame navigation, 7 same-origin requests, none in flight, no runtime error, no HTTP error, proxy and services healthy, and exactly one failed request with `net::ERR_NETWORK_CHANGED`.
- **Cause.** The two private proxies are started with Docker Compose just before Chromium launches. Their new bridges and veth pairs finish IPv6 address setup a moment later; Chromium on Linux sees the address change and aborts requests in flight with `ERR_NETWORK_CHANGED`. The Keycloak console does not retry that request, so it never sends itself to the sign-in page. PR 188's earlier theory (a script redirect interrupting the load wait) was wrong for this failure. The two earlier failures (navigation and login-form phases) had no evidence line, so they are likely but not proven to be the same cause.
- **Change.** New `infra/private-iam/host-network.mjs`: before the browser starts, the smoke waits (up to 30 s, never failing) for 4 reads in a row with the same address set and no tentative IPv6 address (`/proc/net/if_inet6` flag 0x40). If the console still stalls and the browser reported `ERR_NETWORK_CHANGED` during that load, the console gets one fresh load; any other stall still fails. The log line and the result line now carry `hostNetworkSettle` and `networkChangeRetries`.
- **Checks.** `node --test` for connect proxy, diagnostics and host network: 22 of 22 pass. Local real smoke (Docker, Keycloak 26.8.2): passed, settle 1.5 s, 0 retries. This container has no `/proc/net/if_inet6` and the retry path could not be triggered locally; hosted CI is the proof.
- **Next action.** Hosted CI on this PR, then merge in the coordinator's slot and watch the main run's `hostNetworkSettle` and `networkChangeRetries` fields.

# Versioned sign-in tab icons; PR 186 verified on new staging

**13 December 2026 UTC · Relates to [issue 27](https://github.com/WB-DevWorld/AccessLobby/issues/27) · Branch `claude/project-thread-2t4mnt` from main `891da5a` · Source only, not deployed**

- **New staging at `9a81c4b` (PRs 185 and 186), built-in browser, 05:35 UTC.** At 360 px and 1280 px: no sideways scrolling and one `h1` on `/` and `/help`; no link or button under 24 px outside running text at 1280 px. `/`, `/help`, `/privacy` and `/recovery` carry `noindex, nofollow` (indexing is not opted in on staging). `/robots.txt` answers `Disallow: /`, `/sitemap.xml` is empty, and `/favicon.ico` is 200 (it was 404). The manifest has 2 shortcuts. `/icons/*` answers `public, max-age=86400, stale-while-revalidate=604800`. The sign-in page links `accesslobby.css?v=ba7204b45903`, `img/favicon.svg` and `img/favicon.ico`, has one field frame (wrapper 1 px, input 0 px) and underlined legal links. An invalid email-link token shows "Go to AccessLobby" (44 px) to `https://staging.accesslobby.com/`. The only console errors were the built-in browser's own service worker refusal, and CSP reports caused by the check's own `DOMParser` use (reproduced on demand). They were not page faults.
- **Leftover (coordinator, 05:33 UTC).** Cloudflare still serves the old unversioned `favicon.ico` on the IAM host as a 30-day HIT.
- **Change.** `login/theme.properties` now lists the icons as keyed entries, `favicons.svg` and `favicons.ico`, each with `?v=<SHA-256 prefix>`, an explicit `type` and `favicons.order=svg,ico`. The explicit type is needed because Keycloak infers it from the file extension, which a query string hides. `test_keycloak_theme.py` fails if either hash is stale. Checked in Keycloak 26.8.2: both links render with their types and serve the repository bytes.
- **Next action.** Hosted CI, merge in the coordinator's slot after PR 187, then release.
# API response headers, incident log line, CodeQL and migration counts

**13 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Source only, not deployed**

- **Why.** Owner's production-readiness push; decision [SEC-003](docs/handoff/DECISIONS_LOG.md#sec-003).
- **Paths.** `apps/api/src/main.ts`, `infra/scripts/api-image-runtime-smoke.mjs` (header checks on 200, 401 and 404), `.github/workflows/codeql.yml` (new).
- **Local checks.** Compiled API against a stub issuer: before, `X-Powered-By: Express` and no hardening headers on a 401; after, no `X-Powered-By` and all four headers on 200, 401 and 404 and on `/v1/preview`. With the database down, `/health/ready` answered 503 and wrote one `http.server_error` line with route `/health/ready`. `actionlint` 1.7.12 passed on all workflows; `infra/scripts` 315 OK; API typecheck passed.
- **Migration counts (launch review A26).** Six fixtures asserted exactly 20 migrations, so every new migration conflicted in six files. They now require at least the 20 reviewed ones and compare applied counts with the manifest itself: `api-image-runtime-smoke.mjs`, `request-budgets-smoke.mjs`, `iam-privileged-mfa-api.mjs`, `iam-database-recovery.mjs`, `infra/operations/ci_postgres_backup.py`, `apps/api/test/migration-runner.integration.test.ts` (5/5 locally); `infra/operations` OK.
- **API image smoke diagnosis.** On main `e1f33f1` attempt 1 the smoke took 30.6 s instead of about 2 s and failed as `private_cli`: one CLI container hit the script's 30-second kill timer (the re-run passed in 3 s, with no API change since `7dc77f6`). The failure phase now names the tool and adds `:timeout` when the timer killed it.
- **Next action.** Hosted CI (the image smoke checks the headers on the real image); review CodeQL's first results, then decide whether to add it to the merge gate.

# Private IAM console check: no load-state race, readable failures

**13 December 2026 UTC · No issue (CI reliability) · Branch `claude/project-thread-2t4mnt` from main `9a81c4b` · CI only, nothing deployed**

- **Problem.** `private-iam-console` failed on `bd54559`, on PR 184 head `281f851` (job 150888672016, phase `trusted_browser_console_navigation`, whole smoke 37 s) and on main `fd07232` (job 150931148365, phase `trusted_browser_login_form`, 87 s); each passed on re-run. The 37 s failure is far below the 60 s navigation timeout, so it was not a timeout. The job log showed only the phase; the report artifact sits on Azure blob storage, which this session cannot reach.
- **Likely cause (not proven).** The admin console redirects itself to the master sign-in with script. `page.goto(..., { waitUntil: 'domcontentloaded' })` throws "interrupted by another navigation" when that redirect starts before DOMContentLoaded. The same pattern was used for the post-sign-in reload and the post-sign-out visit.
- **Change.** `private-iam-console-live-smoke.mjs` waits for the first response (`commit`), then for the master authorization or login-actions address (90 s), then for the form (60 s). The reload and the post-sign-out visit also wait for `commit`. On failure it prints one `failureEvidence` line built from already-sanitized report fields: phase, Playwright error class, page location category (never the URL), ready state, main-frame navigations, in-flight same-origin requests, proxy tunnel counters and container states. New `infra/private-iam/test_diagnostics.mjs` (3 tests, run in CI with the proxy tests) checks that no URL, query or extra field leaks and that the page probe is bounded.
- **Local checks (Docker, Keycloak 26.8.2 from Docker Hub with the theme, nginx base as the gateway image).** Before the change 9 of 9 runs passed (28 s each), so the race did not reproduce here. After the change 6 of 6 passed. A forced failure (missing field, 5 s) printed the evidence line with `master_authorization`, `readyState: complete` and no URL or secret.
- **Next action.** Hosted CI, merge in the coordinator's slot. If the check fails again, read the `failureEvidence` line in the job log before re-running.

# Local times, operator tables, wide screens, search rules and icons

**13 December 2026 UTC · Relates to [issue 27](https://github.com/WB-DevWorld/AccessLobby/issues/27) · Branch `claude/project-thread-2t4mnt` from main `e1f33f1` · Source only, not deployed**

- **Local times on account pages.** `components/local-time.tsx` shows a UTC time on the server, then the visitor's own time zone and format after hydration, with the UTC value in `title` and `dateTime`. Used on security, sign-in history, app access, personal and organizations, invitations and organization pages. Operator pages and app-owner grants keep UTC on purpose (operators compare times across people). `test/local-time.test.ts` covers the UTC text, date-only form and invalid input.
- **Operator console (real API and Postgres 16, 17 routes at 320, 390, 768, 1024, 1366, 1920 and 2560 px).** All 200, one `h1`, no sideways scrolling. Fixed: table text links (21 px) and the operators `summary` (22 px) now meet the 24 px target size; the search form's "Status" label now sits above its select instead of beside the search box.
- **Wide screens (up to 3440 px).** The header now lines up with the centred content above 1500 px; the account sign-out row is vertically centred.
- **Search engines.** New `app/robots.ts` and `app/sitemap.ts`, and the layout sets `noindex, nofollow` on public pages unless `WEB_SEARCH_INDEXING=allow`. Private pages keep their own `noindex`. Staging and any unset deployment answer `Disallow: /` and an empty sitemap. With `allow`, `/`, `/help` and `/privacy` are indexable and listed in the sitemap, and `/auth/`, `/admin/` and `/sign-out` are disallowed. Both modes were checked against the production build. Compose passes the setting through with an empty default; CI asserts the default. Decision [SEO-001](docs/handoff/DECISIONS_LOG.md#seo-001).
- **Icons and install.** `app/favicon.ico` (16, 32 and 48 px from the 512 px icon) ends the `/favicon.ico` 404; the SVG mark is now a listed icon. The manifest declares `lang`, `dir` and two shortcuts (account, security). `/icons/*` caches for a day with a week of stale-while-revalidate.
- **Sign-in error pages always offer a next step.** New `login/error.ftl` (derived from Keycloak 26.8.2 base, Apache-2.0): "Back to the app" when Keycloak knows the app's address, otherwise "Go to AccessLobby" to the website home (the reviewed `appLogoOrigin`), as a full-width 44 px primary button. Before, an invalid or expired email link ended on a page with no action. Checked in Keycloak 26.8.2 (Docker Hub image, theme mounted) at 375 and 1280 px, light and dark: invalid action token shows the home link, an unregistered redirect shows the app link, no sideways scrolling, and the page links `accesslobby.css?v=<hash>` that serves the same bytes as the repository file. `verify-theme-browser.mjs` now requires one next-step link of at least 24 px on the error page.
- **Sign-in tab icon.** The login theme never listed favicons, so sign-in pages showed Keycloak's own `favicon.ico` (seen on new staging at `e1f33f1`). `theme.properties` now sets `favicons=img/favicon.svg img/favicon.ico`, and the theme ships its own `favicon.ico` (same file as the web app's). Checked in Keycloak 26.8.2: both links render and serve the repository bytes. `test_keycloak_theme.py` covers it.
- **Staging before this change (new staging at `1ace069`, built-in browser, 02:30 UTC).** `/`, `/help` and `/privacy` had no robots meta, so staging was indexable; `/robots.txt` is Cloudflare's managed content-signals file, which Cloudflare puts in front of the origin's; `/favicon.ico` was 404 (two console errors per page); `/icons/*` got Cloudflare's default `max-age=14400`. Service worker registration fails in the built-in browser with "An unknown error occurred when fetching the script" on new staging and on old staging (no Cloudflare) alike, so it is a limit of that browser, not of staging; `pwa-browser-smoke.mjs` in CI remains the service worker evidence.
- **Checks.** `tsc --noEmit` clean; web tests 345/345; `next build` passed; `ui-browser-smoke.mjs` with `CI=1` and axe-core 4.11.0 passed.
- **Next action.** Hosted CI, merge in the coordinator's slot, release. On production only, set `WEB_SEARCH_INDEXING=allow` once the owner wants the public pages in search results.

# API database access without schema rights

**13 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `claude/project-thread-sd6dc2` · Source only, not deployed**

- **Why.** Launch review A18; decision [SEC-002](docs/handoff/DECISIONS_LOG.md#sec-002).
- **Paths.** `apps/api/src/runtime-role.ts` (new), `apps/api/src/migrate.ts`, `compose.dokploy.yaml` (`migrate` and `api` environment), `apps/api/test/isolated-database.ts` (`TEST_RUNTIME_ROLE=1`), `apps/api/test/runtime-role.integration.test.ts`, `.github/workflows/ci.yml`, go-live runbook variable table.
- **Local checks (PostgreSQL 16).** API suite 331/331 as owner and 331/331 with `TEST_RUNTIME_ROLE=1`; compiled `migrate.js` created the role twice on a fresh database and refused a short password before any migration; the role was refused `CREATE TABLE`, `TRUNCATE`, history `DELETE` and the ledger; `docker compose config` keeps the owner URL when the new variables are unset.
- **Next action.** On new staging, after a release with this change: set `IDENTITY_DB_RUNTIME_USER=accesslobby_api`, a fresh `IDENTITY_DB_RUNTIME_PASSWORD` and `API_DATABASE_URL`, deploy with a backup first, check `migrate` reports `runtimeRole`, then the 11/11 and 14/14 preflights.

# Sign-up limit for shared addresses and fresh sign-in styles

**13 December 2026 UTC · Relates to [issue 25](https://github.com/WB-DevWorld/AccessLobby/issues/25) · Branch `claude/project-thread-2t4mnt` from main `1ace069` · Source only, not deployed**

- **Why.** Decision [SEC-002](docs/handoff/DECISIONS_LOG.md#sec-002). Mobile networks often put many unrelated people behind one carrier address, and a launch event can do the same on one Wi-Fi. The old limit of 10 sign-up posts a minute (burst 10) would refuse the 12th quick sign-up from that address.
- **Staging (new staging at `3dc4fca`, built-in browser, 01:33 UTC).** Six blank reset posts were accepted, then 429 with the "Too many attempts" page and `Retry-After: 60`, so the gateway limits are live. Responses carry `server: cloudflare` and `cf-ray`. Per-client keying through `CF-Connecting-IP` is not proven (it needs a second public address or a gateway log line; the coordinator asked the go-live thread). A weak-password refusal is not tested (it needs a real inbox and an account an operator can delete), so it stays with the owner.
- **Change.** `infra/iam-gateway/default.conf`: sign-up per address 20 a minute, burst 20. The 120-a-minute overall ceiling, reset (5) and password (30) limits are unchanged. `registration_gate_smoke.py` now expects 20 accepted sign-up posts before 429.
- **Local checks.** `registration_gate_smoke.py` passed against `nginx:1.31.10-alpine-slim` with Docker: 429 after each burst, no spill to another visitor, ordinary pages unaffected.
- **Stale sign-in stylesheet (found 13 December 2026 01:55 UTC, built-in browser).** New staging served PR 181's templates (legal links in `footer.ftl`) with the previous `accesslobby.css`: the response at `/resources/hc9ag/login/accesslobby/css/accesslobby.css` had `cf-cache-status: HIT`, `age: 14545` and Keycloak's `cache-control: max-age=2592000`, while the same URL with a query string returned the current file. Keycloak's resource version (`hc9ag`) only changes with the engine, so every theme release kept the old stylesheet at Cloudflare and in browsers for up to 30 days, and the legal links on the error page showed unstyled. The gateway now answers our own theme files (`/resources/*/{login,email,account}/accesslobby/`) with `Cache-Control: public, max-age=300`; engine and vendor files keep Keycloak's caching. `registration_gate_smoke.py` checks both and failed against the previous gateway file. Copies already at Cloudflare keep their 30-day lifetime, so a one-time purge of `stagingiam.accesslobby.com/resources/` (and later the production IAM host) is still needed: Cloudflare access, owner or operator. Lasting fix: the stylesheet link now carries `?v=<first 12 hex of its SHA-256>` (`login/theme.properties`); `test_keycloak_theme.py` fails when the CSS changes without the hash (checked by appending a line: 1 failure), and `keycloak-theme.yml` checks that the rendered sign-in page links the versioned file and that it serves the same bytes. Old staging (`iam.accesslobby.realjanelove.com`, 13 December 02:25 UTC) is not behind Cloudflare: its `/resources/gk7np/.../accesslobby.css` is the same 9,430 bytes with and without a cache-busting query, so it is not stale now, but returning browsers there could keep a stylesheet for 30 days after a future theme release until it runs this release.
- **Next action.** Hosted CI, merge in the coordinator's slot, release; then 22 blank sign-up posts from one browser on staging should give 21 accepted and then 429; after a Cloudflare purge, the theme CSS answers `max-age=300` and the error page's legal links are styled.

# Both staging services updated; new staging runs 3dc4fca

**13 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) and [issue 25](https://github.com/WB-DevWorld/AccessLobby/issues/25) · Staging evidence, no production**

- **Old staging (realjanelove.com names, used by Matlao).** The owner approved, and `59493cf` was installed at 22:40–22:42 UTC on 12 December after a fresh database backup. Read back at 22:43 UTC: migrate exited 0 (20 recorded, latest `022`); 18 persons, 8 applications, 19 IAM users and 23 clients, as before; sessions 1800/36000 s; remember-me 2592000 s. Preflights passed: 11/11, 14/14 with `--check-auth-pages`, PWA 11/11. Password reset stays off there, as before. Matlao's Edge-closed and sleep tests are still pending.
- **Releases.** PRs 177, 174, 175, 179 and 178 merged 22:57–23:43 UTC. At `bd54559`, CI's `private-iam-console` browser check failed once (`trusted_browser_console_navigation`). It had passed on `7565e69`, and 178 changed only records. One re-run passed. Publish run 49044002084 passed images, audit and durable evidence, the first evidence job to finish cleanly since PR 174's fix. `3dc4fca` (PR 181) published in run 49050060897. The automatic staging promotion ran only its candidate job; install was skipped.
- **New staging (accesslobby.com names).** Each install was preceded by a fresh backup of both databases with verified checksums. These backups are on-host only and have not been test-restored.
  - `bd54559` at 00:29 UTC: migrate exited 0 with `platform_owner` and `platform_admin` rows present, the first live proof of PR 177's fix.
  - `3dc4fca` at 01:27 UTC: migrate exited 0, 20 migrations (latest `022`); 4 persons, 0 applications, 5 IAM users, 15 clients, roles unchanged. Realm `passwordPolicy` is `length(12) and maxLength(128) and notUsername and notEmail`, `eventsExpiration` 7776000, `adminEventsEnabled` true (details false). `iam-config` exited 0 with `terms_required=false password_policy=set events_days=90 admin_events=true`. Preflights passed: 11/11, 14/14 with `--check-auth-pages`, PWA 11/11.
- **Rollback limit.** New staging's database now holds owner and admin grants, so `59493cf` and `1c877b0` cannot be deployed there, because their migrate step fails. `bd54559` remains a compatible rollback.
- **Not yet tested.** A weak-password sign-up refusal, a rate-limit 429 and whether `CF-Connecting-IP` reaches the gateway. The gateway's per-address limits are shared by people behind one public address, which needs review before group onboarding. Also not yet checked: the new legal and footer pages in a browser, and the branded test email (the owner sends it).
- **Next action.** Off-host backups with a restore test, external uptime alerts, the production service and host hardening. All need owner inputs, listed in the project thread.

# Every screen size: accessibility faults, phone text and CI checks

**13 December 2026 UTC · Relates to [issue 27](https://github.com/WB-DevWorld/AccessLobby/issues/27) · Branch `claude/project-thread-2t4mnt` from main `3dc4fca` · Source only, not deployed**

- **Why.** Owner request of 13 December 2026: test every screen size in code and in a browser and fix what does not need her. Decision [UIQ-001](docs/handoff/DECISIONS_LOG.md#uiq-001).
- **Sweep (local, synthetic API from `ui-browser-smoke.mjs`).** 25 public and account pages at 320, 360, 390, 414, 600, 768, 820, 1024, 1280, 1440 and 1920 px, light and dark (299 page loads), with axe-core WCAG 2.0–2.2 A/AA and best-practice rules at 390 and 1280 px. No page scrolled sideways at any width. Found: the header context switch's accessible name did not contain its visible text (WCAG 2.5.3, every account page); `aria-label` on plain `div` pagination groups (12 pages, ignored by screen readers); state panels jumped from `h1` to `h3` (`/security`, `/security/history`, `/apps/access`); a link inside running text on `/identity` distinguished by colour only (WCAG 1.4.1); phone navigation labels at 10.4–10.9 px and landing illustration text at 9–10 px; standalone text links 20 px tall.
- **Change.** `components/app-shell.tsx` (name starts with the visible text), `components/ui.tsx` (`AvailabilityPanel` uses `h2`), `role="group"` on 12 pagination groups, `app/identity/page.tsx` + `.inline-text-link` (underlined), `style.css`/`refinement.css` (phone nav and labels at least 12 px, illustration text 12 px, text links at least 24 px tall). `infra/scripts/ui-browser-smoke.mjs` now always runs axe in CI (`ci.yml` installs `axe-core` 4.11.0 outside the workspace, because the migration rehearsal requires an unchanged lockfile; the smoke refuses to run in CI without it) and a new check loads 16 pages at 320, 390, 768, 1024 and 1920 px and fails on sideways scrolling, more or fewer than one `h1`, targets under 24 px or text under 11 px.
- **Local checks.** Sweep after the fix: 0 axe violations, 0 overflow, 0 targets under 24 px. `ui-browser-smoke.mjs` 17/17 passed with axe on. `pnpm -C apps/web test` 342/342; `tsc` passed; `next build` passed. Lighthouse 12 (mobile, local): performance 98–99, accessibility 100 after the fix, best practices 100 on `/`, `/account`, `/apps`.
- **Not checked.** Operator pages render only their "could not be checked" state with this fixture; their layout is covered by `operator-console-smoke.mjs` with a real API. Keycloak sign-in pages are covered separately below when checked. Real phones and screen readers were not used.
- **Sign-in pages (staging, built-in browser, signed out, 13 December 2026 about 01:30 UTC).** `staging.accesslobby.com` at 375 px matched the local sweep (no overflow; the illustration text at 9–10 px fixed above). On `stagingiam.accesslobby.com` sign-in and sign-up, every field showed two borders and a grey underline, because the theme styled both PatternFly's `.pf-v5-c-form-control` wrapper (which draws its own frame and an `::after` underline) and the input; the password field and its show button did not join; fields were 46 px apart because the theme's group margin added to the form's 24 px grid gap; "* Required fields" touched the first label. Fixed in `infra/keycloak/themes/accesslobby/login/resources/css/accesslobby.css` (frame on the wrapper only, joined password control, 17.6 px spacing, error colour on the wrapper). The new rules were injected into the live staging pages and checked at 375 px and 1024 px, light and dark, with focus on the password field; nothing was submitted. `test_keycloak_theme.py` passed. The engine-rendered theme check runs in hosted CI.
- **Next action.** Hosted CI, merge in the coordinator's slot, release, then load `staging.accesslobby.com` at 360 and 1280 px and confirm the phone navigation labels read at 12 px, and open sign-in and sign-up at 375 px to confirm one frame per field.

# Account pages stay signed in past the 15-minute token

**13 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `claude/project-thread-sd6dc2` · Source only, not deployed**

- **Why.** Launch review item A13; decision [SES-005](docs/handoff/DECISIONS_LOG.md#ses-005).
- **Paths.** `apps/web/lib/oidc.ts` (`renew` intent sets `prompt=none`; `sessionCookieSeconds`), `apps/web/app/auth/login/route.ts` (renew needs a valid account return), `apps/web/app/auth/callback/route.ts` (refused renewal returns quietly; 30-day cookie), `apps/web/proxy.ts` (expired envelope on an account page renews; operator pages do not); tests `account-proxy-continuation.test.ts`, `auth-callback-navigation.test.ts`, `account-continuation.test.ts`.
- **Local checks.** `pnpm -C apps/web test` 341/341 (338 on main); `pnpm typecheck` passed; `next build` passed. `infra/scripts/round14-account-browser-smoke.mjs` now expects the quiet renewal (refused, then accepted); it failed on the first CI run with the old expectation, failed locally the same way, and passes locally after the update. Only browser navigations renew, so the non-browser expiry checks in `production-receipt-failure.mjs` and `operator-round5-receipts-smoke.mjs` keep their signed-out page.
- **Not checked.** No real Keycloak here, so `prompt=none` against the engine runs only after release.
- **Next action.** After release on new staging: sign in, wait 16 minutes, open `/security`; expect the page with no sign-in prompt. In a fresh browser without "Keep me signed in", expect the normal signed-out page with no error.

# Password rules, sign-up limits, longer sign-in records and legal links

**13 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) and [issue 25](https://github.com/WB-DevWorld/AccessLobby/issues/25) · Branch `claude/project-thread-sd6dc2` from main `bd54559` · Source only, not deployed**

- **Why.** Launch review items A3, A4, A8 and A17; decision [SEC-001](docs/handoff/DECISIONS_LOG.md#sec-001).
- **Paths.** `infra/keycloak/realm.template.json`, `infra/keycloak/reconcile-realm.sh` (password policy, 90-day events, admin events, terms step behind `IAM_TERMS_ACCEPTANCE_REQUIRED`), `infra/iam-gateway/default.conf` (limits and a 429 page), login theme `footer.ftl`, `register-commons.ftl`, `template.ftl` (direct sign-up note), `messages_en.properties`, `accesslobby.css`; the three Compose files, `.env.example`, `ci.yml`; tests `infra/scripts/test_realm_account_safety.py`, `test_own_authentication_policy.py` (fake flow reads), `registration_gate_smoke.py` (limit checks).
- **Local checks.** `infra/scripts` unittest discovery 315 OK (303 on main); `infra/operations` OK; `registration_gate_smoke.py` passed against `nginx:1.31.10-alpine-slim` with Docker, including 429 after each burst, no leak to another visitor and ordinary pages unaffected; `nginx -t` passed.
- **Not checked.** No real Keycloak here (its images are not reachable from this session): the theme pages, the realm readback of the new fields and the terms step run only in hosted CI, and the terms step's `REQUIRED` path is not exercised there because the flag stays `false`.
- **Next action.** Hosted CI, merge in the coordinator's slot, release, then on new staging: read back `passwordPolicy`, `eventsExpiration=7776000` and `adminEventsEnabled=true`; try a short password (refused); see the legal links under the sign-in card. Turn on `IAM_TERMS_ACCEPTANCE_REQUIRED` only after the reviewed legal pages are saved at `/admin/legal`.

# Account settings audit and identity settings section

**12 December 2026 UTC · No issue (owner question "Are all settings in the user's account visible, useable and available to them?") · Branch `claude/project-thread-fc299f`, base `306975d` · Source only, nothing deployed**

- **Audit (source at `306975d`).** The web account area (`/account`, `/identity`, `/security`, `/apps/access`, `/contexts`, `/sign-out`, `/recovery`) had no way to change name, email or password, no two-step sign-in or passkeys (draft PR 162), no list of AccessLobby sign-ins or devices, no data download and no account deletion; `/identity` said only "Profile editing ... unavailable here". The API has no person profile, export or deletion endpoint. The realm keeps Keycloak's default `account-console` client, the gateway passes `/realms/accesslobby-first-party/account/`, and no account theme is set, so the stock console exists but nothing links to it. Keycloak's `delete_account` action is not enabled; enabling it would delete the Keycloak user without the AccessLobby person or peer mappings, so do not.
- **Staging, read-only (12 December 2026 about 23:40 UTC, built-in browser, signed out).** `staging.accesslobby.com/account` asks to sign in. `stagingiam.accesslobby.com/realms/accesslobby-first-party/account/` redirects to the AccessLobby-themed sign-in for `account-console`, showing "Keep me signed in on this device for 30 days", "Forgot your password?" and "Create account". Signed-in console pages were **not** checked (no sign-in by the agent).
- **Change.** `apps/web/app/identity/page.tsx` gains an `#account-settings` section: name, email, password, two-step sign-in and signed-in devices link to `${OIDC_ISSUER}/account/` (interim, unbranded); how the 30-day box is set and how to undo it; links to app access and recorded sessions; download and deletion shown as "Not available yet" with the per-app data boundary. Test added to `apps/web/test/identity-language.test.ts`.
- **Checks.** `apps/web`: `tsc --noEmit` passed; `node --import tsx --test test/*.test.ts` 339 of 339 passed. Hosted CI is in the pull request.
- **Next action.** Owner review. Then a signed-in check of the stock console on staging (personal info edit, password, authenticator, device activity, applications) before telling peers to link it; PR 162 and branded self-service replace the interim link.

# Branded emails for admin steps, email change and test sends

**12 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Source only, not deployed**

- **Gap.** Only the verification and password-reset emails used the AccessLobby layout. An administrator's "complete these steps" email, the email-change confirmation and the console's test email fell back to Keycloak's default wording, and the test email named the internal realm.
- **Change.** `infra/keycloak/themes/accesslobby/email/{html,text}/executeActions.ftl`, `email-update-confirmation.ftl` and `email-test.ftl` reuse `accesslobby-app.ftl`; new subjects and text in `email/messages/messages_en.properties`.
- **Checks.** Every email template, old and new, rendered in FreeMarker 2.3.34 with a stub model for a known app and an unknown app, in HTML and text. `python3 -m unittest infra.scripts.test_keycloak_theme` passed locally, including the new branding test. Keycloak itself did not render these locally (no container runtime here); hosted CI builds the image.
- **Next action.** After release, send the console's test email on new staging and confirm the AccessLobby layout.

# Release evidence cleanup no longer fails a verified release

**12 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Source only**

- **Problem.** `Publish immutable images` runs 49011913361 (`18b10e1`) and the run for `0e28fb6` failed in `durable-release-evidence`, after the evidence had been pushed and read back. Python's `TemporaryDirectory` cleanup hit `OSError: Directory not empty: objects/pack`. Git's background maintenance, started by the fetch, was still writing a pack.
- **Change.** `infra/operations/release_evidence.py`: Git runs with `maintenance.auto=false`, `gc.auto=0` and `fetch.writeCommitGraph=false`, and the scratch directory ignores cleanup errors. The push, readback and refusal rules are unchanged.
- **Checks.** `infra/operations` unittest discovery passed locally, including `test_release_evidence.py` (5 tests). Hosted CI is in the pull request.
- **Next action.** After merge, confirm that the next `Publish immutable images` run succeeds end to end.

# Updates keep working after an owner or admin is granted

**12 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `claude/project-thread-jai6uo`**

- **Fault.** Every deploy reruns every migration. `011_person_controls.sql` puts back the original four-role list before `021` widens it, so once anyone held `platform_owner` or `platform_admin`, `migrate` failed with SQLSTATE 23514 and the application services did not start. Any database with such a grant is affected, whichever release is deployed, including a rollback to an earlier image.
- **Seen on new staging.** The first owner was granted at 22:11 UTC. Deploying `59493cf` failed at 22:26:40 UTC. The failed transaction rolled back and the schema stayed at 022. Web and API were down until about 22:32 UTC, when the three containers already created for that release were started by hand. After that, 14/14 with `--check-auth-pages` and 11/11 passed on `59493cf`.
- **Change.** `apps/api/src/migration-runner.ts` leaves out that one statement from `011` once `021` is recorded. Released SQL files and the manifest hash are unchanged, because the release rehearsal requires them to stay byte-identical.
- **Local checks, Windows with PostgreSQL 17.11.** The new test in `platform-roles.integration.test.ts` failed with 23514 before the change and passes after it. The compiled `migrate.js` on a database with both roles: released code exits 1, changed code exits 0 twice and keeps both grants. API: typecheck passed, 327 of 329; the two failures are the private request-file tests, which also fail on unchanged main on this computer.
- **Not checked.** The release rehearsal stopped in its own preflight on Windows; hosted CI runs it. No environment runs this change.
- **Next action.** Pass hosted CI, merge on the owner's word and publish a release. Until a release contains this, do not redeploy a database that holds either role.

# Staging checks identify themselves

**12 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `claude/project-thread-jai6uo`**

- **Change.** `staging_preflight.py` and `pwa_staging_preflight.py` send `User-Agent: accesslobby-preflight/1.0`.
- **Why.** New staging's proxy refused Python's default name with 403 (error 1010) at 21:19 UTC. Every real check failed, while the ten checks that accept a 403 passed without reaching AccessLobby. Disregard a run where `web.home` is 403.
- **Staging evidence, source `1c877b0`.** With the same name set by a local wrapper: 11/11 and 11/11 at 21:20 UTC; after sign-up, verification and reset were turned on, 14/14 with `--check-auth-pages` and 11/11 at 21:56 UTC.
- **Owner's test.** The owner reported at 22:00 UTC that sign-up, sign-in and password reset all worked on new staging.
- **Next action.** Merge with the change above.

# Legal pages: owner details filled

**12 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Docs only**

- **Owner's answers (12 December).** Entity DesignJenius, Festac Town, Lagos, Nigeria; contact support@accesslobby.com, company contact support@designjenius.com; minimum age 18.
- **Paths.** `docs/legal/privacy-notice.md`, `docs/legal/terms-of-service.md`, `docs/legal/README.md`.
- **Still open.** Data-protection contact, governing law and courts, effective date, service providers, retention limits, transfer safeguards, legal basis and liability wording, fees, and lawyer review. Both documents stay marked DRAFT.
- **Next action.** The owner answers the remaining placeholders and arranges legal review.

# Matlao sign-up accepted on staging

**12 December 2026 UTC · Relates to [issue 25](https://github.com/WB-DevWorld/AccessLobby/issues/25) · Staging runs `8401005`**

- **Installed.** Existing staging, through Dokploy, about 17:53 UTC: API, web, gateway and IAM images from main `8401005`, pinned by digest. Keycloak moved from 26.7.4 to 26.8.2. `IAM_VERIFY_EMAIL` is now `true`, which open sign-up requires. The access-token lifetime went from 300 to 900 seconds, the approved default.
- **Before installing.** Both databases were backed up on the server. The Keycloak upgrade, realm reconciliation, migrations and API start were rehearsed on restored copies. An off-host copy of these backups was not made.
- **After installing.** User, credential, client, person and application counts were unchanged. 18 migrations are recorded, web reaches the API on the `backend` network, and public admin and SAML paths return 404.
- **Logo.** An operator added Matlao's logo at 18:41 UTC. Its live sign-in and registration pages show the logo, the name and the note that AccessLobby sends the email, checked at phone and desktop sizes.
- **New person.** The owner signed up with a new address and reported that all went well. Keycloak recorded `REGISTER` 19:29:52, `VERIFY_EMAIL` 19:31:49, `UPDATE_PASSWORD` and `LOGIN` 19:32:18. AccessLobby created an active person and Matlao a session in the same second.
- **Keycloak behaviour.** With verification on, 26.8.2 asks for the password after the email link is opened, not on the registration form.
- **Rollback.** Restore the pre-install databases before starting the 26.7.4 image. It cannot run on the upgraded database.
- **Not checked after this install.** Other apps' sign-in, shared sign-out and a replayed refresh token. Production is unchanged.
- **Next action.** Repeat this on the new staging. Do not raise the sign-in limits before 04:55 UTC on 13 December ([SES-003](docs/handoff/DECISIONS_LOG.md#ses-003)).

# Sign-up switch takes effect at the gateway

**12 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `claude/project-thread-jai6uo` · Source only, not deployed**

- **Change.** The choice saved at `/admin/registration` is enforced by the public IAM gateway and followed by the home page within seconds. See [ROLE-002](docs/handoff/DECISIONS_LOG.md#role-002) and [ADR 031 section 7](docs/adr/031-platform-roles-and-registration-control.md#7-the-sign-up-switch). No migration, no new credential.
- **Paths.** `infra/iam-gateway/default.conf`, `compose.dokploy.yaml` (internal network `registration-gate`), `apps/api/src/{platform-registration,main}.ts`, `apps/web/lib/registration.ts`, the home page, sign-in route and `/admin/registration`, `infra/scripts/registration_gate_smoke.py` and its CI step.
- **Local checks, Windows with PostgreSQL 17.11.** Web: 330/330, typecheck and production build passed. API: typecheck passed, 323 of 325; the two failures are the private request-file permission tests, which also failed on unchanged main on this computer earlier today. The real gateway configuration passed `registration_gate_smoke.py` with the stock nginx image. The staging inspection tests passed in a Linux container. The full Python suites were left to hosted CI.
- **Real engine check, local.** Keycloak 26.8.2 behind this gateway configuration with a substitute API. Open: an account was created. Closed: the registration path, the `prompt=create` form and a form loaded before closing were all refused; the same form sent to three other sign-in actions created nobody; an existing person signed in. Reopened: an account was created.
- **Not checked.** The changed pages were not viewed in a browser. No environment runs this.
- **Next action.** Pass hosted CI, then merge on the owner's word. On new staging set `PUBLIC_REGISTRATION_ENABLED=true` and `IAM_VERIFY_EMAIL=true`, then close and reopen sign-up from the console. The console needs native step-up, so the privileged MFA flow must be applied to that realm first.

# Legal documents and admin legal links

**12 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Branch `feat/legal-pages-admin-links-20261212` from main `5ca40cb`**

- **Request.** The owner asked for a privacy notice and terms, Markdown files for the admin to host, and admin link fields with anchor text, linking to the Markdown files until set. Decision [LEG-001](docs/handoff/DECISIONS_LOG.md#leg-001).
- **Paths.**
  - `docs/legal/privacy-notice.md`, `docs/legal/terms-of-service.md`, `docs/legal/README.md` (drafts; placeholders listed in the README)
  - API: `apps/api/migrations/022_platform_legal_links.sql`, `apps/api/src/legal-links.ts`, routes in `apps/api/src/main.ts`, test `apps/api/test/legal-links.integration.test.ts`
  - Web: `apps/web/lib/legal-links.ts`, `apps/web/lib/legal-link-defaults.ts`, `apps/web/app/admin/legal/`, `apps/web/app/legal/[document]/route.ts`, footer in `components/public-shell.tsx`, sidebar in `components/app-shell.tsx`, home, help and privacy pages, `/admin/legal` added to `operatorLoginReturn`, test `apps/web/test/legal-links.test.ts`
  - Migration count fixtures 17 to 18: `apps/api/test/migration-runner.integration.test.ts`, `infra/scripts/request-budgets-smoke.mjs`, `api-image-runtime-smoke.mjs`, `iam-privileged-mfa-api.mjs`, `iam-database-recovery.mjs`, `infra/operations/ci_postgres_backup.py`
  - Docs: `docs/peers/openapi.json`, `errors.md`, `README.md` section 14; `docs/runbooks/operator-console.md`; `docs/handoff/ARCHITECTURE.md` migration table
- **Local checks (this session, Node 22, PostgreSQL 16 in a disposable local cluster; CI uses Node 24 and PostgreSQL 17.11).** `pnpm install --frozen-lockfile`; `pnpm typecheck` passed; API `node --test test/*.test.ts` with `TEST_DATABASE_URL`: 324 pass, 0 fail, 0 skipped; web tests: 322 pass, 0 fail; `next build` passed; `python3 -m unittest discover -s infra/scripts -p 'test_*.py'`: 275 OK; `infra/operations`: 277 OK. The browser smokes, IAM smoke, image builds and the production migration rehearsal run only in hosted CI; results are in the PR.
- **Hosted CI.** The first push (`40530e9`) failed three checks:
  - `iam-smoke` and the application job, because two fixtures still assumed the old migration set: the ledger count in `iam-privileged-mfa-api.mjs` and the manifest pattern in `request-budgets-smoke.mjs`.
  - GitGuardian, which reported a "generic password" for a reference to the URL credential property. This was a false positive.

  Commit `37b4457` fixed all three. At `37b4457`, every check passed except GitGuardian: `verify`, application and release tests, `iam-smoke`, `iam-theme`, fast checks, native PostgreSQL, private IAM console and WordPress. GitGuardian still fails, because it still reports the earlier commit `40530e9`. No real secret is involved. The owner can mark the incident as a false positive in GitGuardian. Rewriting the branch history was not done.
- **Not done.** Keycloak login theme links (documented in `docs/legal/README.md`; PR 165 has merged its `template.ftl`; a `footer.ftl` override plus a reviewed web-origin theme property is the next step). No legal review. Nothing merged, published or deployed; no operator has saved a link.
- **Renumbered after main moved.** PR 170 took migration 020 and PR 168 took 021, so this migration is now `022_platform_legal_links` and every migration-count fixture expects 20. Main `50dfef4` was merged into this branch.
- **Next action.** Owner fills the **[OWNER TO CONFIRM]** placeholders and arranges legal review; after merge and rollout, an `application_operator` saves the hosted page addresses at `/admin/legal` and checks the footer and `/legal/privacy` redirect on staging.

# Go-live preparation for accesslobby.com

**12 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Repository preparation only, nothing deployed**

- **Base.** Main `e40949f`, branch `feat/go-live-accesslobby-com-20261212`. Decision [GO-001](docs/handoff/DECISIONS_LOG.md#go-001).
- **Paths.** `compose.dokploy.yaml` (limits and heap), `infra/compose.production.yaml` (header only), `.github/workflows/ci.yml` (limit assertions), `.github/workflows/promote-production.yml` (new), `.github/workflows/staging-preflight.yml` (`target` input), `.github/actionlint.yaml`, `infra/operations/promote_staging.py` and `staging_qualification.py` (`--target production`), their tests, [go-live runbook](docs/runbooks/go-live-accesslobby-com.md), and pointers in `deployment.md`, `dokploy-staging.md` and the runbook index.
- **Checks run locally.** `infra/scripts` and `infra/operations` unittest discovery, actionlint 1.7.12, the CI Compose assertion script against `docker compose config` (Compose v5.7.1), and `git diff --check`. Exact counts are in the PR description. API/web tests, image builds and IAM smoke ran only in hosted CI.
- **Not done.** No DNS, Dokploy service, secret, realm render, SMTP, backup, restore, deployment or sign-in. The production environment, its reviewer, runner, tag ruleset and enrollment do not exist yet.
- **Next action.** The owner follows [go-live runbook](docs/runbooks/go-live-accesslobby-com.md) section 5 after merge.

# Platform roles and sign-up switch

**12 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Base main `5ca40cb` · Branch `feat/platform-roles-registration-toggle-20261212`**

- **Paths.**
  - [ADR 031](docs/adr/031-platform-roles-and-registration-control.md), [ROLE-001](docs/handoff/DECISIONS_LOG.md#role-001), the [operator console runbook](docs/runbooks/operator-console.md#platform-roles-and-sign-up-adr-031)
  - `apps/api/migrations/021_platform_roles_and_registration.sql` (renumbered from 020 after PR 170 took 020), `apps/api/src/{operators,platform-roles,platform-registration,apply-registration,manage-operator,main,migration-files}.ts`
  - `apps/web/lib/{admin-model,platform-governance-action,operator-access-directory,operator-investigation,auth-return,admin-action}.ts`, `apps/web/app/admin/{operators,registration}/**`, `apps/web/app/admin/_components.tsx`, `apps/web/components/operator-console-link.tsx`
  - Tests `apps/api/test/platform-roles.integration.test.ts`, `apps/web/test/platform-governance.test.ts`; migration count 17 → 19 (18 from PR 170, 19 here) and the migration-name pattern in `request-budgets-smoke.mjs`, the CHECK-widening rule in `production-migration-rehearsal.mjs`, in `migration-runner.integration.test.ts`, `request-budgets-smoke.mjs`, `api-image-runtime-smoke.mjs`, `iam-privileged-mfa-api.mjs`, `iam-database-recovery.mjs`, `ci_postgres_backup.py`
- **Local checks (Linux, Node 22, PostgreSQL 16 instead of CI's 17).** `pnpm typecheck` passed; API tests with `TEST_DATABASE_URL` 323/323; web tests 321/321; `pnpm build` passed; `infra/scripts` 275 OK; `infra/operations` 277 OK; `git diff --check` clean. Without `TEST_DATABASE_URL`, existing database tests that do not skip fail (not compared with main; with the database all pass).
- **Hosted CI.** Head `712291f` failed `Application and release tests`: `request-budgets-smoke.mjs` pinned migration names to 001–019 (fixed in `8466ac9`). Head `8466ac9` then failed `production-migration-rehearsal.mjs`, which requires every previous schema object to be unchanged, on the widened role check (fixed in `81f2abd` by accepting a named allow-list CHECK only when it keeps every previous value). At `81f2abd` all 18 checks passed, including `verify`, `iam-smoke` and `Application and release tests`.
- **Not run.** Docker image smokes locally, native Keycloak (the realm `PUT` in `apply-registration` was exercised only against a stub), browser rendering of the two console pages, any staging or production action.
- **Not done.** No account was created and no role granted anywhere. The deployment sequence and web button still follow `PUBLIC_REGISTRATION_ENABLED` (ADR 031 section 7 gap).
- **Main moved.** PR 165 merged as `c4b26d6`, PR 169 as `74e632a` and PR 170 as `8401005`; main was merged into this branch each time. PR 170 claimed migration 020 and ADR 030, so this work became migration 021 and ADR 031. The only conflicts were additive memory sections; both sides were kept.
- **Next action.** The owner reviews [PR 168](https://github.com/WB-DevWorld/AccessLobby/pull/168) and ADR 031 section 9. After merge and deployment, follow the runbook to bootstrap the owner and the three administrators.

# App logos on sign-in pages

**12 December 2026 UTC · Relates to [issue 25](https://github.com/WB-DevWorld/AccessLobby/issues/25) · Source only, not deployed**

- **Change.** [ADR 030](docs/adr/030-app-logos.md): an operator uploads a PNG for an active app; sign-in and registration pages show it above AccessLobby's mark and say that AccessLobby sends the verification email.
- **Decision.** [BRD-002](docs/handoff/DECISIONS_LOG.md#brd-002): keep the official Keycloak image, so the email subject and sender stay AccessLobby.
- **Checks.** On Windows: 323 web tests passed. The real theme ran on Keycloak 26.8.2 with a substitute logo server, and all 46 browser cases passed in Edge. API results and hosted CI are in the pull request.
- **Not checked.** The console upload page was not viewed in a browser, and no real logo has been uploaded.
- **Next action.** Deploy migration 020 and the three images, then upload Matlao's logo and view its sign-in page.

# Single-use refresh tokens

**12 December 2026 UTC · Relates to [issue 25](https://github.com/WB-DevWorld/AccessLobby/issues/25) · Base `5ca40cb`**

- **Change.** New and existing realms refuse a used refresh token ([SES-002](docs/handoff/DECISIONS_LOG.md#ses-002)). Added [client secret steps](docs/runbooks/confidential-client-secret.md) for server-side apps.
- **Staging before this change.** A read-only database check at about 15:55 UTC showed `revoke_refresh_token=false`, reuse 0, 300-second access tokens, and `matlao-staging` as a public client.
- **Checks.** `infra/scripts/refresh-rotation-live-smoke.mjs` passed on a local 26.8.2 engine; results and the 26.7.4 limit are in SES-002. Hosted CI runs it against the repository's IAM image.
- **Applied on staging, 12 December 2026, after 16:13 UTC.** Set through `kcadm.sh` in the running 26.7.4 engine. Database readback: `revoke_refresh_token=true`, reuse 0; access-token, idle and maximum lifetimes unchanged. Discovery returned 200. No replay was attempted on staging itself; Matlao retests renewal next. The next staging release must include this change, or be followed by a readback.
- **Longer blocks on ended sign-ins.** Markers now last 30 days and 1 hour, ahead of any longer sign-in. The order and the remaining check are in [SES-003](docs/handoff/DECISIONS_LOG.md#ses-003). Installed on staging: the running API, started 12 December 2026 17:53 UTC, has the 30-day constants, read back from its container. The ordinary realm limits stay as they are (idle 1800, maximum 36000 seconds).
- **Way out of an ended sign-in.** If a person leaves Keycloak's "Do you want to log out?" page, AccessLobby has ended the sign-in but the browser still holds it, and plain sign-in is refused each time. AccessLobby's site now says so and offers a password sign-in, which starts a new one. Browser check on a local Keycloak 26.8.2; 324 website tests passed. On existing staging since 12 December 2026 22:42 UTC with release 59493cf; the journey was not tried there.
- **Matlao's client secret.** Required on existing staging since 12 December 2026 20:37 UTC, following the runbook. Probes with a made-up refresh token: the right secret passed client authentication; a wrong or missing one got 401. PKCE, flow settings and the client's enabled state read back as expected. Matlao repeats a real sign-in and renewal.
- **Opt-in 30-day sign-in.** The sign-in page gets an unticked "Keep me signed in on this device for 30 days" box ([SES-004](docs/handoff/DECISIONS_LOG.md#ses-004)). Checked in Edge on a local Keycloak 26.8.2 set up by `reconcile-realm.sh`: unticked, closing the browser ended the sign-in; ticked, it survived and the refresh token had 30 days; signing out ended it. Realm and theme tests passed in a Linux container, except one verified-registration test that needed a web file missing from that container; hosted CI passed.
- **Box installed on existing staging, 12 December 2026 22:42 UTC, release 59493cf.** Read back at 22:43: `remembered_session=2592000` in the reconcile log; database shows Remember Me on, 30 days idle and maximum for ticked sign-ins, ordinary limits 1800 and 36000 seconds, used refresh tokens still refused. The "Sign in to Matlao" page shows the box. `matlao-staging` is still confidential, and a request without the secret got 401. At 23:11 UTC no ticked sign-in had happened there yet.
- **Matlao's reports (not checked here).** With the secret required, sign-ins and renewals passed; background tabs stayed signed in; both sign-out choices led to a password prompt.
- **Not done.** A real ticked sign-in on staging, a replay check there, and production, where Matlao needs its own secret.
- **Next action.** A person signs in to Matlao's staging with the box ticked; confirm it is stored as remembered; then close the browser completely, and separately let the computer sleep for more than 30 minutes. Matlao keeps its one-hour member limit until both pass.

# Verified email for open sign-up

**12 December 2026 UTC · Relates to [issue 25](https://github.com/WB-DevWorld/AccessLobby/issues/25) · Source only, not deployed**

- **Base.** Main `e40949f`. Branch `claude/project-thread-3za2vg`.
- **Observed on staging, read-only.** The refused account was enabled with an unverified email. Registration was on, verification off and SMTP configured. Matlao's registration was active and open to every account. No server, realm or account setting was changed. The person then verified through the existing emailed link: staging recorded `VERIFY_EMAIL` at 15:01:32 and a token exchange for `matlao-staging` at 15:04:32, and Matlao stored a session at 15:04:33. That used the deployed realm, not this change.
- **Change.** [ADR 028](docs/adr/028-verified-email-for-open-sign-up.md): registration requires verification, verification requires mail settings, a self-service Verify email action and page, 30-minute links, and peer guidance.
- **Sending app first.** [ADR 029](docs/adr/029-sending-app-leads-sign-in.md): sign-in pages and the verification and reset emails lead with the app's registered name. Re-run `iam-config` after registering or renaming an app so its emails use the name. The native smoke is the first real-engine run of this and of the reconcile change.
- **Checks.** Web typecheck, 319 web tests and the production build passed locally. The eight new reconcile tests passed against the real script with a substitute `kcadm`. No local Keycloak was available, so the real engine is exercised by CI only. WordPress tests were not run locally.
- **Next action.** Merge after CI. Set registration and verification on together when each environment passes its mail test. Keep issue 25 open until a new person completes sign-up on the deployed environment.

# Merges and environment decisions

**12 December 2026 UTC · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10), [issue 11](https://github.com/WB-DevWorld/AccessLobby/issues/11), [issue 59](https://github.com/WB-DevWorld/AccessLobby/issues/59) · Main `e40949f`**

- **Merged.** 155, 159, 160, 161 and 158 (see [12 December merge record](docs/handoff/IMPLEMENTATION_STATUS.md#12-december-2026-merge-record)). Draft 162 is open and unfinished.
- **Checks.** All required hosted checks green at each merged head. PR 158 first failed `iam-smoke` and the application job at `36524c8` because three fixtures pinned 16 migrations; fixed at `01e730d`, then green.
- **Decisions.** [H-004](docs/handoff/DECISIONS_LOG.md#h-004). Server inventory details stay in the owner's private records, not in Git.
- **Not done.** Nothing published to staging or installed; no new staging; no production.
- **Next action.** Build new staging and do the first manual rollout of current main with a backup first.

# Moderation boundary design

**12 December 2026 UTC · Relates to [issue 11](https://github.com/WB-DevWorld/AccessLobby/issues/11) · Design only**

- **Base.** Main `a80dcb3`; main is now at `4576008`, a WordPress-only change. Branch `docs/adr-024-moderation-boundary-20261212`, [PR 160](https://github.com/WB-DevWorld/AccessLobby/pull/160).
- **Paths.**
  - [ADR 024](docs/adr/024-moderation-boundary.md) and the [peer moderation guide](docs/peers/moderation.md)
  - links from the [quick start](docs/peers/README.md), the [error catalogue](docs/peers/errors.md) and the [OpenAPI description](docs/peers/openapi.json) (description text only; no proposed path is listed)
  - [ADR 023](docs/adr/023-organisation-types.md) decision 8 and [roadmap B37](docs/ACCESSLOBBY-BROADER-ROADMAP-STATUS.md) updated with the owner's ZeroTrust Verify decision
  - [MOD-001](docs/handoff/DECISIONS_LOG.md#mod-001), one row in [implementation status](docs/handoff/IMPLEMENTATION_STATUS.md#what-is-implemented-and-verified), and this section
- **Owner decisions recorded.** Given 12 December 2026 at 09:08 Accra time and relayed by the coordinator: platform-wide scope; ZeroTrust Verify as the verifier; "Yes hide."; "Yes that split."; "Yes." (referrals). The quotes are in MOD-001.
- **Checked in source.**
  - `person-controls.ts`: status change, receipt deletion and audit
  - `request-authentication.ts:38`: 403 `identity_suspended`
  - `peer-sessions.ts:107-128`: 401 for deleted receipts, `active:false` otherwise
  - `003_organizations.sql` and `organizations.ts:113,128`: suspended organisations are left out, and there is no write path
  - `application-grants.ts`, `application-suspension.ts`, `invalidate-person-authentication.ts`, and `realm.template.json` (`bruteForceProtected`)
  - Draft PRs 155 and 158 claim migrations 018 and 019.
- **Matlao facts.** Read at ContentDomains main `8d09f52` and memory branch `0120874`. The companion draft PR is ContentDomains #32.
- **Checks.** `python3 -m unittest discover -s infra/scripts -p 'test_project_memory.py' -v`, the full `infra/scripts` suite including `test_peer_openapi.py`, and `git diff --check`. Results are in the PR description. No application, contract, migration or live change was made.
- **Next action.** The owner answers the open decisions in ADR 024 section 9. PR 158 carries `organizationStatus`. Phase 1 starts after that.

# Claude review and owner-approved branches

**11 December 2026 UTC · Base `a610a43` · Relates to [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10), [issue 11](https://github.com/WB-DevWorld/AccessLobby/issues/11), [issue 12](https://github.com/WB-DevWorld/AccessLobby/issues/12), [issue 25](https://github.com/WB-DevWorld/AccessLobby/issues/25).**

A read-only review read every source file in `apps/`, `examples/`, `integrations/wordpress/`, `infra/keycloak`, `infra/iam-gateway`, `infra/private-iam`, `infra/operations`, the Compose files, workflows, ADRs, runbooks and handoff files in full, and sampled the JSON evidence under `docs/qa`. Two typechecks passed; no test suite was run during the review. No host, Dokploy, bucket or Keycloak console was accessed.

Owner-approved work, each on its own branch, all hosted CI green at the recorded head, none merged or installed: [145](https://github.com/WB-DevWorld/AccessLobby/pull/145) ADR 022, [146](https://github.com/WB-DevWorld/AccessLobby/pull/146) public cleanup and runbook archive, [147](https://github.com/WB-DevWorld/AccessLobby/pull/147) failure-only socket budgets, [148](https://github.com/WB-DevWorld/AccessLobby/pull/148) reference consumer refusal handling, [149](https://github.com/WB-DevWorld/AccessLobby/pull/149) official Keycloak image and gateway block, [150](https://github.com/WB-DevWorld/AccessLobby/pull/150) 900-second access tokens. Local checks reported by the branch authors: infra/scripts 247–257 OK, infra/operations 277 OK, API tests 292/292 (Node 22, PostgreSQL 16), consumer tests 107/107 (Node 22). Image builds and scans ran only in hosted CI.

Review findings not yet addressed by these branches (confirmed in source unless marked):

- Sign-out page shows "Sign in to continue" after the web cookie expires, so shared sign-out is unreachable; `?notice=session_ended` is never rendered; action handlers redirect to login without `returnTo`, losing submitted forms.
- WordPress connector: sessions follow the access token; enforced mode still accepts real passwords over XML-RPC; links cannot be revoked by the victim or an admin; the default-role check runs even with JIT off; no `delete_user` cleanup.
- API: the DNS origin lookup runs inside a database transaction (pool of 10); operator, application and organization event tables are not append-only and the API connects as the database owner; client IDs can be reserved indefinitely; `suspend-app` CLI skips receipt deletion and audit; pending invitations outlive the inviter's authority; no HTTP-layer tests for `main.ts`.
- Platform: API and web containers run as root; no CSP, frame-ancestors, HSTS or Referrer-Policy on web or API; realm has no password policy and admin events are off; `infra/compose.production.yaml` lacks the gateway and migration job; no disk, memory or monitor-heartbeat alerts; backup upload and delete share one credential.
- Docs: five different "current runtime" statements; contract and plugin docs claimed one-hour sessions; `consumer-onboarding.md` misdescribes the realm template; README quick start fails without the IAM image; owner UI decisions (29 November priorities, Chameleon adoption on 30 November) are not in repository memory.

Next action: the owner reviews and merges the six PRs; the operator then follows each PR's staging steps with backups. Then implement ADR 022 prerequisites and the sign-out/expiry fixes above.

# Verified main and recovery evidence

**11 December 2026 UTC · Relates to [issue 7](https://github.com/WB-DevWorld/AccessLobby/issues/7) and [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10)**

[PR 139](https://github.com/WB-DevWorld/AccessLobby/pull/139) merged at [`6511f94`](https://github.com/WB-DevWorld/AccessLobby/commit/6511f941c327818fcc50da2da1272f06d92258ea) after [CI](https://github.com/WB-DevWorld/AccessLobby/actions/runs/48816734980) and theme passed. Head `fc2acc81440154b27bffb6800295f3cbb3e1c88a` and tested merge `aedf8284814a7559fa71576d9376a24c70a98561` matched the retrieved main tree `e99b35c8b6d537e773ce3d9914eb7d1e3f384128`. All four reviewed changes are in the [merge record](docs/handoff/IMPLEMENTATION_STATUS.md#verified-merge-record). The separate Cursor proposal is closed. The operator's uncommitted local files were outside this checkout.

- On the tested merge, 247 scripts tests and 277 operations tests passed locally. Actionlint 1.7.12 passed. The main readback passed all seven memory tests. Checked 405 relative links including 63 section references against the diff from `850c95a`. No source changes under `apps/`, `packages/`, `examples/` or `integrations/`.
- Verified the downloaded archive digests. Audit artifact `16544155455`, report SHA-256 `543825b50ab89ddef01b29af9aaf62b672f2ab7467b0f8dfc74523058446ce7b`, matched all 16 inputs. API, web, IAM, IAM gateway and reference consumer each had zero high or critical findings with complete coverage.
- Recovery artifact `16540493789`, report SHA-256 `22c6b89221f0c3dda91f6c077a5d72a3b70fcf20a875780ddca30b9083d54e67`, identified the tested merge. The [recovery evidence](docs/handoff/IMPLEMENTATION_STATUS.md#recovery-evidence) separates the disposable result from live acceptance. No new deployment, private dispatch, account or credential operation was performed.
- Keep both issues open. Reconcile the protected operator return with [the canonical clock](docs/handoff/IMPLEMENTATION_STATUS.md#mission-accounting-and-discrepancies). Verify the isolated issuer, corresponding backup pair and rollback. The [next action](docs/handoff/IMPLEMENTATION_STATUS.md#next-action) identifies the exact owners and evidence. No current remaining time or release approval is inferred.

# Sessions, apps and accounts design

**12 December 2026 UTC · Relates to [issue 11](https://github.com/WB-DevWorld/AccessLobby/issues/11) and [issue 25](https://github.com/WB-DevWorld/AccessLobby/issues/25) · Design only**

- **Base.** Main `4576008`. Branch `docs/adr-025-027-sessions-apps-accounts-20261212`. ADR 024 is reserved for the parallel moderation design (PR #160).
- **Paths.** [ADR 025](docs/adr/025-long-sessions-per-app-length-and-step-up.md), [ADR 026](docs/adr/026-ecosystem-and-external-apps.md), [ADR 027](docs/adr/027-more-than-one-account-in-a-browser.md), [SES-001, APP-001, ACC-001 and RDM-001](docs/handoff/DECISIONS_LOG.md#ses-001), one row and a checkpoint line in [implementation status](docs/handoff/IMPLEMENTATION_STATUS.md#session-checkpoint), the status table, sections 9, 10, 12 and new section 13 of the [peer guide](docs/peers/README.md), and this section.
- **Checked in source.** `apps/web/lib/oidc.ts:81-83` (switch is `prompt=login`), `account-menu.tsx:36`, `auth/logout/route.ts:32-34` (RP logout without `id_token_hint`), `004_applications.sql` (`trust_class`, active requires `first_party`), `provision-app.ts:25-51` (public PKCE clients, no consent fields), `account-application-access.ts` (grants only), `account-sessions.ts`, `organizations.ts:233-268` (owner changes), `logout.ts:11-16` and WordPress `Sessions.php:12` (13-hour markers), `peer-sessions.ts:34` (one-hour receipt cap), `identity.ts:20-29` (`auth_time` cutoff), `infra/keycloak/realm.template.json` and `reconcile-realm.sh` (no SSO, remember-me or consent settings), `infra/iam-gateway/default.conf` (Account Console reachable), `docs/runbooks/privileged-mfa.md` (LoA2 for operators).
- **Keycloak facts.** Checked against the Keycloak server administration and upgrading guides and REST API reference (via Context7, `/websites/keycloak` and `/keycloak/keycloak`) and against source at tag `26.8.2` (`AuthenticationProcessor`, `AuthenticationManager`, `OIDCLoginProtocol`, `OIDCWellKnownProvider`, `TokenManager`, `AbstractRefreshTokenProvider`, `UserConsentManager`, `AccountRestService`, `RequiredActionProvider`, `UpdatePassword`, `Profile`, `OIDCClientRepresentation`). Upstream issues keycloak/keycloak#42064 and #55503 (`select_account`) were open. None of this was run against an engine.
- **Unverified finding.** "Sign in as another person" probably shows Keycloak's different-user error while the first session lives. Needs a browser test against the pinned engine.
- **Checks.** See the PR description for `python3 -m unittest discover -s infra/scripts -p 'test_project_memory.py' -v`, `test_peer_openapi.py`, a relative-link check over the changed files and `git diff --check`. No application, contract, migration, realm or live change.
- **Next action.** The owner answers the open decisions in ADR 025 section 12, ADR 026 section 10 and ADR 027 section 8. ADR 027 decision 6 (fix the switch link) can go first after a browser test.

# Release identity accepts owner-approved exceptions

**12 December 2026 UTC · Relates to [issue 7](https://github.com/WB-DevWorld/AccessLobby/issues/7) · Base `e40949f`**

- **Fault.** Since PR 149, every full `Publish immutable images` run on main failed at `Print validated public release identity`, for example [48984950728](https://github.com/WB-DevWorld/AccessLobby/actions/runs/48984950728) at `6aa1293`. The audit passed with five IAM findings, all owner-approved on 11 December, and none unwaived. The inline check still required `highCriticalCount == 0`, so no durable release evidence was written.
- **Change.** `require_accepted_findings` in `infra/scripts/published_container_image_audit.py` requires zero unwaived findings, zero unknown versions, no pending approval, and an owner-approved entry for every image role with a HIGH or CRITICAL finding. `publish.yml` calls it. Exceptions and expiry dates are unchanged.
- **Not changed.** Runs refused with `publication_run_untrusted` started before the main CI run had finished. That refusal is correct.
- **Checks.** The rule accepted the downloaded report of run 48984950728 and refused a copy with one unwaived finding. All 51 tests in `test_published_container_image_audit.py` passed on Ubuntu. Hosted checks are on the PR.
- **Remaining gate.** A green main publisher run with durable evidence, then the new staging rollout. The glibc exceptions expire on 25 December 2026. Nothing was deployed.

# Private staging qualification review

**11 December 2026 UTC · PR 139 · Relates to [issue 7](https://github.com/WB-DevWorld/AccessLobby/issues/7)**

The [workflow](.github/workflows/promote-staging.yml) and [adapter](infra/operations/promote_staging.py) isolate private read-only qualification from installation. Review [R-002](docs/handoff/DECISIONS_LOG.md#r-002) for the enrollment, tag and publisher checks. Updated the [delivery runbook](docs/runbooks/staging-delivery-workflow.md), fixtures and [shared tracker](docs/handoff/IMPLEMENTATION_STATUS.md#session-checkpoint). The isolated correction passed 517 Python tests across scripts and operations, plus actionlint 1.7.12. Independent review identified and verified the missing-tag case before integration. These observations cover local fixtures and Git history only.

**Integration** — [PR 143](https://github.com/WB-DevWorld/AccessLobby/pull/143) merged at [`fbed551`](https://github.com/WB-DevWorld/AccessLobby/commit/fbed551fc93f599614eec7dd14199fd8e8424613). Its [CI](https://github.com/WB-DevWorld/AccessLobby/actions/runs/48810959998) and theme checks passed. Audit `16538912886` confirmed full five-image coverage with zero high or critical findings. Verified that main matched tree `b0f5a1fdb3eb64ba3fdaedef2a01b666eb58d170`. Reconciled both work records, decisions T-001 and R-002, and the tracker. The workflow and adapter match `2cdd44f`. The combined source passed 247 scripts tests, 277 operations tests and actionlint locally. A fresh-agent exercise identified the correct checks, hold points and next work. Clarified the older enrollment checkpoint in the runbook.

**Previously published candidate** — At `d0a1de9` the [main checks](https://github.com/WB-DevWorld/AccessLobby/actions/runs/48808197036), [publisher](https://github.com/WB-DevWorld/AccessLobby/actions/runs/48813384237) and [candidate](https://github.com/WB-DevWorld/AccessLobby/actions/runs/48815263323) passed. Verified the [packet](https://github.com/WB-DevWorld/AccessLobby/tree/948f79c70ef4af78bf230fc75594056a79cda541/releases/d0a1de97f80b4f538a36dbd729961df8ed56df33/48813384237/1) against the source, tree, 16 input hashes and report digest. Five images had zero high or critical findings. Pin, install and public readback were skipped. This result cannot establish installed state.

Review the exact hosted checks and read back main before treating the PR as accepted. Keep issue 7 open pending authorized private and installation evidence. No deployment, private runner dispatch, host access or production approval accompanies this change. Check operator custody and the shared clock before resuming recovery.

# Shared-host API isolation

**12 December 2026 UTC · Relates to [issue 7](https://github.com/WB-DevWorld/AccessLobby/issues/7) and [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) · Base `e40949f`**

- **Fault.** Dokploy attaches `api` and `web` to the proxy network shared by every project on a host. Web called `http://api:3001`. A read-only check on staging showed web resolving `api` to its address on that shared network. Another project on the chosen production host already answers to `api` there, so web could have sent bearer tokens to it. No AccessLobby web container runs on that host.
- **Change.** `compose.dokploy.yaml` gives the API the alias `accesslobby-api` on the project's internal `backend` network only, and web uses it. The two consumer Compose files get a 512 MiB memory limit. Limits for the main stack belong to PR 163.
- **Memory.** Consumers used 25 to 29 MiB idle on staging. Not measured under load.
- **Checks.** `infra/scripts/test_dokploy_compose_isolation.py` and `docker compose config` on the main file passed locally. Hosted checks are on the PR.
- **Remaining gate.** After the first new-staging install, confirm that web resolves `accesslobby-api` to a `backend` address. Nothing was deployed.

# App management label verification

**11 December 2026 UTC · Browser verification** — The first main push after [PR 142](https://github.com/WB-DevWorld/AccessLobby/pull/142) failed the [label assertion](https://github.com/WB-DevWorld/AccessLobby/actions/runs/48802422014/job/150043706264). Its [retry](https://github.com/WB-DevWorld/AccessLobby/actions/runs/48802422014/job/150060404655) passed that assertion but Maven Central returned HTTP 429 on the source build. The [PR 139 run](https://github.com/WB-DevWorld/AccessLobby/actions/runs/48808472450/job/150065224826) at `2cdd44f` reproduced the UI failure. See [T-001](docs/handoff/DECISIONS_LOG.md#t-001). No application, IAM or deployment settings changed in this test correction.

A disposable production web build with the synthetic identity server and Chromium 153 reproduced duplicate IDs on 4 of 30 navigations. A second set of 22 produced six duplicates and one empty selection. A streamed copy and the rendered copy briefly coexisted. The revised test passed 60 navigations and detected five injected faults (missing label, missing control, duplicate control, extra unlabelled control and empty form). All 15 standard checks in the [browser smoke suite](infra/scripts/ui-browser-smoke.mjs) passed locally. This evidence covers the fixture only. Hosted checks must pass on the final combined revision.

**Shared memory** — [PR 140](https://github.com/WB-DevWorld/AccessLobby/pull/140) merged at [`d0a1de9`](https://github.com/WB-DevWorld/AccessLobby/commit/d0a1de97f80b4f538a36dbd729961df8ed56df33). Its [CI](https://github.com/WB-DevWorld/AccessLobby/actions/runs/48802677252) and theme checks passed. Artifact `16534384835` covered five images with zero high or critical findings. All 16 audited inputs matched. GitHub main matched the tested tree `35d28f634c97bd82148b3f6f0cec621735a3147a`. The nine files and shared tool pointers passed all seven discovery tests in a fresh export from main. [PR 141](https://github.com/WB-DevWorld/AccessLobby/pull/141) closed as superseded without merging its separate folder.

Recheck main and the test PR before refreshing [PR 139](https://github.com/WB-DevWorld/AccessLobby/pull/139). Keep issue 7 open. Check publisher and installation evidence separately. The [shared tracker](docs/handoff/IMPLEMENTATION_STATUS.md#next-action) owns the sequence.

# Shared memory integration

**11 December 2026 UTC · PR 140** — Owner-approved consolidation from `7dd39ff` and the reviewed content of PR 141 at `bb3c3b9`. Retained all three mandatory memory files, six technical guides, one root protocol and tool pointers. See [H-003](docs/handoff/DECISIONS_LOG.md#h-003) and the [checkpoint](docs/handoff/IMPLEMENTATION_STATUS.md#session-checkpoint).

The local reconciliation was replayed on a clean checkout. All 492 tests passed in the two infrastructure suites at that checkpoint. The structural tests rejected 21 deliberate omissions and conflicts. The deployment switch was independently observed false at 14:07 UTC. No deployment, qualification dispatch, account action or approval-policy change is included. Verify the resulting GitHub checks and repository contents before treating the change as merged.

**IAM runtime · Source and PR verification complete.** [PR 142](https://github.com/WB-DevWorld/AccessLobby/pull/142) merged at [`974299c`](https://github.com/WB-DevWorld/AccessLobby/commit/974299ccbf2fe3b25d437bc1c575eb87e7579381). The merged tree equals the one tested at `9a885e28c30a5888454dce0903fb7d706c60caca`, with all 16 audit input hashes matching. The [CI audit](https://github.com/WB-DevWorld/AccessLobby/actions/runs/48798659258) at 14:25 UTC on 11 December 2026 covered all five images with zero HIGH or CRITICAL findings. Artifact `16529304054`, report SHA-256 `d95c7766562a3702dde6cbb5479117ef87ab9376bdc9e48fb258700e260dd5ab`. WordPress and theme checks also passed. The signed Ubuntu lock contains 117 packages including `libc6` and `libc-bin` at `2.39-0ubuntu8.13`. No installed version or deployment acceptance follows from this result.

# Handoff reconciliation

**11 December 2026 UTC · Local review on `docs/reconcile-handoff-140-141`** — Compared main `850c95a1921ee88c6fe3f2d987130033a4fb1626` with [PR 139](https://github.com/WB-DevWorld/AccessLobby/pull/139) `135b6920e214aeb810758e6c24902f2a8c318036`, [PR 140](https://github.com/WB-DevWorld/AccessLobby/pull/140) `7dd39ffb416a0066bbf978cca0bc044272af8c66` and [PR 141](https://github.com/WB-DevWorld/AccessLobby/pull/141) `bb3c3b9e03bcda7961c86f5a7bf3a10992a988c4`. This change is based on PR 140 only. See [H-002](docs/handoff/DECISIONS_LOG.md#h-002) and [next action](docs/handoff/IMPLEMENTATION_STATUS.md#next-action).

- **Merge simulation** — `git merge-tree --write-tree --name-only` found conflicts in `AGENTS.md`, `.cursor/rules/identity.mdc` and `CURRENT-WORK.md` between 140 and 141. The two package paths are distinct. Each documentation head combined cleanly with 139 in isolation. A disposable 139 + 140 tree `1dbb97dc7d8753d75ae84cdde25a6d077a14d605` passed 246 scripts and 267 operations tests. Those tests do not cover every [qualification review finding](docs/handoff/ISSUES_AND_KNOWN_LIMITATIONS.md#private-qualification-review).
- **Review** — Compared all nine Cursor documents. The [shared index](docs/handoff/README.md#supporting-guides) now links six specialist references and the portable workspace guidance. The status, decisions and onboarding material use the three mandatory files. Corrected branch attribution, session routing, role boundaries, setup, scoped WordPress passes and Round 23 evidence. The review excludes the personal workstation map and archive inventory.
- **Custody** — Cursor reported five local-only estate commits, a saved ledger edit and an uncommitted connector test change. These reports and generated frontend instructions are outside the reviewed PR diff. Reconcile them with the custodian before further mission work. Do not assume an old worktree survives.
- **Checks** — The same `infra/keycloak/runtime` tree `b9f1e51f40cd1e3785d52f373099c8d8dc12c20e` appears in all four heads. Local lock verification only checks internal consistency. The required checks were `verify` and `iam-smoke` on the observed [main ruleset](https://github.com/WB-DevWorld/AccessLobby/settings/rules/23998346). Inspect current checks again after any head or base change.

**Hosted evidence · 11 December 2026 UTC.** The [PR 140 rerun](https://github.com/WB-DevWorld/AccessLobby/actions/runs/48776475695/job/150001976009) tested `32608081380557377060ad53a537e3c37627e422` for `7dd39ff`. The 13:38 UTC report in artifact `16525394607` (inner SHA-256 `6109eacc8f00affc3026b6036a185729742409022d661f62301afb667f73d408`) reproduced the PR 139 IAM finding. The image audit and `verify` failed. `iam-smoke` passed. All 16 audited input hashes matched main and the three inspected PR heads. This finding covers CI images only.

The [PR 141 job](https://github.com/WB-DevWorld/AccessLobby/actions/runs/48791901548/job/150006881875) tested `7e6205752854fe7ad6d1ba7eb3c3fb4a7a933062` for `bb3c3b9`. Its 13:47 UTC artifact `16527067231` (inner SHA-256 `b2231a6bc00afb2343abc0923598ea8e9cb4132057bd8695c3914023bad17401`) confirmed the same IAM finding and the same 16 input hashes. `iam-smoke` passed and `verify` failed. At 13:48 UTC [another PR 140 attempt](https://github.com/WB-DevWorld/AccessLobby/actions/runs/48776475695/job/150018554699) was running at unchanged head `7dd39ff`. Recheck its result and any successors. No green merge decision follows from these observations.

**Local verification.** The reconciled tree passed 247 tests in `infra/scripts` including seven memory checks, and 245 in `infra/operations`. A disposable export detected all 21 simulated failures, covering 16 missing files, three duplicate memory files, a second automatic Cursor rule and a broken guide link. A fresh reader identified the correct first action and release holds. `verify_lock.py` reported 117 consistent entries without rechecking vendor signatures. Local Node, browser, PHP, image builds, private infrastructure and each AI client's automatic loading behavior were outside these tests.

No push, merge, workflow dispatch, CI rerun request, issue change, live operation, application edit or mission-ledger change was made by this review. The patch still needs review and publication. Historical checkpoints follow the review below.

## Integration sequence from the handoff review

1. Refresh the base, all open heads, their tested merge revisions and branch rules. Search for any existing signed runtime update first. The reviewed remote snapshots contained no inventory pinned to the scanner's specified `2.39-0ubuntu8.13`. Check for newer fixes too. Review the IAM correction in its own change, preserving all scanner and signature requirements.
2. Use PR 140 as the documentation base. If the head has changed, reconcile the newer changes before applying a patch. Compare the resulting guides and evidence with PR 141. Preserve its historical attribution without copying personal paths. Keep the single Cursor pointer. Verify a clean checkout, structural tests, issue disposition and hosted checks against the actual updated base. After acceptance a maintainer can mark PR 141 superseded. Closing a PR leaves its published history visible.
3. Review PR 139 independently. Its description lacked the explicit issue disposition required by [the PR template](.github/pull_request_template.md) at inspection. Resolve the origin, installed-baseline and dispatch questions before merge. Keep the old [WordPress draft](https://github.com/WB-DevWorld/AccessLobby/pull/60) separate. Testing its head `0ecc60e` against the inspected main yielded 18 conflicting paths.
4. Re-evaluate the rules and inspect linked issues after any authorized merge. Passing a prior head or a local merge simulation cannot substitute for the required checks. Changes at the repository root also fall outside the narrow staging promotion allowance. Keep installation off.

# Shared project memory

**11 December 2026 · docs/shared-project-memory** — Base
`850c95a1921ee88c6fe3f2d987130033a4fb1626` matches main at review.
[AGENTS.md](AGENTS.md) now directs all agents through [the master](docs/handoff/README.md),
[implementation status](docs/handoff/IMPLEMENTATION_STATUS.md) and
[the decisions log](docs/handoff/DECISIONS_LOG.md). See decision M-001.
The work record below retains earlier observations in their original order.

The existing automatic Cursor rule and the Claude, Copilot and Gemini pointers
share the root instructions. The scoped frontend rule follows the current UI
pack and issue 27. The PR template requests evidence and remaining work.
The structural test joins the existing fast-checks discovery without a workflow change.
Application functionality, deployment controls, live systems and mission records are unchanged.

Local verification on 11 December 2026 used Python 3.12.16. The existing
`python3 -B -m unittest discover -s infra/scripts -p 'test_*.py'` suite passed
246 tests including all six memory checks. The same discovery in
`infra/operations` passed 245. The new links and section references resolve
locally. A fresh agent without chat history found the failed PR 139 IAM audit,
identified its package pins and distinguished the unverified protected state.
That review prompted the explicit qualification branch name and the historical
labels on the main-branch mission records.

A clean clone of [PR 140](https://github.com/WB-DevWorld/AccessLobby/pull/140)
at `91ac199bb5ff9348482a6b0aea2c3a7d5972c4f8` reproduced the six checks.
A disposable copy detected all 16 simulated missing files, broken pointers and
removed instructions. The change resolved 229 local link occurrences including
14 section references, and indexed all 21 existing ADRs. This exercise verified
repository discovery. It did not exercise each desktop client's settings.

[CI 48772876207](https://github.com/WB-DevWorld/AccessLobby/actions/runs/48772876207)
tested merge `f2109a7bd4b87d2f6ae4643e265ac7331f1f09da`. The five fast suites
passed 246 + 76 + 39 + 245 + 83 tests. PostgreSQL inspection, IAM smoke, private
console and the [theme check](https://github.com/WB-DevWorld/AccessLobby/actions/runs/48772876170)
passed. The [image audit](https://github.com/WB-DevWorld/AccessLobby/actions/runs/48772876207/job/149941241568)
failed at step 74 and blocked `verify`. Artifact `16518426743` matched the
published ZIP digest. Its `report.json` SHA-256 was
`83ab58159285faec512392365dce1d0f994a9e897f7888a65dbc33bd63c242e7`.
It reports the same HIGH IAM finding on libc6 and libc-bin as PR 139.
All 16 input hashes matched that earlier report, main `850c95a`, PR 139 head
`135b692` and PR 140 head `91ac199`. The five locally built CI images do not
establish installed exposure. No thresholds or package inputs were changed.

The PR is open at this checkpoint. Check the latest head and required results
before assuming a merge. The release maintainer should reconcile the image audit
per [the first unresolved engineering task](docs/handoff/IMPLEMENTATION_STATUS.md#next-action).
No live client acceptance or deployment is claimed here.

## Round23 — preserved-selection provider diagnostic correction; qualification pending

The original inspector permits an approved selection without `version_id` and
records the actual HEAD version in its private snapshot. The independent provider
diagnostic previously required that version in the original selection itself,
refusing before curl. The narrow successor reads the existing nonempty snapshot
version after exact original config/inventory selection agreement. An explicitly
selected version must still match; public version hash, listing, handle, ETag,
size, timestamp and approved-config checks remain unchanged.

Two owned omitted-version positives fail before this correction. Five focused
groups pass afterward, including a real owned TLS current-key HTTP400 control,
zero body retention, no auth/Range/query and unchanged original input bytes.
The actual private refusal at2026-12-04T22:45:38Z/zero requests remains history.
The actual private inventory's snapshot version is not observed here; no older
version IDs may be borrowed or approved configuration rewritten to bypass it.
Head/main source qualification remains pending. Application runtime, all other
eight tool inputs, dependencies, IAM and WordPress are unchanged. No provider
request, native format acceptance, capture, restore, installation or production
acceptance follows from this correction. Production remains **NO_GO**.

# Round22 — focused accessibility fix and operational corrections

First head edb8 failed one of15production UI groups: focus/17.13contrast
passed, while immediate viewport visibility failed. Original source/API/log/ZIP/
report bytes are retained without inferring its unlogged geometry or cause.
The owned full production replay reproduced the same signature before geometry
settled. A test-only bounded real-focus/viewport wait preserves all4cases,
visibility and4.5threshold; the corrected local production group set passes15/15.
Fresh corrected-head/main and published-web qualification remain required.

The dark keyboard skip link reproduced at1.10:1 contrast. Its foreground now
uses the existing inverse theme token; actual browser checks cover system and
explicit light/dark. The existing production keyboard group includes the same
focused-state contrast requirement; no new authentication or PWA behavior is
introduced. Production head/main/publication qualification is tracked separately
from component and independent locally compiled Next observations.

Consumer onboarding now requires current registry/entry admission for negotiated
receipts. It preserves the succeeded9057activation/attempt1 and unknown old502;
manual IAM/allowlist changes or redeployment are not a diagnostic substitute.
The recovery runbook adds a bounded existing-Dokploy-stdout association read,
with five pinned upstream sources; command intent is not a checksum, upload
receipt, trusted capture, privacy proof or restore result.

All twelve existing workstreams continue. The separately qualified R21nine-file
operator bundle and R20 application/image qualification retain their exact
scope. This change selects no installed application or IAM image, sends no mail,
requeues no activation and changes no WordPress estate. Owner-observed delivery
and receipt acknowledgement remain complete; approval remains consumed.
The new public-browser observation is signed-out light-mode keyboard navigation
with no installed-source identity, private account journey or physical-device
claim. The protected baseline still requires Cursor's fresh private readback.
Production remains NO_GO.

Relates to #10, #52, #59, #74, #76, #85, #90.

## Round21 — bounded operator tools and owner-confirmed test arrival

The [twelve-package record](docs/production-readiness/round21-major-workflows.md)
continues the existing mission. Four standalone CLIs prepare provider diagnosis,
offline native17.11 TOC inspection, no-send receipt inspection and actual
consumer-runtime connectivity checks. [QA](docs/qa/round21-2026-12-04/README.md)
separates local owned fixtures from required full native PostgreSQL hosted CI
and future protected execution. Tool qualification is separate from installation.

Application runtime files, Dockerfiles, dependencies and WordPress are unchanged.
Retain qualified Round20 source ebb70ac/tree2b203 and its five exact image refs;
a new operator-tool source selects no image or IAM transition. No live pin,
provider request, restore or activation requeue occurred here.

The owner supplied the delivered monitoring test and acknowledged receipt here.
Its display says09:57 with minute precision; eventcompleted09:55:57/source3b and
controlled-test fields agree with the existing09:56SMTP acceptance window. The
mailbox/private receipt was not independently read. Approval stays consumed:
no resend/reset/new event. Full installed alert coverage and measured incident
handling remain separate. No formal reply email is required to acknowledge it;
native IAM recovery is not this direct test.

New-tool reviews corrected introduced import/deadline, copy-bound and child-
cleanup defects before qualification. Preserve provider400 refusal, unknown
historical consumer502 cause, activation9057attempt1 and dated host counts.
Canonical evidence owns latest aliases, exact qualification and the UTC-union
clock, importing598seconds once and excluding12:23:03–12:44:16 inactivity.
Production remains **NO_GO**.

## Round20 — concrete diagnostics and recovery continuation, existing plan preserved

Continue qualified actualmain2ef8d757/tree821cc581 and canonical evidencef9968c4.
The [twelve-package map](docs/production-readiness/round20-major-workflows.md) and
[QA](docs/qa/round20-2026-12-04/README.md) distinguish three changed capabilities
from unchanged controls and genuine installed gates. Consumer callback failures
gain private-data-free request-local stages; stale/malformed account-history
links gain an explicit Latest entries path. Offline native-gzip inspection adds
bounded full-stream integrity and payload-marker observations without SQL output
or database execution. No actual provider object is accepted by that fixture.

Ordinary targeted password recovery already supports installed26.7.4 through
the existing helper. Its full human session, exact protected target/contact,
delivered forms and fresh credential observations are independent of the
26.8.2-only privileged-MFA transition. Do not introduce an upgrade dependency
for that existing recovery preflight or the independent consumer502 diagnosis.

Authentication, organization/operator, WordPress and PWA/form reviews preserve
qualified behavior where no new material defect was established. The BFCache
precondition did not occur in the available browser; no speculative fix is made.
The exact private monitoring handoff is recovered outsideGit; no message or
installed handoff application is inferred. Cursor retains protected-host work.

The original B20 source head failed private-console CI at the first trusted
browser navigation, before form display or credential entry. Its exact archive,
report and source bindings are preserved in Round20 QA; the cause remains
unknown. A bounded diagnostic follow-up adds fixed browser-operation categories
and CONNECT counters captured before cleanup. Routing, TLS, deadlines and retry
behavior remain unchanged. Real wire/TLS and owned Chromium checks pass; fresh
changed-head CI is required. See the [diagnostic record](docs/qa/round20-2026-12-04/console-diagnostic.md).

Fresh source-head/main/publication evidence is required for changed bytes.
Preserve26.7.4, successful activation9057/attempt1, earlier failed selections,
anonymous400/no retained downloads and historical deployed consumer502. No live
pin, dependency, migration, policy, grant, schedule, retention or estate change
occurs here. Canonical evidence owns closed UTC-union accounting; production
remains **NO_GO**. Earlier entries below retain their dated scope.

## Round19 — twelve existing readiness packages continued; exact successor qualification pending

The [twelve-area map](docs/production-readiness/round19-major-workflows.md) and
[QA](docs/qa/round19-2026-12-03/README.md) continue actualmain3b54ef5 and the
existing72-shared-active-hour mission. Native and independent-consumer logout
now require completed acknowledgements; own-session/history reads recheck expiry
after the final database reply. Legacy organization/context and independent
review actions reject pending/partial completion. Private IAM rejects ambiguous
JSON/HTTP readback while preserving exact26.8.2 compatibility guards. WordPress
rechecks local captured-session proof after OIDC I/O. The PWA fixes retained
assets hidden by a waiting third-generation worker, with restart/rollback and
bounded optional nonidentity cache-lineage metadata.

Integrated realPostgreSQL validation passes282API and301web tests, typechecks
and both builds, including defaultNext16.4.6 Turbopack. Scoped consumer85,
privateIAM83 and PWA49 cases plus productionChromium pass. Local PHP is NOT RUN;
six mandatory native Controller cases and all existing hosted PHP/analyzer/
coding/real-SSO/HTTPS gates are required before successor acceptance. Original
failures and the HTTP-cache-confounded PWA result remain explicit history.
Independent review also found an introduced cold metadata-read stall despite
300initialweb passes; the correction bounds it to500ms before network fallback.

The attributed16:32 Cursor return establishes60 current database objects under
the writer's actual compose-parent path; earlier stored-prefix/app-name failures
remain. Conditional reads match selected bytes/versionmetadata, but anonymous400
keeps inspection refused and downloads unretained. Observed hashes are not
producer-attested capture references. Both containers/server/dump report17.11;
no hostclient absence inference negates that native mechanism. Recovery/login/
rollback remain unaccepted. Full source/count baseline retains11:08Z; reported
qualification57d and ancestry remain unpublished/not independently fetched.

The exact version4 private monitoring authority/recipient and selected durable
private paths are restored in a separate owner artifact, outsideGit. No SMTP
credentials or second-send approval is supplied. Global never-submitted history,
actual credential custody and the qualified3b one-shot adapter still gate the
single test. Its creation here sent no message and changed no host or policy.

Fresh exact-head/main and same-source image/tool qualification remain required;
source corrections inherit no artifact/installed acceptance. Preserve actual
26.7.4, successful activation9057attempt1 and historical consumer502. No host,
mail, estate, provider/schedule/retention, dependency, schema, grant or live pin
changed. Canonical evidence owns UTC-union clock accounting and exclusion of
unattended waits. Production remains **NO_GO**. Older entries retain dated scope.

## Round18 — twelve existing-plan workflows fixed and verified; exact qualification pending

Continued actual main9f15350436f20d09552cb75c5af2c4fb034db0ef and qualified
round17 publication evidenceb320633. The [twelve-area map](docs/production-readiness/round18-major-workflows.md)
and [QA](docs/qa/round18-2026-12-03/README.md) record malformed signed SID refusal,
session/history continuation and completed invitation/action replies, owner CSV
grant-expiry projection and read-only operator final-reply deadlines, consumer
duplicate callback refusal, WordPress post-I/O expiry, strict monitor/backup
receipt truth and PWA initial registration/offline-cache recovery. Existing
organization, own-auth, private-IAM and accessible/native behavior verifies.

Integrated local verification passes280 API/285 web/84 consumer cases,
145 operations/79 private-IAM cases, both typechecks and builds including the
default Turbopack production build,87 joined PostgreSQL17.11/compiled API/
production Next/Chromium groups and6 signed-loopback authentication HTTP groups.
Independent finite reviews are clear; the PHP completion fixture now requires
the exact final rejection stage and identity/admission counters. Local PHP is
NOT RUN; all8 new cases are mandatory in the existing hosted8.3/8.4/8.5 matrix.
Original product/setup failures and introduced PWA corrections retain scope.

Initial hostedheadf0db7d4 failed native pointer confirmation on Chrome153 and
private-IAM trusted-browser login. All10WordPress jobs and theme passed; the
image audit was skipped after the earlier failure. Original failures remain
unqualified. The successor adds precise bounded/redacted browser substages,
without guessing a cause or weakening native/trust/login/timeout/cleanup gates.
Local unchanged158 passing does not replace hosted acceptance. Fresh CI is required.

New exact-head/main and same-source image/tool qualification are required.
Changed source never inherits round17 artifact acceptance. No installation,
IAM transition, native human recovery, approved mail, current-provider restore,
WordPress estate or physical-device acceptance is implied. Existing qualified
batch08 can continue its independent operations using exactly its qualified9f
bytes and concrete private prerequisites; new monitor bytes are not installed.
Preserve attributed unpushedce04, qualification3bc/77fa, actual8f63578/26.7.4
baseline and successful attempt1 activation; do not repeat historical denied
routes, requeue activation or infer a cause for the historical consumer502.

No dependencies, schema, role, realm/mail policy, provider, schedule, installed
pin or live data changed. The canonical evidence branch owns union-clock
accounting; previous exact346-second delivery receipt is imported there once.
Production remains **NO_GO**. Earlier entries below preserve their dated scope.

## Round17 hosted WordPress follow-up — assignment alignment

PR117 head8fb3fe0 reached70PHP unit tests/166assertions and clean static analysis,
then three PHP matrix jobs failed their mandatory coding rule on four assignment
alignment warnings in Reconciler.php. The four whitespace changes preserve every
non-whitespace native PHP token; no coding/security gate is removed. The
[original result](docs/qa/round17-2026-12-03/head-wordpress-coding-failure.json)
is retained. Fresh exact-head qualification remains required; earlier partial
functional results do not qualify the successor. No live state changed.

## Round17 — twelve major workflows integrated, successor qualification pending

Continued from qualified main `b3e6ac1b03f130a8701e689464a87805925e5ffd` and
canonical evidence `0d96fcc`. The B3 image-identity correction has actual-main
CI, publication, five-image audit and owned-container inspection acceptance;
its older pending heading below is historical. It does not qualify changed
round17 application or helper bytes.

The [twelve-area map](docs/production-readiness/round17-major-workflows.md) and
[QA](docs/qa/round17-2026-12-03/README.md) record native callback/issue-time
validation, own-auth inventory, transaction-level client fences for organization,
invitation, owner and operator work, current grant-expiry presentation, fresh
captured-session consumer linking, WordPress receipt deadlines, interrupted IAM
recovery, uncertain alert/transport refusal and retained PWA asset delivery.
Existing session/history and accessible native/responsive controls verify.
Five prior completed unpublished source patches are preserved, independently
reviewed and integrated; original worktrees/history remain intact.

Final local checks pass274 API/277 web/83 consumer cases;235 infrastructure,
137 operations and79 private-IAM Python cases;28 native PHP boundary/custody
cases;87 joined PostgreSQL17.11/compiled API/production Next/Chromium groups
and6 signed-loopback authentication HTTP groups. Builds/typechecks pass.
Native PWA/25 experience/6 account browser groups preserve their scoped proof.
Independent reviews are clear. Original aggregate observer failure, introduced
403-precedence regressions and earlier build-binding limit remain retained;
the observer now requires exact backend, ungranted relation and query phase,
and the final joined proof follows an explicitly awaited build. Runtime source
and compiled bytes were held stable; local fixtures do not qualify the live IAM.
New exact-head/main CI and same-source publication remain required.

[Cursor13](docs/production-readiness/cursor-agent-13-round17-2026-12-03.md)
continues serialized protected work using the already working private SSH agent.
Attributed local3bc6f89/77fa remain preserved; latest reported API/web8f63578,
engine26.7.4 and accepted activation9057 remain dated protected observations.
Do not repeat historical denied public-principal attempts. Current candidate
26.8.2 helper compatibility, actual consumer callback, signed-in administration,
human recovery, current-provider restore, approved monitoring test, WordPress
estate and installed-device acceptance remain open. The canonical shared clock
is continued on the evidence branch; parallel overlap is charged once.

No dependency, migration, runtime pin, live account, grant, IAM/SMTP policy,
WordPress estate, provider, schedule or device changed. No message was sent.
Installation is not selected and production remainsNO_GO. Earlier dated entries
below retain their historical scope.

## Resolved image identity correction — new exact-source qualification pending

F5 main f5c86cfbea3b36bca16be7e75dd076d540cfe9cb passed actual-main CI46957700440
and real five-image vulnerability auditing, but publisher46962236809's following
owned-container inspection failed. Two bounded diagnostics established that
Docker29.4.2/containerd reports the configured top-level index as container.Image;
the actual ImageManifestDescriptor matches each qualified child and linux/amd64.
The original comparisons remain false. This source correction requires that
resolved proof when accepting an index; bare-index/descriptor/source/pin/health/
platform refusals and classic/child compatibility remain enforced. Failed positive
comparisons are retained before cleanup. Application/runtime source, dependencies,
Dockerfiles and pins are unchanged. No acceptance gate is waived.

132 operations tests and32 Go-template cases pass, plus real-capture replay and
independent refusal review. The fixed helper has not yet run in real Docker;
new exact-head/main CI, publication and actual inspection are required. No
installation or rollout is selected. [Proof](docs/qa/round16-main-2026-12-02/resolved-image-identity/README.md).

Owner-forwarded local3bc6f89 confirms working private SSH-agent read-only access
and packages1/2 matching pins at20:25UTC, preserving77fa beneath it. Both remain
local/unpublished. API/web remain8f63578 and the host is freshly26.7.4; candidate
helpers target26.8.2. Current compatibility, backup/isolated restore/rollback,
human/monitoring/device acceptance remain open. Use canonical evidence
2d50e7dc2f87e459fdb4650ed3bcd24cb5bd1c1f and its tracked Agent13 handoff; do not
repeat the access question or earlier public-principal attempts. Production
remainsNO_GO. Earlier source/evidence checkpoints below preserve dated history.

## Round16 actual-main fixture correction — exact successor qualification pending

PR111 merged as `d4c361a5e39594f293c1c5ff0f996964772a7865` after all15 head
checks passed. Actual-main CI `46942544019`, verify `143680953198`, stopped in
the owner-registry browser fixture: re-enabling scripts mid-redirect stream
reproduced three undefined `push` and four undefined `$RC` errors. The native
POST now uses a separate context that stays script-disabled through redirect
and closes; the parent context stays enabled. A controlled real Next stream
gate passes all6 groups, including independent review. An intentional child
runtime error remains refused and produces a failed artifact. No runtime
error assertion, security gate or product code was loosened.

[Exact failure and correction](docs/qa/round16-main-2026-12-02/README.md) retain
source/run IDs and the causal/negative proof. The Alpine pin repair is unchanged.
New exact-head CI and actual-main/published five-image qualification are required;
no host installation, unchanged operator retry, mail or provider action occurred.
Production remains NO_GO. Earlier source results below retain their dated scope.

## Exact-head image audit for PR111 — 2 December 2026

Head `a92b42e9b16d4b47a8ad3b90b1fa773d6ed090b0`. CI run `46916600620` failed in verify job `143586192350` at the immutable local image audit, reason `high_critical_vulnerability`. API, web, IAM gateway and reference consumer each contain CVE-2026-140044 in BusyBox `1.37.0-r31` and CVE-2026-107494 in `libcrypto3`/`libssl3` `3.5.9-r2`. The IAM image had no high finding. Earlier verify steps, including the operator console, completed; WordPress run `46916599831` and theme run `46916599894` passed. No image was published and nothing was installed. The four runtime Dockerfiles now pin the downloaded Alpine v3.24 rebuilds `libcrypto3`/`libssl3` `3.5.10-r0` and `busybox`/`busybox-binsh`/`ssl_client` `1.37.0-r32`. That pin is not a qualified image. Production remains NO-GO.

## Round16 source delivery — explicit log fingerprints, successor branch

The current candidate is published from `feat/readiness-round16-20261202`.
PR110 retains the prior source and Cursor history. Its security scan flagged
three SHA-256 log digests under ambiguous old labels in commit `8d74731`.
All eight author log fingerprints were rehashed against retained bytes; they
are log content digests, not credentials. The evidence now identifies each
path, SHA-256 algorithm, digest and byte length explicitly. A successor based
on preserved Cursor `62a2cbd` avoids rewriting PR110 or its branch. Security
checks remain mandatory; this is not a scanner waiver or a qualification result.
See [fingerprint proof](docs/qa/round16-2026-12-02/publication-fingerprint-proof.json)
and the [current tracked Cursor handoff](docs/production-readiness/cursor-agent-13-round16-2026-12-02.md).

## Round16 — twelve major areas integrated, new exact-head qualification required

The [twelve-area map](docs/production-readiness/round16-major-workflows.md) and
[QA](docs/qa/round16-2026-12-02/README.md) record callback/cookie continuity,
private/consumer redirect refusal, owner DTO scope, encoding-aware CSV defense,
WordPress captured-token custody, strict privileged/operation replies and PWA
clock recovery. Existing org/session/authority controls verify without API
product changes. Cursor's 62a2cbd fixture-only repair is preserved, including the
10000/10000 effective limits of both console and capacity API children; separate
small-budget controls remain unchanged. No production-budget capacity claim.

Integrated local1152 component checks pass with 1 Docker-only skip; builds and
typechecks, 87 joined PG/API/Next/Chromium groups,5 PWA browser and4 signed-loopback
HTTP groups pass. Original100 ms fixture failure and corrected native gzip/br
compatibility regression are retained. Independent finite reviews are complete.
This new source requires its own immutable-head/native/image qualification;
earlier 62a results do not qualify the new corrections or select installation.

[Cursor Agent13](docs/production-readiness/cursor-agent-13-round16-2026-12-02.md)
preserves local 77fa7f0, accepted activation and the actual public-key-denial
blocker. The 900 seconds was imported once; the new 420 seconds adds only 77 seconds
outside coordinator coverage. No new operator login, live host/mail/provider/
WordPress estate change or physical-device acceptance. Production NO_GO.

Earlier dated entries below are retained history.

## Exact-head CI for PR110 — 2 December 2026

Head `448d5abf73c82d1bd8f7dc9d745a903aa6e04888`. CI run `46903618462` failed in verify job `143539628923` at “Verify operator console with real API and PostgreSQL”: `/v1/admin/access` returned 429 where the revocation check expects 403. Earlier checks in that step passed. Later missing-artifact uploads are the stopped job, not separate product failures. WordPress run `46903618190` and theme run `46903618276` passed. `iam-smoke` and `private-iam-console` passed. No image publisher ran for this head. The operator fixture now gives that process a larger auth-resolution and private-read budget so the same revocation check can observe 403. Production budget defaults are unchanged. No image is qualified and no host rollout is selected. Production remains NO-GO.

## Complete December2 Cursor return: TCP recovered, authenticated access blocked

Owner-forwarded local77fa7f0 supplies the prompt register, twelve package
statuses and an exact900-second Cursor interval14:08:00–14:23:00UTC. That
interval is imported once into the existing working canonical union clock;
no remote clock update is inferred. The active December2 paste now has feedback.
Prior separate batch execution can remain unknown. TCP22/443 recovered; both
existing principals refused public-key authentication with host-key checks on.
No host/IAM/WordPress/mail/backup mutation or round15 installation occurred.
The [structured attributed return](docs/qa/round15-2026-12-02/cursor-owner-forwarded-reconciliation.json)
preserves all package statuses. Source publication is owner-approved; exact
CI/native/image and authenticated-host gates remain separate. ProductionNO_GO.

## Owner-approved round15 publication and local Cursor reconciliation — 2 December 2026

The owner approved publishing the reviewed patch and opening its PR. The prior
publication block is resolved. [Cursor Agent13](docs/production-readiness/cursor-agent-13-2026-12-02.md)
is now tracked alongside the audit and twelve-area record, avoiding reliance
on missing workstation downloads. The owner forwarded local evidence
77fa7f0896311703ee73225bd09ca938785e0f34: a completed filename sweep found
no December2 audit/reconciliation/patch files. Preserve that attributed result;
it is not a complete host-package return and does not prove execution absent.
The commit was not retrievable from GitHub; fetched remote qualification still
ends atf724ec3. No new protected read, mail or rollout is inferred.

Core source remains the reviewed round15 correction. Exact immutable-head
CI/native checks and actual source-bound publication remain required. The
owner-approved source publication selects no host installation or production
acceptance. Earlier source and blocker entries below retain their dated scope.

## Round15 — twelve areas, reconciled Cursor prompts, corrective source candidate

The [twelve-area record](docs/production-readiness/round15-major-workflows.md)
and [QA](docs/qa/round15-2026-12-02/README.md) record eight reproduced defect
classes and the accepted own-authentication reconciliation guard. Integrated
local validation passes1133component cases with1Docker-only skip; API/web
build/typecheck,4production browser groups and25actual checked Go template
cases pass. Finite independent cross-reviews found no remaining blocker.

[Prompt reconciliation](docs/production-readiness/cursor-prompt-reconciliation-2026-12-02.md)
finds no later Cursor return for batches06/07/latest Agent13 in the retrieved
record; execution is unknown, not proved absent. Older accepted work stays
accepted. The fetched qualification head is stillf724ec3; no mail/operation or
new protected-host readback is inferred. The previous main publisher's real
API source-readback failure is retained; the framing defect is reproduced and
corrected. New exact-head/main CI and real source-bound publication remain
required before new installation/rollout. Cursor remains Agent13 for serialized
host work. No live mutation or production acceptance; production remainsNO_GO.

Earlier checkpoints below are historical.

## Round15 account/PWA source correction — 2 December 2026

Automatic HEAD login requests now leave the pending sign-in flow untouched, and optional BroadcastChannel denial cannot abort worker registration or local update checks. Three original regressions were reproduced before the scoped fixes. The full web suite passes253tests; typecheck/build and4new,25existing experience and5existing account production-Next/browser groups pass. The original missing-system-browser failure and local dependency-tracing limits are retained in the [scoped evidence](docs/qa/round15-2026-12-02/account-pwa.md). Native host/IAM, pointer completion and installed-device gates remain separate. No authority, runtime pin or live state changed; production remains NO_GO.

## Round14 collector correction — new candidate required

The twelve major packages from PR108 remain implemented. Main9a63bbc passed all three primary CI jobs and IAM theme; its WordPress6.9 acknowledgement checkbox timed out after34 browser passes. The new published-image collector also failed before its positive comparison. The inspector now handles omitted optional health data, records categorical failure stages and reads actual private cleanup independently of primary failures. WordPress gains bounded diagnostic categories with unchanged actions/assertions. [Evidence and independent review](docs/qa/round14-2026-12-01/collector-correction.json) retain both failures. New exact-head/main CI and actual publication qualification remain required; production stays NO_GO.

## Round15 organization, registry and operator source review — 2 December 2026

Three major areas reviewed against7ba0d4f: organization/invitation mutation
controls and owner registry/progress pass without new feature changes; operator
invitation inspection has one reproduced read-projection defect. PostgreSQL
transaction-start time could leave a queued read's expired pending invitation
marked unexpired. The scoped query now uses the database's current clock;
stored status, response authority and seven-day expiry are unchanged. The real
lock/clock regression fails before the fix and passes after it;62nativePG17.11
API groups,31web groups and API typecheck pass. [Evidence and open gates](docs/qa/round15-org-registry-2026-12-02/README.md)
keep exact-headCI/publication and actual host/human acceptance separate. No live
change, new dependency, migration, identity policy, grant or message occurred.

Earlier checkpoints below are retained history.

## Round14 — twelve major release workflows in qualification

[PR108](https://github.com/WB-DevWorld/AccessLobby/pull/108) implements twelve existing-release packages across account/session, organization/invitation, typed audit/activation, owner progress/portfolio, responsive appearance and protected deployment/recovery. [ADR020](docs/adr/020-bounded-account-and-operator-workflows.md), the [runtime guide](docs/production-readiness/round14-major-workflows.md) and [QA record](docs/qa/round14-2026-12-01/README.md) state contracts and evidence limits. Six isolated authors and scoped independent reviews are complete. Integrated local checks pass 1,033 component cases plus one Docker-only skip; typecheck and production API/web build pass. Trusted headless Chromium and exact PostgreSQL17.11 now pass all87 joined API/browser groups, alongside25 experience,5 account,6 owner-registry and15 unchanged UI groups. The account confirmation fixture declares keyboard-only input; confirmed pointer completion remains unqualified. Original failures and scoped limits are retained; final immutable hosted CI is still required.

Exact final-head/main CI, published image and independent archive verification remain required. No dependency, migration or runtime pin changed. Prior source a83b740 retains its qualification within its own scope. Cursor remains Agent13 for serialized protected work. Committed f724 remains blocked before SMTP; no operation/message/live outbox exists. The recipient stays private. No coordinator rollout, installation, mail, policy/grant/provider/schedule or WordPress estate-data change occurred. Production remains NO_GO. Earlier entries below are dated history.

## PR106complete runtime-source validation — 1 December 2026

Head1f943passed13jobs, but the image auditor refused the newly pinned nginx
source before scanning because one comparison still expected its old tag form.
The source/archive/tree-bound failure is retained. The tested complete source
path now validates all4Dockerfiles, exact dependency expectations and16input
hashes, including refused inputs. Split keyword/escape/BOM controls close a
reviewed parser gap; actual RUN/COPY continuations remain valid. All93focused
and223infra tests pass; independent review is clear within the supported Linux
source form. No severity/runtime/coverage rule changes. Fresh exact-head14jobs,
main and source-bound publication remain required. This is qualification of the
same12corrections, not a new feature count. No live change or message occurred;
production remains NO_GO. [Evidence](docs/qa/round13-2026-12-01/README.md).

## PR106runtime security follow-up — 1 December 2026

The exact9eb head passed all10WordPress jobs plus native IAM recovery/private
console, but its final five-image audit refused8HIGH OpenSSL package findings.
The full source-bound report and independent16input read are retained. A scoped
follow-up pins all8official Node/nginx FROMreferences by digest and applies two
signed checksum-bound3.5.9-r2 APKs to four runtime images; Node24.22.3 and
nginx1.31.10 are preserved. Primary manifest bytes, trusted signatures and owned
offline package controls pass;90audit/publisher and220infra tests pass. No gate
is waived. Fresh final-head Docker/audit CI and exact-main publication remain
pending. This completes12source corrections in10of12lanes; organizations and
PWA are verified without changes. Cursor remains agent13for protected work.
No rollout, installed tool, message, policy/grant/provider/schedule or WordPress
estate-data change occurred. Committedf724remains blocked before SMTP; production
remains NO_GO. [Evidence](docs/qa/round13-2026-12-01/README.md).

## PR106explicit HTTP negative-fixture context

The native analyzers/unit jobs pass after the reviewed clock annotation. The
next native failure is preserved: an HTTP-home negative control inherited the
new HTTPS CLI request context. That case now explicitly projects HTTP, asserts
its HTTP-home/HTTPS-callback preconditions, preserves refusal and restores state
in finally. No production runtime behavior or validation assertion is weakened.
Fresh exact-head qualification remains pending; no live change occurred.

## PR106WordPress qualification follow-up

Original native/archive and analyzer failures on2e9f5c5are preserved in the
round record. A clock-reading helper now declares its volatility to PHPStan
without removing rechecks; locked full level5analysis and14nativePHP cases pass.
The native qualifier now supplies the exact HTTPS WP-CLI request context instead
of relying on implicit SSL projection; strict inventory equality remains.
Original upstream-input cause remains unknown. Fresh exact-head/native CI is
required before merge or source-bound publication; no live changes occurred.

## Twelve-lane round13source candidate — 1 December 2026

Twelve work lanes are covered after PR104: nine corrected source and three
verified existing controls, producing eleven material corrections. The
[round record](docs/qa/round13-2026-12-01/README.md) binds actual source/tests and
six independent scoped reviews. Root finished two incomplete agent lanes with
explicit attribution rather than inventing agent completion.

Integrated local checks pass: API248, web225, consumer69, operations78,
scripts220, runtime39 and75source-build tests (one local Docker-only skip).
Private-IAM author runs pass76Python/11Node; build/typecheck,15production UI
and9joined receipt/outage groups pass. Native PHP8.4.27 reproduces9original
WordPress failures and all14corrected cases pass. Native PHPunit/Keycloak/Docker
and exact-head source/publication qualification remain required.

New corrections cover client mapper ambiguity, current recorded sessions,
truthful action acknowledgements, consumer setup/access lifetimes, SMTP receipt
persistence, storage response completeness, WordPress receipt/clock bounds,
private TLS-file ancestry, directory completion expiry and web bearer lifetime.
No identity policy, migration, provider, schedule, grants or dependency pins changed.

Cursor is reserved as agent13for protected existing-host work under the standing
authorization; the private paste-ready prompt is provided separately. The prior
qualifiedad84package is held for these corrections, with no new rollout/tool
installation selected. Committedf724ec3 remains BLOCKED before SMTP; no message,
operation ID or live outbox exists. Production remains NO_GO.

## Required receipt fixture follows captured-handle logout

Initial PR10454b9 CI failed at the old requirement to delete the reference cookie.
The reviewed logout correction retires captured server handles without a late
cookie deletion that can erase a fresh sign-in. The fixture now proves actual
old-browser/request denial, unchanged cookie bytes, no Set-Cookie and a distinct
usable fresh handle. Failed-callback/issuer cleanup and all30/60/90second outage
checks remain. Root reproduced the original failure; the complete corrected
joined production Next/API/PostgreSQL/Chromium fixture passes locally. Original
archive/source/failure are retained; new-head CI remains required.

## Thirteen readiness corrections — 1 December 2026

This round fixes thirteen reproduced defects in first identity mapping,
invitation completion, deliberate auth navigation, native form constraints,
consumer redirects/concurrent logout, health framing, SMTP uncertainty, backup
recipient/retention validation, JRE links, distribution inventory and web token
redirects. [Evidence and limits](docs/qa/readiness-twelve-2026-12-01/README.md)
separate local component proof from exact-head CI, publication and live acceptance.
Five finite independent reviews are complete; the ACK-state finding was corrected
before integration. Prior48765 proof stays historical, held for these subsequent
corrections; source/artifact gates require qualification on the actual successor.

Public GETs at11:30:12UTC return200 and still report8f63578. Private pins, engine
and event policy were not read. The f724ec3 SSH blocker and unsent monitoring test
remain; the recipient is already approved privately. Cursor alone serializes
protected live work. No source-agent/root live change or production acceptance.
The shared clock remains canonical on `evidence/production-readiness-20261129`.

## Retained cold-input failures and bounded cache migration

Exact71068 all6native operator and10WordPress jobs pass; whole CI/theme failed
closed on unchanged snapshot-package HTTP503 responses. All4original failed input
manifests were independently downloaded/hash-verified and retained. The cause
behind the HTTP503 responses is not established; no input, source, TLS, retry,
severity or deadline guard was waived.

The follow-up offers only the one existing main public-input cache while exact
lock/pins matchb1ad, checks the action matched key/outcome and safe partial-cache
cleanup, then runs the full new emitter. Only successful revalidation saves under
the new6-policy-file primary key. All5sequences/15key expressions and74source tests
(with1localDocker skip) pass locally. Actual GitHub restore and whole successor
qualification remain pending. [Transport evidence](docs/qa/ten-lanes-2026-11-30/retained-71068-input-failures.json).

## Parallel readiness continuation — 30 November

Owner requested at least10 concrete items and authorized agents. Exactb1ad main
CI/native/WordPress/theme and both publication workflows all pass. Root separately
downloaded/hash-verified the IAM publication, source proof, warm inputs and
five-image published audit, matched16 source input files and the separate IAM
publisher metadata, and preserved the five immutable image/runtime identities.
This qualified publication baseline is not a changed selected/live release.

The current corrective branch integrates independent reviews of activation,
recovery, backup inspection, consumer admission/session/logout, audit/session
authority and input/fence custody. Root reproduced an encoded-DTD bypass in the
shared S3 parser (four failing subcases) and now refuses decoded DOCTYPE before
entity expansion; all five focused tests pass while valid UTF16/UTF8 remain.
All10 workflow cache keys now include both archive preparation/emission policy
files. The integrated local API231/231 on actual PostgreSQL17.11, consumer57/57,
operator59/59, operations50/50, source59with1Docker skip, runtime36/36 and
recovery-helper8/8 all pass; workspace typecheck and all5cache sequences pass.
Finite sibling reviews cover consumer, account/session, archive/fence/sharedXML
and native-monitoring source. Changed-source full CI/native/image qualification
remains a separate gate. [Sixteen-item record](docs/qa/ten-lanes-2026-11-30/README.md).

The owner approved a monitoring test recipient in the current conversation.
Its value is retained only in private operator custody, never public repository
files. Actual sending/delivery/response still requires the existing protected
route. Cursor alone owns live IAM/SMTP/WordPress/deployment writes. Selected00f,
reported live8f/IAM26.7.4 and production NO-GO remain unchanged.

# Current AccessLobby work — 30 November 2026

## Runtime and authority

- Reported live API/web: `8f63578deb485a9457522f2b8ff0d4b89bb2c588`; no release promotion by this source change.
- Selected coordinated release remains `00f143a5683b5d70073ef3c2b0badd87951b82b1` and its immutable five-image manifest. A newer commit is not a deployed release.
- Cursor owns serialized protected live operations. Preserve IAM, gateway, SMTP, operator grants, legitimate WordPress activity and existing mappings; hybrid stays on, JIT and enforced mode stay off.
- Canonical task and shared active-time ledgers are on [`evidence/production-readiness-20261129`](https://github.com/WB-DevWorld/AccessLobby/tree/evidence/production-readiness-20261129/docs/production-readiness). Do not substitute this source branch's historical ledger for that clock.

## Latest build reliability follow-up

Source3aeb passes all six actual operator-tool jobs, WordPress, theme and both
native IAM/private-console jobs. Its broad verify job exhausted the480second
original-input bundle deadline at the final builder ICU package; the safe failed
manifest is retained. Whole-candidate CI did not pass and this source is not merged.

The follow-up adds a shared cache containing only public immutable archives and
packages. Every restore still runs the complete emitter/hash/size checks. Inputs
are saved immediately after successful preparation, before later build/tests;
cache availability is optional, and no secret/configuration/generated realm is
cached. All48 source-build guards pass with one local Docker-only skip. Final
cache-hit readback, images and current-head qualification remain pending.

## Current implementation candidate

This branch adds five bounded capabilities:

1. Acquire all 118 original locked IAM package inputs with bounded retries and verify their original size/hash before Docker; independently verify the 117 runtime packages before offline installation.
2. Run an existing independently reviewed activation job through the actual version-matched worker, with protected credentials and owned cleanup. Execution requires an exclusive operator window; its observed-attempt check is not an atomic concurrency fence.
3. Request a targeted native recovery email for the approved synthetic fixture, preserving policy and contact guards. A successful request is not delivered recovery acceptance.
4. Inspect the existing approved off-host prefixes using bounded read-only authenticated object access, coherent streaming readback and private-access checks. Local fixture results do not establish real-provider backup or restore success.
5. Show a clear application-entry refusal before receipt negotiation in the reference consumer, after token validation. Recheck entry after receipt work; local resource permissions remain independent. All52 consumer tests pass, including affected denial/race cases; the deployed b001 consumer is unchanged.

The native CI workflow exercises the two actual IAM/API profiles and retains source-bound success or failure reports. Source reviews and local tests passed with documented limits. Native workflow results and original-input Docker-stage qualification must be recorded from their actual runs; none is inferred here.

## Current CI correction

PR101 head `b72bbaa` failed native activation/recovery and IAM input preparation.
The activation fixture incorrectly parsed Keycloak's empty201 response as JSON;
returning the unawaited parser through asynchronous logout also lost its failure
report. The native response helper now consumes responses before cleanup and
accepts the documented empty creation/deletion responses. Three focused tests
cover those behaviors; all51 activation/recovery/helper component tests pass.

The recovery fixture now retains only allowlisted refusal names and boolean
signed-session facts to diagnose its genuine native preflight failure. The
random fixture-password construction was changed to avoid the scanner's static
credential-pattern match; it contained newly generated fixture bytes.

IAM preparation now retains safe failure categories in both its manifest and
job log; every build/publication workflow retains that manifest before Docker.
Archive-stage failures are distinguished without exposing transport exception
details. Exact native acceptance and current-head build results remain pending;
no live setting or accepted release pin was changed.

The next native run correctly refused lightweight master admin tokens that
omit required signed claims. Both disposable fixtures now explicitly request
full native tokens and report that fixture configuration; actual tool guards
remain unchanged, and the runbooks state the full-token prerequisite for live
use. All52 activation/recovery/helper tests pass. Package acquisition now
distinguishes safe HTTP status categories, retries transient responses up to
five times within the existing480second bundle deadline, and immediately
refuses permanent401/403/404 responses. Original URLs, sizes, hashes and TLS
checks remain pinned. Native and full-build results still require their new run.

Upstream pinned source confirms native `admin-cli` is created directly without
ordinary default client scopes; disabling lightweight mode alone does not
attach its subject mapper. The isolated fixture also attaches the existing
standard `basic` scope and reports that preparation. Production subject/session
checks are unchanged. A cryptographically signed missing-subject/missing-session
regression confirms recovery refuses before protected metadata or mail.

Run46455830952 retained the diagnostic that the native subject was still absent.
The fixture used an incorrect attribute name. Pinned upstream `Constants.java`
defines `client.use.lightweight.access.token.enabled`; the fixture now requires
that actual existing property before writing it. The earlier unprefixed
attribute is refused by the focused regression. No deployed setting was touched.

## Chameleon experience increment — 7 December 2026

Sign-in names the selected task, context and session controls state who and what
they affect, and the Apps directory remains usable with JavaScript disabled.
The developer and operator views distinguish an activated connection from a
verified first sign-in. Help offers a reversible browser-local lightweight mode.
The AccessLobby identity, palette and independent app authorization remain in force.

Local source checks include a compiled Next.js app, a synthetic Chromium account
fixture, owner registry checks, IAM theme checks and browser-local preference
storage refusal. These are fixture results. The installed staging user, native IAM
and physical-device journeys must be qualified on their selected images.

## Latest live qualification

Cursor evidence [`a0f7ff1`](https://github.com/WB-DevWorld/AccessLobby/commit/a0f7ff1d3e47bde7011284af2adbbba6ce15101d) records the existing activation job succeeded once and its temporary client was removed. The separate b001 consumer is deployed at its own HTTPS route, but its signed-in callback returned502 and established no local account/session. Check the exact fixture's owner-managed entry grant before diagnosing the callback. Activation grants no person entry automatically.

The missing historical fixture password does not prevent genuine targeted recovery: two delivered native reset cycles can establish P0, replace it with P1, and prove P0 denial/P1 success in fresh credential prompts. No administrative password shortcut is allowed.

Private master-browser access, current-provider backup execution/restore, real recovery, monitoring delivery/response, remaining affected live features and coordinated rollback remain separate gates. Production remains **NO-GO**. Issues59/72/74/76/85/90/10 remain open.

## First combined publication check — 7 December 2026

The first combined hosted CI run (47835858372) reached the real grant-renewal
journey and caught its assertion before the streamed editor displayed the
selected person's grant. The fixture now waits for both exact visible values
before asserting and submitting. Automatic staging candidate verification now
records a superseded publication without selecting or tagging it. An explicitly
dispatched stale release still fails. No staging write occurred.

## Staging delivery and release continuity — 7 December 2026

The publisher retains the source/tree, immutable image identity, audit and
five-role fixture outputs. The staging controller selects that same release,
compares the existing private target with its enrolled baseline, journals progress
and reads back the installed result. The continuity runbook records the supported
cohort, operated version, retained evidence, backup, recovery and resume owner.

Local verification includes real bare Git ledgers, a replay of the published
`bbf8dee` audit/fixture, a simulated Dokploy control plane and negative selection
tests. This increment adds no production permission. The first hosted publication,
private enrollment, recovery rehearsal and actual staging install have separate
acceptance records. See [workflow enrollment](docs/runbooks/staging-delivery-workflow.md).

## Historical record

The prior main-00f143a CURRENT-WORK content is preserved byte-for-byte in [the historical snapshot](docs/history/CURRENT-WORK-through-main-00f143a.md). Its older “current” paragraphs are historical evidence, not the latest disposition.

## Continuous integration gate — 7 December 2026

The required `verify` result now joins fast checks, the application verification suite,
native PostgreSQL inspection, the IAM smoke run and the private IAM console fixture.
The local status matrix exercised 22 successful, failed, skipped, cancelled or missing-result
combinations. Across the five fast Python suites, 644 tests passed and one conditional
test skipped. The contributor guide and PR template record usability, rollback and resume
requirements for each increment. Hosted checks and deployment have separate evidence.

## Round16 sessions/directories source review — 2 December 2026

The [scoped review](docs/qa/round16-sessions-directories-2026-12-02/README.md)
verifies existing recorded-session, history and directory authority/privacy
controls with76nativePG17.11 groups. Audit CSV adds defensive identity-body
framing agreement without comparing compressed Content-Length with decoded
bytes; native identity/gzip/Brotli/truncation controls preserve valid Fetch
behavior. Full web256 and API/web typechecks pass. Constructed-Response
regressions are adapter defense, not a proved native transport bypass.
No live change or production acceptance; final hosted qualification remains.

## IAM runtime security refresh · 11 December 2026 UTC

On main base `850c95a1921ee88c6fe3f2d987130033a4fb1626`, the [PR 139](https://github.com/WB-DevWorld/AccessLobby/pull/139), [PR 140](https://github.com/WB-DevWorld/AccessLobby/pull/140) and [PR 141](https://github.com/WB-DevWorld/AccessLobby/pull/141) audit reports shared 16 input hashes and an IAM finding for CVE-2026-136270. The new [lock](infra/keycloak/runtime/packages.lock.json) uses Canonical's 20261211T000000Z snapshot. Both glibc packages move to 2.39-0ubuntu8.13. Fourteen other previous versions were absent from the new signed indexes. The runtime still contains 117 packages. The [acquirer](infra/keycloak/source-build/acquire_packages.py) keeps the builder ICU input on its original snapshot.

Local evidence at 14:04 UTC on 11 December includes verified pinned Ubuntu amd64 manifest and layer, exact keyring SHA-256, three valid InRelease signatures, signed compressed and plaintext indexes, and successful `verify_lock.py --recheck-vendor`. All 117 archive sizes, hashes, package names, versions and architectures matched. The runtime bundle totals 33,634,282 bytes. APT simulated installation against the pinned base status with 13 upgrades, 25 new packages and zero removals. The runtime suite passed 40 tests. Source-build discovery passed 75 tests and skipped the Docker Compose check because Docker was unavailable locally. No runtime installation or delivery switch change. Require fresh five-image CI audit, exact required checks and separate release qualification. See the PR for hosted results.
