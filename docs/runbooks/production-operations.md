# Production backup and monitoring jobs

This is executable preparation for R5.04/R5.08, not evidence of a host installation, scheduled delivery, OVH access, human alert response or full IAM recovery. The runners make no IAM/application mutation and never restore a database. Preserve the selected release, issuer, current users, operator grants, WordPress state and existing SMTP settings.

The historical off-host destination is the existing OVH S3 storage in `rbx` (bucket name kept private). Its bucket name, current endpoint, authorized environment prefix, credentials, bucket policy and recovery access must be discovered privately by Cursor. Do not infer permission for another bucket, provider, prefix or recipient. Discover the existing approved alert destination privately; no address is invented here. Recovery credentials and the private decryption key must remain usable through independent operator access without AccessLobby sign-in.

## Machinery and exact success meaning

`infra/operations/backup.py` runs independent `identity`, `iam` and `configuration` jobs. Each has its own nonblocking process lock, service and daily UTC timer. Missing or malformed configuration, tools, credentials, archive validation, encryption, network, ACL, readback or retention all produce a nonzero exit. There is no dry-run success mode. Linux main-thread absolute signal deadlines also bound manual CLI execution: 900 seconds per storage request including slow headers/bodies/DNS, 15 seconds per HTTPS probe, 60 seconds per alert delivery, 150 seconds per monitor cycle and 3500 seconds per backup job. Existing outer deadlines are preserved when these scopes nest; per-socket timeouts are additional bounds, not substitutes.

Database jobs use the selected host's actual PostgreSQL 17 tools and protected `PGSERVICEFILE`/`PGPASSFILE`. No password/connection URI is placed in arguments, command output or a generated receipt. Both stores use separate custom-format dumps with `--no-owner --no-acl`, a bounded lock wait, output-size/time limits and actual `pg_restore --list` validation. IAM and identity are independently consistent snapshots, not one distributed transaction. Record the two observed capture intervals when choosing a recovery pair. Database metadata is observed **before** the dump and labeled with its own timestamp; the receipt does not assert that a concurrent migration was impossible. Identity receipts include only a hash/count of the observed migration inventory.

Plaintext dumps/configuration exist only in a private tmpfs work directory. The systemd services allocate a different `RuntimeDirectory` per job and remove it on service stop, including failed/terminated runs. Core dumps are disabled. Ensure the host has encrypted swap or no swap; tmpfs alone does not prevent paging. Default dump size is 256 MiB and a job needs at least three times its configured maximum free in tmpfs. Tune the explicit dump limit, RAM/service limit and timeout together against observed database size; refusal is safer than an unbounded dump.

Only a dedicated **public** RSA encryption certificate goes on the backup host. Supported RSA size is 3072–8192 bits, with at least seven days remaining. Encryption uses OpenSSL CMS AuthEnvelopedData, AES-256-GCM and RSA-OAEP/SHA-256. The independently held recovery private key never reaches this job. A successful local encrypt is not a recovery rehearsal.

Uploads use HTTPS with chain/hostname verification and SigV4, a private object ACL and create-only conditional PUT. Literal loopback, unspecified, link-local and mapped equivalents, including libc's noncanonical numeric aliases, are refused as off-host targets. The operator must independently confirm actual storage/host separation and authorized DNS; a hostname alone does not attest host ownership. After upload, the job reads the object ACL and **all ciphertext bytes back**, requiring the exact SHA-256 and size. Generated names bind timestamp, UUID and ciphertext SHA-256. Retention lists only the configured environment/kind prefix and only these exact generated `.cms` names. Before **any** expired deletion, it independently verifies private ACL and all ciphertext/name-bound hashes for every newest minimum-copy retained object. An uncertain newer orphan therefore stops retention before any older deletion. It retains at least two verified newest copies and every nonexpired copy; legacy/manual names are untouched. A malformed listing or denied delete fails the job. Do not claim immutable/WORM backup protection: configure and independently test the existing bucket's versioning/retention/access policy as required; this client does not invent that policy.

Only after all steps succeed does the private `backup-KIND-last-success.json` advance. `backup-KIND-latest.json` records each completed attempt, including a failure after a valid upload. A retention failure cannot become a completed-success receipt. A killed job may leave no completed-attempt receipt; freshness alarms and the systemd result remain necessary. Protected receipts include task/run ID, UTC interval, configured source/environment, actual observed server version, ciphertext hash/size, private object reference and verified upload/ACL flags. The configured source is operator provenance, not an independent running-image attestation. Public stdout contains only task/run ID, status, completion time and a verification boolean, never an object reference or underlying error text.

`monitor.py` checks backup freshness/latest failures, HTTPS service/source/issuer responses, verified certificate lifetime, activation queue failure/staleness, current IAM login-error aggregates and bounded API error-log counters. It selects no provider/session/person values from either database and retains no raw log line. API stderr is included because `identity.unavailable` and `database.connection_failed` are error signals; only fixed aggregate counters survive. Missing data, disabled IAM event storage, command failure, oversized output, stale/failed backup, stale queue or certificate/HTTP/source failure is a failing check. A clear activation queue does not prove a worker is installed/running, and successful discovery does not prove a genuine login or mail delivery.

The latest successful backup and last-success receipt must agree and belong to
the monitor's configured environment. An interrupted two-file receipt advance,
unverified latest report or another environment's receipts cannot borrow an
older run's integrity. A mismatch fails visibly without rewriting either
private receipt; reconcile the exact capture/run through existing operator
access. Tool source provenance need not equal the running application's source.
Health and fixed metric JSON reject duplicate fields and nonfinite values;
HTTPS probes also refuse unsupported transfer framing or simultaneous
Transfer-Encoding and Content-Length. Valid bounded chunked and ordinary
length/close-delimited replies remain supported.

Monitoring writes a private, deduplicated outbox. Sending is disabled until an already approved destination is explicitly configured. Enabled SMTP requires authenticated STARTTLS on 587 or implicit TLS on 465, normal certificate verification, a protected password file and recipient acceptance. `smtp-accepted` means SMTP acceptance, not inbox delivery or human response. The one-hour duplicate bound requires nonnegative age and binds task/environment/source/route as well as failure codes. Clock rollback or a changed approved recipient cannot silently inherit an old delivery. Delivery problems never turn failed checks green.

An accepted receipt with a missing, malformed, timezone-less or future acceptance time fails visibly as `alert_acceptance_receipt_invalid`. Its stored acceptance is preserved unchanged and the same fingerprint is not submitted again. Reconcile the private receipt and clock through the existing operator route. A valid timestamp retains the one-hour renewal boundary; a separately approved changed recipient remains a separate route.

An explicit SMTP refusal leaves a pending event. A lost acknowledgement or interruption after submission starts leaves `smtp-acceptance-unconfirmed` and reports `alert_delivery_unconfirmed`. If acceptance was observed but saving its receipt failed, `smtp-acceptance-receipt-unconfirmed` / `alert_acceptance_receipt_unconfirmed` retains the known acceptance and `smtpAcceptedAt` separately from storage uncertainty. The monitor's safe failure report preserves that fact even if the outbox cannot be updated. Neither state proves inbox delivery or a human response. Both block automatic resubmission of the same fingerprint: inspect the private outbox and existing provider evidence through the established operator route, resolve the outcome, and only then decide on a repeat. Do not erase an uncertain marker simply to obtain a successful test.

HTTPS health probes reject malformed, duplicate, oversized or incomplete declared response lengths. A valid JSON prefix in a truncated body does not establish a healthy service.

An independent host must observe host-loss/public failures. The separate `--external-only` mode and external timer perform only HTTPS/TLS/source/issuer checks and report task `external-monitor`; they never manufacture local backup/login/queue results. Install this on an **existing approved independent host**, not another service on the same failure domain. Its availability, delivery route and actual response remain acceptance gates. Same-host self-monitoring cannot report its own complete host failure.

## Protected configuration and host installation queue

These are proposed standard install paths, not disclosed live host paths. Cursor records real protected references privately.

1. Confirm the actual approved environment, current source/digests, distinct IAM/identity stores and out-of-band operator access. Confirm the existing authorized OVH bucket/prefix and alert recipient. Inspect existing host schedules first; do not install competing jobs or alter unrelated Dokploy backups.
2. Install reviewed Python modules from this directory into root-owned `/opt/accesslobby-operations` without source packs, tests, credentials or generated realm files. Use the host's actual versioned PostgreSQL 17 `pg_dump`, `pg_restore`, `psql`, OpenSSL and, for local API log sampling, Docker executable. Tool paths must name protected regular executables, not symlinks or JSON command arrays. No new package/provider is implicitly approved by this runbook.
3. Prepare root-only `/etc/accesslobby-operations`. Independently provision separate read-only IAM/identity backup credentials and monitoring privileges through the existing protected mechanism. Backup access needs all required schema/data within its own store, without superuser, IAM-admin or application write authority. Monitoring needs only the fixed aggregates below. Restrict database/pg_hba/connect privileges to the intended store and source. Do not publish DB ports; use an observed existing protected host-to-database route.
4. Prepare a dedicated supported public encryption certificate. Privately prove custody/access to its matching private key on the recovery side and record the public certificate fingerprint. Keep key rotation/recovery references independently available. Do not include the full ACME store, unrelated host keys or private-IAM certificate material in the generic configuration file list. This job does not change certificate-store security boundaries.
5. Create separate `backup-identity.json`, `backup-iam.json`, `backup-configuration.json`, and `monitor.json` with mode 0600, protected parents, no symlinks and exact schema below. Backup work directories must respectively be `/run/accesslobby-backup-identity`, `/run/accesslobby-backup-iam`, `/run/accesslobby-backup-configuration`; monitor work directory is `/run/accesslobby-monitor`. Shared state is `/var/lib/accesslobby-operations`. The systemd units create these directories with mode 0700. Do not create plaintext dump directories on persistent storage.
6. Use explicit, bounded configuration inventory entries for required deployment environment, source-bound image pins, selected realm/configuration and receipt/session recovery keyring as appropriate. No recursive backup/glob is implemented. Each inventory file must already be a protected regular file; tar members use safe logical labels, never host paths. A control-plane recovery rehearsal remains a separate R5.06 task.
7. Install the reviewed `.service`/`.timer` files root-owned into the existing systemd unit directory. Run `systemd-analyze verify` first, then `systemctl daemon-reload`. Start each backup instance and monitor once through systemd; require nonzero failures to remain visible. Inspect only categorical journal fields and private receipts. Do not paste full protected configuration, command output, raw database rows, object paths or secrets into an issue.
8. After manual actual upload/readback and independent recovery-side download/decrypt/restore succeed, enable the three backup timers and local monitor timer. Default proposed schedule is identity 02:00, IAM 02:15, configuration 02:30 UTC with up to five minutes jitter; local monitoring is every five minutes. `Persistent=true` catches missed backup schedules on return. The sample 26-hour freshness bound is an operational proposal to qualify with the owner, not a previously accepted RPO/RTO. Record accepted objectives and measured coverage.
9. On an existing independent host, install only the shared core/monitor modules, root-only external config, the external service/timer and its already approved alert route. It requires no database or Docker credentials. Its proposed interval is two minutes. Observe actual timer-triggered execution and an independently visible failure signal before claiming host-loss detection.

The JSON shape below is illustrative and **will fail until real protected settings and the exact source are supplied**. Duplicate only the required sections into each job's protected config; never commit filled values.

```json
{
  "contract": "accesslobby.operations.v1",
  "environment": "approved-pilot",
  "source": "REPLACE_WITH_SELECTED_40_HEX_SOURCE",
  "state_dir": "/var/lib/accesslobby-operations",
  "work_dir": "/run/accesslobby-backup-identity",
  "tools": {
    "pg_dump": "/usr/lib/postgresql/17/bin/pg_dump",
    "pg_restore": "/usr/lib/postgresql/17/bin/pg_restore",
    "psql": "/usr/lib/postgresql/17/bin/psql",
    "openssl": "/usr/bin/openssl",
    "docker": "/usr/bin/docker"
  },
  "encryption_certificate": "/etc/accesslobby-operations/recipient.pem",
  "databases": {
    "identity": {"service": "identity-backup", "service_file": "/etc/accesslobby-operations/pg_service.conf", "passfile": "/etc/accesslobby-operations/pgpass", "max_bytes": 268435456},
    "iam": {"service": "iam-backup", "service_file": "/etc/accesslobby-operations/pg_service.conf", "passfile": "/etc/accesslobby-operations/pgpass", "max_bytes": 268435456}
  },
  "configuration_files": [{"label": "deployment-environment", "path": "/etc/accesslobby-operations/approved-config-snapshot"}],
  "s3": {
    "endpoint": "https://REPLACE_WITH_EXISTING_AUTHORIZED_ENDPOINT",
    "region": "rbx", "bucket": "REPLACE_WITH_EXISTING_AUTHORIZED_BUCKET", "prefix": "REPLACE_WITH_AUTHORIZED_PREFIX",
    "credentials_file": "/etc/accesslobby-operations/s3.json",
    "retention_days": 30, "minimum_copies": 2
  },
  "smtp": {"enabled": false}
}
```

S3 credential-file keys are exactly `access_key`, `secret_key`, and optional `session_token`. Scope access to PUT/GET/GetObjectAcl/DELETE under only the approved environment/kind prefixes and ListBucket restricted to those prefixes. No public ACL, broad account credential or global bucket cleanup is needed. Independently verify bucket-level public-access denial; object ACL readback does not attest every bucket policy. Optional `s3.ca_file` is a protected explicitly trusted CA certificate for an approved private PKI; there is no insecure TLS option.

Local `monitor` settings are exactly `api_origin`, `web_origin`, `iam_origin`, `issuer`, `expected_source` (exact running API source), `api_container` (full current container ID), `backup_max_age_seconds`, `certificate_warning_days`, `login_error_threshold`, `api_error_threshold`. Origins are queryless HTTPS origins and issuer must be the exact first-party realm under the IAM origin. Example proposed thresholds: 93600 seconds, 14 days, five LOGIN_ERROR events per five minutes and one `identity.unavailable` per five minutes. These are configurable operational thresholds, not policy acceptance. Use a separate monitor pg_service.conf with restricted read grants instead of backup-wide readers. Rebind the exact API container/source after a qualified release; a missing old container fails rather than sampling an unrelated one. External-only configuration needs just the three origins, exact issuer/source and certificate warning days.

Enabled `smtp` keys are exactly `enabled:true`, `host`, `port` (587 or 465), `username`, `password_file`, `sender`, `recipient`, `approved_destination:true`. Supply them only after the destination is already approved. Keep credentials and recipient private. This machinery does not authorize sending an ad-hoc message to anyone.

Fixed database reads are `WORKER_SQL` and `LOGIN_SQL` in `monitor.py`. They run in a read-only transaction with a five-second statement timeout. Queue counters read `application_activation_jobs`; login counters read only realm existence/event-enabled state and the first-party realm's recent `LOGIN_ERROR` counts from IAM's `realm`/`event_entity`. The CI IAM tables are a storage fixture, not proof of the actual Keycloak schema or event filters. Cursor must inspect compatibility/least-privilege grants against the pinned real IAM schema and demonstrate a genuine controlled failed login increments this counter. Missing schema/permission/disabled events fails; a quiet zero alone is insufficient qualification. The current query also requires `loginErrorsRecorded:true`: native event storage with an explicit filter excluding `LOGIN_ERROR` must fail. See [native event-filter and column-grant qualification](native-login-monitoring-qualification.md) for the exact additional `realm_enabled_event_types(realm_id,value)` reads and owned runtime proof.

## Required evidence and incident queue

| Gate | Evidence required before PASS |
|---|---|
| Source/tests | Exact installed source/file hashes; isolated tests and required PG17 CI result at that source |
| Actual scheduling | Timer-triggered run IDs/UTC intervals and successful systemd results for all three jobs, with next schedule observed; manual start is distinct |
| Off-host integrity/access | Private reference to actual authorized object, ciphertext hash/size, private ACL and complete authenticated GET readback; independent recovery access without AccessLobby |
| Recovery | Independently download exact ciphertext, verify trusted receipt hash, decrypt to an exclusive private temporary output and accept it only after OpenSSL's success exit; discard partial output on authentication failure; actual isolated corresponding-store restore, schema/inventory checks and measured recovery time |
| Full IAM proof | Actual pinned IAM against an isolated IAM restore plus a genuine controlled login; CI's event-table fixture is insufficient |
| Retention | Actual scoped list/policy/age/minimum-copy evidence and a controlled owned expired-object deletion/refusal; no unrelated backup touched |
| Backup failure detection | Owned wrong scoped credential/unavailable target case fails, last-success does not advance, latest failure is detected, approved alert is accepted and a responsible operator records response |
| Service/login/queue/TLS | Owned controlled failed request/login, safe stuck/failing queue fixture and controlled certificate/endpoint threshold exercise produce the expected categorical signal/correlation ID; independent valid controls survive |
| External host-loss signal | Existing independent host's scheduled probe detects a controlled unavailable owned target; approved destination and operator response observed |

On failure, preserve the failing run/correlation ID and private evidence, stop a promotion that lacks usable backups, and inspect the named stage through independent operator access. Diagnose the scoped credential/service/DNS/TLS/archive/retention fault; do not loosen TLS, publicize a bucket, disable alerts, extend authentication lifetimes or overwrite live databases to manufacture green. A successful retry preserves the earlier failure and its cause. Restore/recovery commands belong to the separate reviewed recovery procedure; no job here contains a restore or production data cleanup action.

## Repeatable checks

```sh
python3 -m unittest discover -s infra/operations -p 'test_*.py' -v
systemd-analyze verify infra/operations/*.service infra/operations/*.timer
```

The isolated tests use actual local TLS, SigV4 verification, OpenSSL authenticated encryption/decryption and a local SMTP STARTTLS/auth/recipient fixture. They test failure logic and source machinery; they do not contact OVH, send real mail or prove installed timers. PostgreSQL clients are absent in the current Work runtime, and that absence explicitly fails a database job rather than becoming a skipped pass.

Required CI command inside the existing GitHub verify job, using its actual pinned PostgreSQL service ID:

```sh
python3 infra/operations/ci_postgres_backup.py --container ACTUAL_JOB_POSTGRES_CONTAINER_ID
```

It refuses non-GitHub/non-CI execution and any unexpected image/version, creates only four owned UUID-named disposable databases, applies all fifteen identity migrations with 007/008 absent, exercises actual container pg_dump/pg_restore/list plus encryption/TLS upload/readback/decryption, restores both isolated stores and verifies counts. It cleans only those owned databases/files and requires successful cleanup before printing PASS; cleanup refusal fails the rehearsal. The adapter is deliberately CI-only: passing it does not attest production client installation, actual IAM schema/login, OVH access or scheduling. No missing Docker/client path can report PASS.
