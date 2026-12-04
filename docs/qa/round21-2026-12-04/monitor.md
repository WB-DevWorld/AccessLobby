# Round21 — inspect the consumed monitoring test without sending

Baseline: main `ebb70ac2826baac072d079d354ac571eeb3c90dd`, tree
`2b203863de042f50feb84f7e4276d10d2d38e8bc`. This adds a standalone operations
reader; application runtime, locks, dependencies, existing monitor/core and
already qualified application images are unchanged.

Batch12 reports the one approved test accepted by SMTP at
`2026-12-04T09:56:00Z`. Its one-shot approval is consumed. The published
`623bc07c…aaa55a` value is an opaque reported receipt reference: it has not been
independently established as an outbox fingerprint, filename or content digest.
This reader neither uses nor reinterprets that reference.

`infra/operations/inspect_monitor_receipt.py` reads the existing protected
`accesslobby.private-monitor-handoff.v1` manifest and its exact config/event
paths. It checks the original version4 authority fields, fixed original sending
source/tree and monitor/core SHA-256 values, existing environment/recipient and
state/work references. It reads no password, work or result contents. Only the
existing config/event derive the original monitor's deterministic fingerprint;
the reader then opens that one exact existing outbox filename. It performs no
listing, glob or search. Optional `--expected-fingerprint` adds a comparison with
an independently selected actual private outbox fingerprint; an opaque report
reference is not that input.

The reader binds the complete original event to the receipt, including runId,
testOnly, environment, source, failures and any existing event metadata. It
validates pending/accepted/uncertain states, strict booleans, consistent UTC
timestamps and acknowledgement fields. An accepted receipt older than the old
sender's one-hour deduplication window remains consumed. Pending, uncertainty,
missing inputs, damaged state or an unavailable inbox never permit a send.

All outcomes report `sendAllowed:false` and `approvalConsumed:true`. A successful
inspection means only that the selected local protected files pass the recorded
binding checks. `receiptSmtpAcceptanceObserved` describes that receipt's claim;
`providerAcceptanceIndependentlyVerified`, `inboxDeliveryVerified` and
`humanResponseVerified` remain false. The reader never imports monitor.py or
smtplib, calls the monitor/SMTP adapter, changes a fingerprint, creates/reset
state, writes a receipt or installs a timer. It creates no output or lock file.

Private inputs use bounded 64KiB strict duplicate-free, finite UTF-8 JSON and
descriptor-relative no-follow reads through safe ancestors. Regular private
files must have one hard link; symlinks, special files and unsafe permissions
are refused. File identity and contents are rechecked after the bound read set.
A 15-second absolute deadline bounds the operation. CLI errors use fixed
categories without reflecting private arguments, paths, recipients or raw errors.

After separate new-tool source qualification and actual executing-byte checks,
the private operator invocation is:

```sh
python3 -I -B "$AL_RECEIPT_READER_CHECKOUT/infra/operations/inspect_monitor_receipt.py" \
  --handoff "$AL_EXISTING_PRIVATE_MONITOR_MANIFEST"
```

The manifest is the existing private original bundle's file, not a new approval
or reconstructed event. Preserve its original private custody. The inspector's
new qualified source is distinct from the original sending tool source
`3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22`, tree
`06f7836cabe2eb8832e70e32125ebd8017f15cda`, retained in the manifest and report.
The inspector imports only Python standard-library modules. The unchanged
original monitor.py and ops_core.py are bounded hash references; neither is
imported or executed. Use the isolated -I -B invocation above.

Root reproduced an introduced pre-merge defect: the first inspector imported
ops_core and invoked its deadline helper before checking the file hash. A changed
sibling module could therefore write an owned marker before the later refusal.
An intermediate snapshot loader prevented that execution but could block on a
FIFO before its deadline began. The final reader executes no repository module
and checks bounded regular reference files with no-follow/nonblocking descriptor
reads. Its stdlib deadline starts before source checks and covers the complete
inspection. Four actual regressions cover tampered core execution, sibling
standard-module shadowing, a source FIFO and a real pre-source-check timeout.
The original sending monitor/core bytes were unchanged and no live state was
touched.

| Executing or reference path | SHA-256 |
|---|---|
| `infra/operations/inspect_monitor_receipt.py` | `12360f65bde168ef90786fab70a44d2aeb3d1de095a7a4c7f4bf0ce1a42ada4e` |
| `infra/operations/ops_core.py` (hashed reference, never imported) | `78fa232b818ad37b0ed9af5fd2a64cf39f4efe9ceddd0c27280346a357e371ad` |
| `infra/operations/monitor.py` (hashed, not imported) | `457b40f32e13b74f3caa7d5639b5a55a1feb3ab39d5501cdbec76d77a26163da` |

Validation: all19 owned-file tests pass, including the actual isolated CLI and a
guarded child process forbidding SMTP/monitor imports, every socket/subprocess
operation and write/mkdir/chmod/remove/rename operations. Fixtures cover old
accepted, pending/uncertain, binding/fingerprint/source mismatches, duplicate and
nonfinite JSON, unsafe filesystem inputs, missing/changed/oversized files and a
real signal interrupt of an owned stall with the deadline shortened for that
test. Fixture file bytes/identity/permissions/mtime remain unchanged. Independent
review approved this scope and independently passed four focused boundaries.

No actual private manifest, config/event/outbox receipt, credential, host or
message was read in this environment. Compatibility with the actual current
private files is not inferred from synthetic fixtures; a discrepancy is a
read-only blocked result requiring private reconciliation, never a reset or
resend. Actual provider/inbox/human observation remains separate. Production
remains NO_GO.

A subsequent owner-forwarded inbox observation confirms the test arrived with a
displayed09:57time and the owner acknowledged receipt in this chat. That is
separate human evidence, not a claim emitted by this local-file reader; no
independent mailbox/receipt inspection or incident-response latency is inferred.
No formal reply email or second test send is required to acknowledge receipt.
