# Round15 operations and private IAM source review

Base: `7ba0d4f42f162aef6a132c91c0077bf4b0a09609` (PR109).
Scope: protected operations source and private-IAM readiness transport.
Relates to #10, #74, #76, #85 and #90; no live gate is closed here.

## Reproduced defects and corrections

1. An existing `smtp-accepted` receipt whose `deliveredAt` was missing,
   malformed, timezone-less or in the future fell out of the duplicate check.
   The old path replaced its known acceptance with pending and submitted again.
   The new offline regression failed in all four original subcases before the
   source change. The corrected path reports
   `alert_acceptance_receipt_invalid`, leaves the receipt unchanged and performs
   no new submission. This is a visible failure requiring receipt/clock
   reconciliation, never a deduplicated success or inbox-delivery claim.
2. The credential-free private-IAM reader accepted valid JSON shorter than its
   declared HTTP Content-Length. A real local trusted HTTPS connection reproduced
   the missing refusal. The reader now reports `response_truncated` before
   metadata/console/asset evaluation. Host/SNI, trusted CA, hostname validation,
   loopback-only transport and public/private trust separation stay enforced.

The actual local STARTTLS integration now checks that a backward clock refuses
without duplicating mail or replacing durable acceptance. Its separate changed
approved-recipient case remains, and the new positive control proves the exact
existing one-hour duplicate/renewal boundary (3599 seconds deduplicated;
3600 seconds permits the next submission). Known SMTP acceptance, uncertain
submission, failed acceptance-receipt persistence, private outbox permission and
no-inbox/no-response assertions remain covered.

## Executed validation

| Command | Result |
|---|---|
| `python3 -m unittest discover -s infra/operations -p 'test_*.py'` | 120 pass |
| `python3 -m unittest discover -s infra/private-iam -p 'test_*.py'` | 76 pass |
| `cd infra/scripts && python3 -m unittest test_private_iam_console_check test_private_operator_report` | 28 pass |
| Native/proxy/token/recovery Node group (without human browser module) | 40 pass; unchanged source |
| Additional human native-assertion module with available local dependency links | One non-browser case passes; three browser cases blocked by unavailable Chromium binary |
| `python3 -m py_compile infra/operations/monitor.py infra/scripts/private-iam-console-check.py` | pass |
| `git diff --check` | pass |

The native/proxy/token/recovery group is
`infra/private-iam/test_connect_proxy.mjs`,
`infra/scripts/private-native-admin.test.mjs`,
`infra/scripts/private-client-token.test.mjs`, and
`infra/scripts/iam-database-recovery.test.mjs`.

An initial broad Node attempt lacked local Playwright/jose resolution; existing
dependency directories were linked only for testing, without lockfile changes.
The system Chromium launcher then failed because its target binary was absent.
Those browser cases are not passes. The one-hour positive control's initial
test clock did not also pin the receipt timestamp; its fixture clock was made
consistent, then the complete 120-case operations suite passed. No runtime
clock or live policy was changed to obtain a result.

## Verified without additional changes

Backup recipient snapshots/key-strength checks, off-host framing/ACL/retention
refusals and authenticated CMS recovery/format/output custody pass their
existing operations regressions. Private key ancestor/owner/symlink/mode guards,
manager-source diagnostics, materialization and privileged-MFA source tests pass
the 76-case private-IAM suite. These local tests qualify their stated fixtures;
they do not establish a live backup schedule, actual provider RTO, private human
console login, delivered recovery, installed MFA or real monitoring delivery.

No Docker deployment inspector, publication workflow, dependency pin,
migration, provider, schedule, recipient, IAM policy/grant, WordPress setting or
live host state was changed. No external SMTP/provider connection or real mail
was attempted. Exact-source hosted CI/publication and Cursor's protected host
acceptance remain separate gates. Production remains NO_GO.
