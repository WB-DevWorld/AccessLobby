# Round17 private IAM and operations review — 3 December 2026

Scope: the supported release's private IAM/recovery tools and backup, monitoring
and provider-read machinery. Baseline is
`b3e6ac1b03f130a8701e689464a87805925e5ffd`. Existing unpublished corrections
`7bba1e9adb04fc8671ba11163851c20c21ce59a0` and
`ca45e2a0c72fd2c30b7dad7d930006d071687c68` were independently inspected and
preserved. Their source changes are not counted again as newly authored work.
The coordinator separately owns the published-image half of ca45e2a and the
resolved Docker image-identity qualification.

## 09 — private IAM, privileged access and recovery

The existing helper retains its exact 26.8.2 engine gate. Stateful REST tests
confirm that a reported 26.7.4 or 26.7.5 engine is refused before mutation; no
version check was loosened to match the currently attributed host. The private
26.7.4 host and the candidate 26.8.2 tool are therefore separate qualification
targets. Existing protected SSH-agent read-only acceptance is preserved; this
review did not retry the historical failed principals.

The preserved 7bba1e9 correction catches operator interruption after recovery
starts, attempts the existing bounded disable/readback cleanup and then
propagates the original interruption. Its four fixture combinations cover
KeyboardInterrupt/SystemExit after password reset or a committed enable.
The original native state/readback, current target hash, audit, enrollment and
independent recovery requirements remain. No real account was disabled or
reenabled and no native MFA/recovery acceptance is inferred from REST fixtures.

Independent review found no additional blocker in that bounded change. Repeated
interruption, process kill, host failure and external administrator concurrency
remain outside the in-process cleanup guarantee; actual recovery still needs
the protected operator procedure and current exact engine qualification.

## 10 — monitoring receipts, backups and storage

An independent offline reproduction against b3e6ac1 found that syntactically
valid but malformed existing outbox JSON could be replaced and permit another
SMTP submission. Twelve variants covered scalar/empty JSON, missing or unknown
delivery state, null/boolean delivery, contradictory acceptance, and wrong
contract/task. The proposed local fix was discarded after the coordinator found
the already-created 7bba1e9 correction, avoiding two implementations.

Preserved `prior_alert_state` validates known state and matching event identity
before any overwrite/submission. Pending state cannot contain acceptance flags
or timestamps, and accepted state cannot contradict its ACK. Malformed existing
evidence stays unchanged and reports `alert_receipt_invalid` or
`alert_acceptance_receipt_invalid`. All twelve independently reproduced variants
are refused by that source. Known uncertainty remains blocked; valid pending
retry, nonnegative one-hour deduplication and the exact renewal boundary remain
covered by existing tests. SMTP acceptance, inbox arrival and response retain
their distinct meanings. No socket to a real mail provider was opened.

Independent source review of ca45e2a's S3 change confirms that duplicate critical
headers, unsupported encoding and combined transfer/content-length framing are
refused before sink/XML consumption. Valid chunked and explicit identity bodies
retain complete hash/size semantics. Ambiguous listings and retained ACL replies
stop retention before any older backup deletion. Existing encryption, private
ACL/full readback, scoped prefix and minimum-copy requirements remain intact.
The wire fixtures use the actual stdlib HTTPResponse parser, not a fabricated
header adapter. This is local storage-transport proof, not an OVH observation.

## Verification

| Check | Observed result |
|---|---|
| `python3 -m unittest discover -s infra/operations -v` after both preserved corrections | 137 pass; includes actual local TLS/SigV4/OpenSSL/SMTP fixtures and the unchanged coordinator-owned inspection tests |
| `python3 -m unittest discover -s infra/private-iam -v` after 7bba1e9 | 79 pass; includes the exact old-engine refusals and interrupted recovery fixtures |
| `python3 infra/scripts/iam-database-recovery-storage.test.py` | 5 pass; owned scope/inventory/rollback and local authenticated ciphertext transport, not native database recovery |
| Node tests: `iam-privileged-mfa-assertions.test.mjs`, `private-native-admin.test.mjs`, `private-client-token.test.mjs`, `request-fixture-recovery-email.test.mjs` | 63 pass with `UI_BROWSER_EXECUTABLE` selecting the trusted Chromium158 executable |
| Independent receipt replay against preserved helper | All 12 malformed variants refused |

The first Node run passed 61/63; its two browser cases failed before launch
because the default Playwright executable was absent. The system Chromium
launcher also pointed to an absent binary. Selecting the coordinator's existing
trusted Chromium158 completed all 63 without source or assertion changes.
Node was 24.22.3; locked dependencies were installed offline. Raw local logs are
outside Git. Results are local source/fixture evidence and do not qualify the
final merged source's hosted CI or images.

Observed worker active interval: `2026-12-03T00:22:11Z` through
`2026-12-03T00:27:17Z`, 306 seconds. It overlaps the coordinator's interval and
must not be added to the shared clock as separate project time. No historical
Cursor interval is imported again.

Actual current-host compatibility, canonical private TLS console, human factor
enrollment/recovery, installed schedules, approved provider upload/restore,
external failure signal, native login-event policy/query and the one approved
monitoring delivery retain their separate acceptance gates. No host, realm,
SMTP, provider, schedule, WordPress data, runtime pin or production state changed.
Production remains NO_GO pending the genuine outstanding gates.
