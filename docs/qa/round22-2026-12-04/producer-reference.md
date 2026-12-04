# Round22 — existing producer-log read added to recovery guidance

Baseline: main `a90c5ebec0b5ccc17540ad8162526fe3093bbf61`. The existing
[recovery runbook](../../runbooks/recovery.md#existing-dokploy-producer-log-association)
now describes one missing operational read; no runtime code or new CLI changed.

Official Dokploy `v0.31.1` resolves to
`68dd5fa59d2218dc39c1e732e3c72c426293839c`. Its backup command builder logs
`containerSearch`, credential-redacted `rcloneCommand` and `logPath` before
execution. The deployment builder binds a specific backupId to deploymentId and
logPath. That gives the proposed existing-record association:

`backupId → deploymentId → logPath → matching control-plane stdout intended target`.

The [source packet](producer-reference.json) pins five official files with exact
Git blobs/SHA256 and immutable links. The actual pinned TypeScript credential
redactor was invoked locally under Node24.22.3 with owned synthetic values:
access/secret values were removed and the synthetic target survived. Source
hashes match their Git blob identities. No installed handler, actual log record,
provider object or native producer association was collected.

The runbook bounds this to one already observed execution window per job,
120seconds of historical time,200lines,64KiB and20seconds wall time. It retains
private custody and explicitly handles pretty/multiline output, truncation and
missing records. It authorizes no new probe/capture/listing and treats emission
as intent, never a stage exit, checksum, upload receipt, privacy or trusted
producer attestation. Existing400 refusal and recovery gates remain intact.

The packet also records the earlier local applicability check: the actual
recovered private monitoring manifest passes only the qualified receipt reader's
pure schema validator. No host config/event/outbox, credential or receipt was
opened, and no private recipient/path value was emitted. The owner-observed
arrival/acknowledgement stays accepted at its scope; one-shot authority remains
consumed with no resend/reset. This documentation makes no new delivery claim.

Validation: pinned-source/hash review, actual synthetic redactor invocation,
scope/privacy review and `git diff --check`. No runtime test rerun was needed for
this documentation-only change. No host, provider or mail action occurred.
Production remains **NO_GO**.
