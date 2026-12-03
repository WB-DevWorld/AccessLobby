# Round17 next-operations source review

This is repository/source review and next-batch preparation, not host execution.
The reviewed runtime source is `9f15350436f20d09552cb75c5af2c4fb034db0ef`, tree
`f29787014945cee62ea5f5462b4b0efbe7349e57`. Evidence-branch runtime files were
not used as a substitute. The source tree is identical to the operator
inventory's `5395602a8df7a08db6aa0c213e2c607e02197fd2` tree.

Result: prepared
`docs/production-readiness/cursor-batch-08-round17-2026-12-03.md` with exact
command templates, source/module SHA256 values, private-input references,
format-aware capture/restore gates and twelve-package continuation. It enables
independent provider inspection and the previously approved one-message SMTP
test without inventing an IAM26.8.2 dependency. No live installation is selected.

## Findings checked against source

| Finding | Direct source evidence | Consequence |
|---|---|---|
| Provider inspection is GET/HEAD-only. | `inspect_offhost.py`, `s3_store.py`, off-host inspection runbook. | It may proceed on existing IAM26.7.4 after exact storage/config/module custody; no provider mutation or recovery claim follows. |
| Backup always invokes retention after upload verification. | `backup.execute`, `S3Store.prune`. | Documented potential DELETE of expired own-format objects, verified retained floor>=2, no no-prune/dry-run flag. Inventory eligible keys and existing policy first; established bounded retention remains within standing authority. Unknown scope blocks that capture selection, not independent work; do not fabricate a bypass. |
| Backup metadata is observed before each independent dump. | `backup.database_archive`. | Record separate capture intervals and consistency procedure; no cross-store atomicity or global no-activity inference. |
| CMS reader verifies/decrypts but does not restore. | `recover_archive.validate_receipt`, `validate_plaintext`, `_recover`. | Trusted receipt hash, own-format envelope, independent key and compatible PostgreSQL17 reader remain required. Actual restore/login/rollback are distinct gates. |
| Legacy Dokploy archives are not the CMS format. | Recovery/production/off-host runbooks and strict CMS receipt/parser checks. | First identify actual installed version/format/reader; never invent a matching receipt. |
| SMTP direct function does not access IAM. | `monitor.deliver_alert` imports only `ops_core` plus standard library. | One approved direct test is independent of engine upgrade and native event-monitor acceptance. |
| Fingerprint dedup normally expires after one hour. | `monitor.deliver_alert` and delivery tests. | One-send approval needs prior-attempt reconciliation plus no repeat; a fresh source/route/outbox must not bypass history. Batch wrapper refuses any current prior receipt even after an hour. |
| Known/uncertain ACK state survives or blocks retry. | `prior_alert_state`, `AlertReceiptUnconfirmed`, protected pre-submission receipt. | Unknown/contradictory/missing-when-expected state blocks resend; SMTP ACK, inbox delivery and human response remain separate. |
| Privileged MFA helper is version-pinned. | `infra/private-iam/privileged_mfa.py`, privileged-MFA and IAM-upgrade runbooks. | It must not run against actual26.7.4 or use fake version readback; source qualification does not select26.8.2 installation. |
| Native recovery-storage harness is GitHub/disposable-only. | `iam-database-recovery-storage.py` input/environment/owned-container guards. | Do not repoint the CI harness to live-derived targets or spoof CI flags. Use actual matched restore tooling on new nonpublic targets. |

## Validation

Seven executing-module SHA256 values were computed from `git show` at the
accepted source and matched to the round17 operator inventory. Command syntax
and required config fields were checked against source and runbooks. Eight
shell blocks passed `bash -n`, the embedded SMTP adapter passed Python AST
parsing, and `git diff --check` passed. These checks executed no host command
templates. Source-only tests were run from a separate immutable archive of the
accepted source:

```sh
python3 -m unittest discover -s infra/operations -p test_monitor_delivery.py
```

Result: **18 passed**. This covers receipt ambiguity, duplicate/contradictory
JSON/state, SMTP refusal versus uncertain submission, ACK persistence,
deduplication and the distinction between acceptance/inbox/response. Its owned
fixtures contact no real provider or approved recipient.

```sh
python3 -m unittest \
  test_operations.OperationsTests.test_retention_is_exact_prefix_age_and_minimum_copies_scoped_and_failure_is_not_success \
  test_operations.OperationsTests.test_failed_newer_orphans_cannot_reduce_actual_verified_retention_floor \
  test_inspect_offhost.OffhostInspectionTests.test_full_signed_streaming_three_roles_and_private_atomic_downloads \
  test_inspect_offhost.OffhostInspectionTests.test_complete_multi_page_list_and_count_limit \
  test_recover_archive.CmsRecoveryTests.test_trusted_receipt_hash_role_source_environment_and_success_are_required \
  test_recover_archive.CmsRecoveryTests.test_missing_pg_reader_refuses_before_decryption
```

Run from `infra/operations` in that archive. Result: **6 passed**. The tests
exercise owned local fixtures; they establish neither existing-provider access,
current capture integrity, installed PostgreSQL compatibility nor restoration
of a real store. No host, provider or mailbox command from the batch was run.

## Remaining concrete dependencies

The attributed 11:08:11 protected baseline remains source8f63578/IAM26.7.4;
newest observed backup directory is30November, not a complete storage inventory.
Needed next: actual current backup implementation/version and format, exact
authorized prefixes/retention and latest run receipts, independent recovery
key/access, protected tool/config/platform custody, fresh corresponding
IAM/identity/configuration captures, and new nonpublic restore targets with
genuine fresh login and rollback proof. Missing inputs block only their
dependent capture/restore/transition stage.

The monitor test additionally needs the existing private approval/event/recipient
and sender custody plus full prior-submission reconciliation. It does not need
IAM26.8.2, live event-policy changes or a successful restore first. The
historical consumer502/no-local-account remains unresolved, and activation is
not to be repeated. Human IAM MFA/recovery, installed changed journeys,
scheduled monitoring/backup and physical-device acceptance remain unaccepted.

No secrets, private object keys/paths, credentials, backup contents or recipient
were added. No host mutation, mail, requeue, fixture, cleanup, timer, realm,
policy, role, WordPress or installed pin change occurred in this review.
Production remains `NO_GO`.

Observed review interval: `2026-12-03T11:15:29Z`–`2026-12-03T11:24:26Z`,
537 seconds through the source/document validation boundary. The parent owns
union accounting; do not add this parallel interval independently to its
enclosing work interval. Repository commit completion is a later packaging
boundary, not a host observation.
