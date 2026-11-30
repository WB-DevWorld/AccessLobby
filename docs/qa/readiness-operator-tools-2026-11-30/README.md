# Native operator tooling and IAM input continuation — 30 November 2026

PR101 is merged as `b1ad6c412e5cccdc0f00e9143a063f094ca09b65`, with the same
tree `27c27eac56b749150e4ef6391212255538c2627f` as qualified head
`97c9d4d7a293e080f4a0fe8947411d591b733a50`. All20 head GitHub Actions checks
pass; the reviewed GitGuardian fixture false positive is skipped. The retained
original3aeb reports and failures remain separate. This is not a new selected or
deployed release. Current selected coordinated source remains00f143a;
Cursor's last reported API/web runtime remains8f63578 with IAM26.7.4.

## Completed source and qualification work

| Area | Observed result | Evidence |
|---|---|---|
| Activation response handling | Empty native201/204 responses are consumed safely; JSON rejection is awaited before logout/cleanup. | Three focused response-lifecycle tests; original failing run46450414716 retained. |
| Native administrator fixtures | Both owned engines issue full native tokens with signed subject/session claims using the actual client-prefixed setting and standard basic scope. Live token guards are unchanged. |53 component tests, including signed missing-subject/session refusal; native fixture configuration is explicit in reports. |
| Activation, selected26.8.2 | PASS, nine native checks: genuine default worker/DNS/IAM readback, one activation commit, repeat-success no-op, changed-authority refusal, helper mismatch refusal,60-second owned-session refresh and cleanup. | [Selected report](native-activation-selected.json). |
| Activation, legacy26.7.4 | PASS, the same nine native checks against the legacy immutable API/IAM pair. | [Legacy report](native-activation-legacy.json). |
| Recovery, selected26.8.2 | PASS, ten checks: genuine owned verification, real CLI, contact/subject/peer refusal, one loopback delivery, no resend, preserved policy/credentials, native UPDATE_PASSWORD form, caller session cleanup. | [Selected report](native-recovery-selected.json). |
| Recovery, legacy26.7.4 | PASS, the same ten checks against the actual legacy IAM. | [Legacy report](native-recovery-legacy.json). |
| Existing-object inspection | PASS,19 actual TLS/signature/streaming/no-write/budget/privacy/change/truncation checks in an owned fixture. | [Inspection report](native-offhost-inspection.json). |
| Report boundary | PASS in the same exact-source native workflow. | Run46456363142, job141980348618. |
| Original IAM inputs | All118 locked packages acquired and rehashed;125 published context files verified; the independent shell fence validates all117 runtime packages.45,099,874 package bytes. | [Local results and retained failures](local-qualification.json). Context manifest SHA256`ed2121bd1e300a691cb073398d20767a0844a8d825adcd281f48f9965c31e9c5`. |
| Acquisition failure handling | Safe HTTP categories and archive stages are retained in logs/manifests. Transient responses get up to five attempts within the unchanged480-second bundle deadline;401/403/404 refuse immediately. |48 source-build guard tests pass; one Docker-only local skip. All build/publication workflows retain preparation evidence before Docker. |

Native workflow: [46456363142](https://github.com/WB-DevWorld/AccessLobby/actions/runs/46456363142).
All six jobs passed. Each retained ZIP was independently downloaded and matched
to its GitHub-reported SHA256 before the source-bound JSON was retained here.
The reports identify the exact immutable runtime pairs and successful cleanup.

Theme46456363367 and all WordPress connector jobs46456363115 pass at3aeb.
Whole-candidate CI46456363109 failed its broad verify job: package acquisition
exhausted the480second bundle deadline at the final builder ICU input. Native
IAM/private-console jobs passed. [The original safe failed manifest and artifact
identity](broad-ci-input-failure.json) remain retained. No whole-candidate pass,
merge, publication or deployment follows from the other passing jobs.

Successor97c9d4d7a293e080f4a0fe8947411d591b733a50 adds only verified-public-input
cache wiring and matching documentation. The emitter is unconditional after
restore; source/archive/package verification is never skipped. Cache entries
contain no credentials, operator inputs, generated realms or build outputs and
are saved only after the full context was independently checked. Restore/save
availability is optional. Actual warm restore and full rehash pass in verify job141998096523: all118
package cache hits require zero network attempts; all125 context file identities
match the independently verified original context. Restore took two seconds and
full preparation took another two seconds. The input manifest correctly keeps
actualBuildAccepted=false: preparation is not image acceptance.

[Successor qualification](successor-ci-qualification.json) binds the actual cache,
retained ZIP and source. All six native-tool jobs46461339810, all WordPress
jobs46461339878, theme46461339860 and private-console job141998095629 pass at
exact97c. Each of the five successor native reports was independently ZIP-hash
verified and source/schema/privacy/cleanup validated; the prior3aeb reports are
preserved separately. Broad CI46461339970 and IAM-smoke both PASS. The five actual local image
audits have complete coverage, no unknown package versions and zero HIGH or
CRITICAL findings; all lower findings remain in the [full report](image-audit-97c9d4d.json).
The audited PR test-merge4960b4b, qualified head97c9d4d and normal main mergeb1ad6c4
all have exactly the same Git tree. This is local-CI image evidence, not published
or deployed-image acceptance.

The normal merge is confirmed in GitHub and fetched Git objects. All five linked
issues90/85/74/76/10 were read and updated after merge and remain open for their
actual live/human/operations gates. Main followupCI46466293494, theme46466293492,
WordPress46466293486 and native tools46466293651 were running or queued at
checkpoint. Publication follows successful producer workflows and has not been
accepted here. Selected/live pins are unchanged. The [eight tool/runbook
hashes](tool-bytes-97c9d4d.json) independently match the exact Git objects.

## Preserved failures and correction limits

The first activation fixture parsed an empty creation response as JSON and let
that rejected parser escape during asynchronous logout. A later native run
correctly refused missing signed subjects. The initial fixture token-mode
change used an incorrect unprefixed attribute; pinned upstream
`models/Constants.java` defines `client.use.lightweight.access.token.enabled`.
The corrected fixture requires the actual existing property before writing it.
Earlier failed reports remain failures; they are not relabeled as passes.

The source archive at pinned upstream commit e514445f confirms that native
admin-cli is created directly and enables lightweight access tokens. The owned
fixture explicitly requests full tokens and attaches the standard basic mapper.
This does not establish a conforming live human token, authorize live master
client policy changes, or weaken the real tools' signed-subject/session checks.

The scanner's fixture-password match pointed to a static prefix combined with
new random bytes. No stored real password was present. The construction now
starts with generated random data. GitGuardian check141980362375 was explicitly
classified through its supported `Skip: false positive` action; native UI
confirmed that classification and the check conclusion is `skipped`. Global
scanner configuration and branch history are unchanged. The external incident
directory still displaying Triggered is not relabeled as closed. The same
reviewed original finding on successor check141998130339 was classified through
the supported false-positive action, and the UI and check API both confirm
skipped. This is a reviewed false-positive result, not a passed secret scan.

Superseded CI/theme runs were cancelled after preserving their relevant failure
evidence. The actual3aeb failure and successful scoped results were preserved. The97c
runs completed successfully and were not cancelled. No artifact was deleted, protection
removed, or published/live image changed.

## Live acceptance and restart point

Cursor evidencea0f7ff1 establishes the existing private activation succeeded
once at14:36:49UTC, with the same client/registry and temporary-client cleanup.
The separate b001 HTTPS consumer is deployed but its genuine callback returned502
without a local account/session. App activation does not grant a person entry.
The canonical task/dependency ledger now records those separate outcomes rather
than continuing to call that activation queued.

Use [Cursor batch04](../../production-readiness/cursor-batch-04.md) for exact
consumer admission, fresh session/history, audit CSV, real-inbox two-cycle
recovery, existing-provider inspection and private-console browser acceptance.
Preserve the earlier batches and accepted evidence. The batch has been prepared;
it has not been sent to or executed by Cursor through this session.

Actual provider objects/scheduled execution, matching-format isolated restore,
monitoring delivery/response, live human recovery, new-source publication/release selection and affected
live flows remain unaccepted. Production
remains **NO-GO**. Native loopback email/form evidence is not a completed real
password recovery, and a downloaded object hash is not proof of backup capture.
