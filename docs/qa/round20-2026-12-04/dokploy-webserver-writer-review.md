# Dokploy web-server writer scope — 4 December 2026

The official `Dokploy/dokploy` tag `v0.31.1` resolves to commit
`68dd5fa59d2218dc39c1e732e3c72c426293839c`, tree
`bb20f8bbccf9ab6fd6f0e02f0def9921b93cd74d`. The tag is a lightweight commit
reference. A clean sparse Git checkout and separate GitHub file reads agree on
all inspected file blobs. The companion JSON records seven exact blob IDs,
SHA256 values, immutable public source URLs and relevant line windows.

This is upstream source expectation. No installed Dokploy writer bytes, actual
job fields, S3 objects or runtime configuration were read in this review. The
specific web-server job `WlXcBdUVpX9hYTbFBiw0T` remains uninspected; its effective
folder has not been selected. The observed PostgreSQL compose-parent mapping
must not be copied to this different writer.

## Exact branch and object construction

The scheduled dispatcher in `packages/server/src/utils/backups/utils.ts:28–51`
selects the web-server writer when `backupType` is `database` and `databaseType`
is `web-server`. `runWebServerBackup` also returns without capture in cloud mode
(`web-server.ts:31–34`). Its object path is constructed at `web-server.ts:53`.

The logical object folder consists of the BACKUP ROW's own `appName`, a slash,
and the stored prefix after `trim()` and leading/trailing slash removal. A
nonempty normalized prefix gets one trailing slash; an empty normalized prefix
adds nothing. No compose parent, service name, application label or job ID is
substituted for `backup.appName` in this writer.

Thus a one-character stored prefix is not itself the listing scope. `/` or a
single whitespace character would normalize empty; an ordinary character would
remain an additional component. Those are examples, not observations of this
job's actual stored value. The job's exact own appName provides the outer folder
only after that runtime field is read and validated. Unsafe/ambiguous components
or unsupported backend encoding remain a stopped selection, not a reason to
broaden the search.

`utils.ts:61–75` builds the filename from fixed `webserver-backup`, an optional
truthy `customName`, and the UTC execution-time ISO timestamp including
milliseconds, with colon/period replaced by hyphens, followed by `.zip`. The
03:00 schedule is insufficient to infer that exact execution-time filename.
An exact key requires a bounded folder listing or an existing producer-side
archive/object reference. None was invented here.

## Minimal private runtime read before any listing

Read exactly this job row's `backupId`, `backupType`, `databaseType`, `appName`,
`prefix`, `customName` and `destinationId`. Confirm the actual dispatch/installed
handler binding and non-cloud execution context. `findBackupById` at
`packages/server/src/services/backup.ts:28–55` is the upstream record lookup;
its relation data is not a replacement for the row's own appName.

Privately reconcile the selected destination's ID, endpoint, region, bucket,
provider and additional flags with the already approved destination. Base S3
flags are generated at `utils.ts:78–98`; additional flags are appended afterwards
and must be checked for effective overrides or key-encoding changes. No access
key, secret, encryption key or other credential value needs to be returned.
Keep actual destination values and derived folder/key private. No destination,
retention, provider, schedule or stored prefix is changed.

For the baseline/coverage record, read `enabled`, `schedule`, `keepLatestCount`
and the `includeEncryptionKey` BOOLEAN. The latter affects capture coverage,
not object-key naming. For the native job-specific reader below, also confirm
that the compose/database relation FKs are absent or that its fallback resolves
exactly the writer's own row appName; no unrelated parent data needs to be
listed. Current row fields establish current configuration only. Binding an old
03:00 execution to these fields still needs dated native execution/configuration
custody; a mutable present row does not prove historical values.

After those readbacks agree, construct one approved exact writer-folder prefix
and use the existing qualified inspector's metadata-only list with its current
object/page/byte/time limits. Retain empty-list failure and all privacy refusals.
No bucket-root search, alternative parent search, object GET, download, backup
execution or restore is part of this source-review result.

## Existing list methods differ in scope

The generic `backup.listBackupFiles` router at
`apps/dokploy/server/api/routers/backup.ts:535–548` splits search at its last
slash. A search with NO slash leaves its base directory empty and executes the
listing at bucket root, then filters results afterwards. Passing the stored
one-character prefix directly to that generic search would therefore not be a
bounded job-folder lookup. It is not the method for this discovery.

The job-specific `backup.listBackupFilesByBackupId` read route at router600–602
calls `packages/server/src/utils/backups/files.ts:112–139`. Its path comes from
`getBackupFolder` and includes only `.zip` for a web-server type. However,
`getBackupFolder` at `utils.ts:313–330` prefers populated compose/database
relations before falling back to the backup row appName. Therefore verify its
resolved path equals the web writer's direct row-appName folder before using
that read route. That implementation also has no explicit object/page/total
wall bound in the listing itself, so the already qualified bounded inspector is
the concrete continuation when the exact folder is known. No native listing
route was invoked by this worker. Generating a download URL, running a manual
backup and running retention are separate operations and unnecessary for the
metadata read described here.

## Capture format and recovery implications

The web-server writer constructs a ZIP containing a custom-format Dokploy
PostgreSQL dump and copied filesystem. Its source uses `pg_dump -Fc` even though
the inner name is `database.sql`; the filesystem key export is conditional on
the job's includeEncryptionKey boolean (`web-server.ts:73–108`). Source names or
that boolean do not prove actual archive coverage, encryption or recoverability.
The ZIP path is statted/uploaded and the temporary working directory is removed
in finally (`web-server.ts:113–135`); existing dated native logs may therefore
be useful, but a retained local producer archive cannot be presumed available.

Separately, the same pinned `utils.ts:106–111` generates the PostgreSQL database
backup command with custom-format `pg_dump -Fc` piped through gzip. Accordingly,
the upstream expectation for the reported `.sql.gz` database objects is a
GZIP-WRAPPED CUSTOM ARCHIVE, not necessarily plain SQL. Installed source match
and actual full-byte/format validation remain required. The new offline gzip
helper can report PGDMP signature presence but does not validate custom archive
semantics, publish a decompressed archive or choose/execute a restore. The old
conditional plain-SQL psql template must not be used merely because of `.sql.gz`.
A matching native custom-archive reader is selected only after the actual format
is established under protected isolated recovery custody.

No live host read, provider list/GET, capture, restore, SQL output or SMTP
submission occurred. The existing monitoring acceptance consumes its one-shot
authority; preserve its acknowledgement/event/outbox, with no resend/reset.
Production remains NO_GO.
