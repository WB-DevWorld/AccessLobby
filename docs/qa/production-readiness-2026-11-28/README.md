# Existing-environment readiness candidate — 28 November 2026

**Disposition: NO-GO for production promotion.** This candidate implements the next dependency-ready mission packages. Exact source CI/image qualification and protected-host acceptance remain required. The owner directed this mission to finalize the existing setup; no separate production target is invented or requested again.

## What changed

| Package | Implemented behavior | Evidence and remaining boundary |
|---|---|---|
| Identity and API dependencies | Stable first-login mapping across independent pools/processes; bounded connection, queue, lock and query deadlines; idle/active database failures cannot crash the API or recycle uncertain transactions | Actual PostgreSQL17.11 failure/restart/rollback tests. No live DB outage was induced |
| Current authority | Same verified person/provider/client, cutoff, expiry and recorded session are checked after queued private work; owner/admin/organization actions and private CSV reads keep transaction fences | Native DB tests and joined HTTP regression; no grant bootstrap or live status change |
| Receipt and admission completion | Recheck stored receipt and current grant after awaited policy; erased receipts cannot revive; wall-clock expiry applies after actual SQL waits; launch discovery cannot outlive admission | Native tests; local outage component report below. Other peers retain their own contract obligations |
| Protocol | Explicit API bearer expiry; ID token subject/issue/expiry/nonce and single-client audience; web verifies/binds access token before resolution | Real signed local protocol tests; no substituted engine claims |
| Organizations | Exact bounded native action fields and confirmed replies; full invite/role/removal/leave flow; current-owner safeguards | Nine native no-JavaScript browser groups pass. Two route-wide loading boundaries removed so authorized content renders without a client reveal; other skeletons remain |
| Human recovery | Public help remains available to signed-out/ended-cookie users; concise native IAM messages; genuine native delivery/action/reset/expiry fixture added | Local mail/browser assertion tests pass; actual Keycloak delivery/recovery fixture is required CI. Actual existing-inbox recovery is Cursor's separate lane |
| Operator verification | Signed engine ACR2 plus current DB role through every admin handler; deliberate Code+PKCE verification, safe queryless return, stale forms return to GET without replay | Default flag stays false. Protected cutoff command invalidates old authentication/receipts without changing durable IDs/grants. Native engine/API proof is required CI; human enrollment/live enforcement and independent recovery are not accepted |
| Request budgets | Bounded per-process socket/verified-person budgets, capped tables and fixed JSON429/Retry-After | Sixteen deterministic cases pass; actual compiled API5groups/18small requests pass with independent control and unchanged records ([report](request-budgets-local.json)). Proxy aggregation/native IAM signup/reset limits remain separate |
| Migration/rollback | Cross-process transaction advisory lock before DDL; atomic full manifest; real previous/current binary and receipt-cookie rollback rehearsals | Local migration9 and web-binary7 groups pass at recorded component snapshots. Old8f is compatibility evidence, not a security-approved production fallback |
| Backup/monitoring | Encrypted scoped off-host upload/readback/retention, independent store/config jobs, least-privilege monitoring and approved-only alert routing, systemd timers | Twenty actual TLS/crypto/local SMTP fixture tests pass. Required CI uses actual PG tools. Actual OVH/scheduled jobs/full IAM login restore/alert receipt+human response remain unrun |
| Runtime/dependencies | Same-line Node24.22.3 and NGINX1.31.10 source updates; required pinned source-built CI image audit | Official npm production/full-lock audits show zero findings, signatures verified at the recorded lock. Actual built OS/Node/JAR image scans remain unrun until CI; no blanket security approval |
| Capacity and UI | Bounded directory/CSV responses, controls before secondary text, shorter four-page copy, daily operator guide | Capacity6groups/136requests at a component snapshot; four-page114-control invariant and round2 browser11groups pass. Local timing is not a service SLA or saturation test |

## Combined local checks

- API:225/225 tests, zero skipped, with actual owned PostgreSQL17.11; includes16 request-budget cases.
- Web:205/205 tests, zero skipped; reference consumer:41/41, zero skipped.
- Python scripts:119; private IAM:68; operations:20, all passing. These scopes overlap other focused results and must not be added as unique acceptance gates.
- Real browser/mail/RFC assertion helpers:8/8. Native MFA API isolation/cleanup:4/4 with actual PG17.11; this is fixture infrastructure, not native MFA acceptance.
- Production UI browser:15/15, including native destructive confirmations, disabled-script POST, public recovery, request/grant controls and200% text at390px without overflow.
- Operator verification browser:10/10 with actual production Next, local signed issuer and synthetic API. Native Keycloak/API gate is explicitly separate.
- Combined API/web typechecks and production builds pass. Joined operator/organization/HTTP/capacity browser suite:76/76groups pass in the integrated local candidate ([report](joined-console-local.json)); exact-source CI remains required.

Local runs are explicitly dirty worktree/component snapshots. CI binds the committed head, built main/CLI and artifacts. An accepted component snapshot is not falsely relabeled final-source, container, staging or production acceptance.

## Actual outage and rollback records

[Receipt outage component](receipt-outage-local.json) records nine actual loopback PostgreSQL/API/Next/Chromium groups, a90.131second outage window, protected grace before90seconds and503 after, no baseline extension by delayed failure, cold-process denial and recovery with the same cookie. The independent control had143+seconds validity. Its source hashes are explicit; the current candidate is re-run by required CI.

[Web rollback component](web-rollback-local.json) records seven actual old8f/current compiled-binary groups. The actual old web rejects both ended and unended nested receipt envelopes, while its legacy positive control works. Fresh authentication and the web-before-API rollback/API-before-web rollout order are required. Unsupported new-web/old-API fails closed. No live image/schema rollback is claimed.

The [migration rehearsal](../production-migration-2026-11-28/README.md) retains all15 original SQL files and absent reserved007/008, real late failure rollback, concurrent process delivery and previous/current binary continuity. The [capacity](../production-capacity-2026-11-28/report.json) and [dependency inventories](../production-dependencies-2026-11-28/README.md) retain their exact scope and component identities.

## Findings and test history

The local first combined API run exposed a suspension-test preflight that now took a person lock earlier than the test expected. Its receipt-transaction test now isolates that preflight and observes the exact owned blocking PID; retained API225 passes. The first organization browser run found genuinely hidden no-JavaScript content; the two route-wide reveal boundaries were removed and all nine journeys pass.

The new operator wrapper legitimately waits earlier at the actor read; its HTTP fixture observes that actual query and owned PID rather than assuming the old mutation query. The UI-only fake DELETE reply was updated to the real confirmed removed-person contract; public recovery now has its own positive test rather than an obsolete sign-in expectation. A first verification-browser setup lacked the local executable override; the corrected invocation passes10groups. A Help pointer-stability timeout is retained in the local log; the explicit native keyboard disclosure path is checked with visible state and an open assertion. No failed assertion was converted into a success notice or missing-engine fallback.

Multiple finite independent source reviews found and corrected current grant-expiry, query-parameter connection-override, toolchain-bootstrap and cleanup defects. Two secondary review turns did not complete under automated tooling restrictions and are not counted as passed independent reviews. The final independent release-review gate remains open.

## Runtime, live lanes and preserved data

[Fresh public health](public-health.json) at20:55UTC reports live/ready200 and source8f63578. Latest remote qualification remains20595397. No root deployment/realm/DNS/SMTP/WordPress/role mutation occurred. PR91/3ac2 source and its publication remain historical qualified evidence; its promotion instruction is explicitly superseded by this mission's successor hold.

Cursor alone executes the [bounded live batch](../../production-readiness/cursor-batch-01.md): metadata-only private-IAM diagnosis, genuine delivered recovery using the existing controlled inbox/account, read-only current backup/alert inspection and preparation for the already proof-verified disposable app. New source/pins require a separate exact qualified handoff.

Keep existing owner grants, issuer,300second tokens, Forward Email587/auth/STARTTLS, realm verification/duplicate policy and all accepted users/mappings/orders/roles/guest/coming-soon settings. WordPress remains alpha.9/hybrid/JIToff/enforcedoff. Live private Keycloak access, app activation/consumer, owner journeys, installed mobile, current off-host recovery/monitor response and production promotion remain independent unqualified gates.

Use the [daily operator guide](../../runbooks/accesslobby-operator-daily-guide.md), [operations runbook](../../runbooks/production-operations.md), [privileged verification/recovery](../../runbooks/privileged-mfa.md), [task ledger](../../production-readiness/task-ledger.json) and [shared active clock](../../production-readiness/active-work.json) for continuation. No renewed generic authorization is needed.

## First committed CI result and correction

PR92 source50212322 (treeceaea618) started CI46189737190 and retained WordPress/theme/PWA checks. The actual PG17.11 backup/encryption/isolated two-store restore step passed before verify failed because the new browser assertion tests ran before Chromium was installed. Both browser assertions now run after the existing required installation; no check or failing assertion was removed. Later missing-artifact errors reflected unexecuted downstream checks, not fabricated success. Exact successor CI remains required. Main ruleset23998346 requires verify and iam-smoke and zero approving reviews; all additional candidate checks remain part of this release gate. No policy or bypass was changed.

The first native human-recovery CI reached the actual26.7.4 engine and timed out in a broad verification phase; its owned engine cleanup is observed ([report](ci-first-human-recovery.json)). Pinned engine templates prove two later input-only selectors were wrong: reset/update use native buttons. They are corrected, and the helper now follows only a bounded exact-owned native action continuation when offered, with granular boolean/status-only diagnostics. The original first timeout cause remains unproven; genuine signed callback/mail/expiry gates are unchanged and the successor native run must pass. Native recovery and MFA execute independently after failures while each remains a hard gate.

The first public-PWA run used the obsolete September91e1a661 expected build and failed its exact published-worker assertion ([report](ci-first-public-pwa.json)). A fresh public worker read independently matches the already selected8f63578. The workflow now expects that recorded live source, not the PR head or a value automatically accepted from the network. A strict recovery-page profile distinguishes current legacy sign-in from the successor public neutral-help page for later actual rollout checks. This public workflow does not qualify a not-yet-deployed candidate.

The [actual PG-tool CI report](ci-first-operations.json) records PG170011, two custom dumps, authenticated encryption/readback/decryption and two isolated restores,15identity migrations and preserved identity link. Its separate IAM table fixture is explicitly not a genuine IAM login restore.

## Second committed CI and bounded fixes

Successor84315e87 (CI46190842246, tested merge50746692) passes the exact selected-live public PWA workflow, theme and genuine private-console CI. Verify correctly refuses the new private-input unit fixture under GitHub's world-writable shared-memory ancestor. That test now uses an actual private HOME directory, retains symlink/exclusive-receipt checks, and adds an owned writable-ancestor refusal case; the production protected-path function is byte-identical. Native MFA inputs similarly move from checkout ancestry to a fresh0700 owned HOME directory. Its first native profile failure had no signed/OTP/API evidence; no such pass is inferred ([report](ci-second-mfa.json)). Granular private-tool refusal categories and the pinned native password-button fix will identify/prove the next run.

The [second human report](ci-second-human.json) proves actual native registration, delivered verification and transition to a native password form, while the original callback remains incomplete. The helper now reads fixed owned-user/verification/action/credential booleans, completes only that exact native UPDATE_PASSWORD continuation using the controlled initial credential, then requires the ORIGINAL signed Code+PKCE/nonce/verified callback and a separate fresh login with the same subject. Unknown actions fail; no credential/email API write or forged claim is used. Local retained private68 and browser/mail/RFC/privacy9 pass after these corrections. Full native engine acceptance remains pending the exact successor.
