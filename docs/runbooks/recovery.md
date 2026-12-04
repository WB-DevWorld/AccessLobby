# Backup, restore and rollback

Back up **both** Keycloak and AccessLobby PostgreSQL independently with encrypted off-host retention and tested credentials. Realm JSON is configuration, not a backup of users, events or sessions. Capture a consistent `pg_dump -Fc` from each database; verify nonzero output and archive checksums outside the service host. Backups and recovery access must not depend on AccessLobby login.

Restore drill: create isolated empty staging databases; restore each dump with `pg_restore --clean --if-exists --no-owner` to its corresponding store; launch the pinned IAM and API versions against these isolated copies without public routing; verify person/link counts, issuer mapping and login with a test account. Never restore production dumps into a public test endpoint. Record date, source backup ID, checksum, versions, test results and elapsed recovery time.

Rollback: retain previous image digests and versioned migrations. Confirm compatibility of the previous binary with new schema before rolling back. No destructive migration is allowed without a rehearsed restoration and owner decision. If identity service fails, isolate ingress, retain audit/log evidence, restore from out-of-band access and requalify login and peer authorization before traffic returns.

## Existing Dokploy producer-log association

This is a read of existing records, not a capture, provider request or restore.
Official Dokploy `v0.31.1`, commit
`68dd5fa59d2218dc39c1e732e3c72c426293839c`, emits the intended rclone target and
its deployment `logPath` to control-plane stdout before executing a database
backup. The [five-file pinned source review](../qa/round22-2026-12-04/producer-reference.json)
records exact Git blobs, SHA256 values and line references. This upstream
expectation is not proof that the installed handler or retained logs match.

Through existing private operator custody, select only an already observed
IAM/identity backup execution. Bind its exact `backupId` to `deploymentId`,
`logPath` and recorded execution interval/status. Then inspect the already
running Dokploy control-plane container's existing stdout for a companion
record with that **same exact logPath**. Its `rcloneCommand` contains the
intended bucket/key; `containerSearch` describes the source service. Compare
those privately with the existing selected-object inventory and observed native
container/service. The deployment-log appName is not the compose-parent object
folder. Require one complete, unique companion record; cut or mixed fields do
not establish the join. Do not invent a key or substitute today's mutable
configuration.

Use one preselected historical window per execution, at most120seconds of log
time and200lines, with a64KiB output cap and20second wall limit. Base the window
on the recorded execution, not a schedule or assumed current date. Keep any
excerpt only in existing private operator custody with0700parent/0600file modes;
raw commands, keys, endpoints, paths and possible additional credentials do not
belong in Git or public returns. Pino-pretty can emit colored multiline fields;
a JSON-only filter can miss the record. Missing, ambiguous, rotated or truncated
records are an explicit unresolved result; do not automatically widen the
window, tail, target container or search scope.

Return only categorical association/mismatch facts, safe existing job/deployment
IDs and actual UTC observations. A command-emission match is **not** a stage exit,
checksum, upload receipt, privacy proof or trusted capture attestation. No such
actual association has yet been observed. Original anonymous400 inspection
refusal and absent retained downloads remain unchanged: no probe replay,
bucket-root listing, retention, capture or download follows from this read.
Corresponding-store restore, fresh login and untouched rollback remain separate.
