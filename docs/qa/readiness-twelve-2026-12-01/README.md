# Thirteen readiness corrections — 1 December 2026

This round fixes thirteen reproduced source/component defects from main `48765eb`.
Prior qualification is retained as historical evidence; that package is held for
these subsequent corrections. No new live release is selected.

| Item | Resulting behavior |
|---|---|
| R12.01 — First identity mapping expiry | Recheck authority in the first-mapping transaction; expiry rolls back both rows. |
| R12.02 — Invitation completion deadline | Check expiry at completion for both response paths; roll back membership, decision and event together. |
| R12.03 — Deliberate sign-in navigation | Use native auth links; speculative requests return before issuer access or cookie writes. |
| R12.04 — Native form constraints | Use valid person/client/reference constraints; malformed values are blocked and valid native POSTs remain supported. |
| R12.05 — Consumer endpoint redirect refusal | Refuse token and shared-session marker redirects before forwarding requests or accepting a redirected acknowledgement. |
| R12.06 — Concurrent consumer sign-out | Retire captured handles and matching callback attempts without late cookie deletion; preserve fresh independent sign-ins. |
| R12.07 — Complete health responses | Reject truncated, malformed, duplicate and excessive declared lengths; retain a failing monitor result. |
| R12.08 — Honest alert delivery state | Persist uncertainty, block automatic resubmission and preserve a known SMTP ACK separately from receipt-storage failure. |
| R12.09 — Consistent backup recipient | Validate, encrypt and fingerprint one private public-certificate snapshot. |
| R12.10 — Unambiguous retention metadata | Require unique ACL identities and listing scalars; uncertainty preserves older copies before DELETE. |
| R12.11 — JRE physical link containment | Check physical target/output ancestry before publication; preserve direct internal links. |
| R12.12 — Complete distribution inventory | Refuse linked/special TAR entries and nonregular ZIP entries before issuing inventory proof. |
| R12.13 — Web token endpoint redirect refusal | Refuse redirects on the actual token POST; retain signed token/JWKS positive controls. |

The [regression record](local-regression-record.json) identifies source/tests,
observed suite counts, runtime versions, five independent scoped reviews and
limitations. PostgreSQL tests observe actual waits and atomic rollback; local
HTTP/JWKS fixtures retain signed positive controls; OpenSSL checks the actual
encryption recipient. Archive cases use owned fixture bytes.

The [production Next/Chromium UI result](local-production-ui.json) includes native
forms, no-JavaScript submission, signed-out states, keyboard/narrow views and
current authorization. It uses a synthetic loopback API, not native/live IAM.

The [public snapshot](public-baseline.json) returns HTTP200 for web/API/issuer and
still reports `8f63578`. It proves no private host pins, installed policy or SSH
health. The final exact-head/main and publication results are recorded below.

Monitoring remains blocked before SMTP in committed `f724ec3`; its privately
approved recipient remains valid. No real email, new live outbox, timer, policy,
owner grant, WordPress data or rollout changed. Production remains NO_GO. The
canonical task/clock ledger remains on the evidence branch.

## Required fixture correction

Initial exact-head CI failed at an obsolete physical-cookie-deletion assertion.
The [original failure](initial-ci-failure.json) and raw safe report are retained
with archive/source identities; root reproduced it locally. Independent review
confirmed the correction: require no late cookie write, actual old-browser
handle denial, copied-cookie replay denial and a distinct usable fresh handle.
Issuer and failed-sign-in cookie cleanup checks remain. The [corrected joined
fixture](local-receipt-outage.json) passes genuine local Code+PKCE, real API/PG,
controlling worker, signed expiry, the unchanged30/60/90second outage limits,
independent controls and recovery. All required exact-head and exact-main jobs now pass.

## Final source and published-artifact qualification

PR104 head `a748c104923627326e1e9abc548a85e60e046e14` merged normally as
`ad84a9474e74671cb464751e23993d1abb7c954e`, both tree
`c802c8164c91e83258d8d82d903720baa9e87fb2`. All 20 required jobs pass at the head
and again on merged main; all 3 publisher jobs pass. The
[check identities](merge-and-head-checks.json), [publisher metadata](main-publisher-checks.json),
[seven-archive verification](main-publication-verification.json) and
[qualified package](../../releases/readiness-thirteen-qualified-2026-12-01.json)
record the final source. The earlier local record's pending fields are its
11:34:49 UTC checkpoint, not the final disposition.

The [local](main-local-five-image-audit.json) and
[published](main-published-five-image-audit.json) full reports cover API, web,
IAM, gateway and reference consumer with complete package coverage, zero unknown
versions and zero HIGH/CRITICAL findings. Both retain 70 MEDIUM and 18 LOW
findings. The offline read checked all 16 input hashes against this exact Git
source, database freshness at audit time, full inventories and actual runtime
identities. Published root, platform-manifest and config digests match all four
app-publisher outputs and the separate IAM manifest. No image was rescanned by
the evidence reader and no old fixed-source reader was rerun.

The [separate IAM proof](main-iam-publication-verification.json) verifies its
actual run/attempt/job, upstream theme and manifest, all 20 build subjects,
tests-enabled build reports with no observed failures/errors, all 118 original
locked input receipts and all 125 build-context identities. Original input policy
files are unchanged; no previous report substitutes for the new archive.

The independently read [native recovery](main-native-recovery-verification.json)
passes all 18 controls and 15 migrations through 26.7.4 → 26.8.2 → 26.7.4, using
the same pre-upgrade two-store backups for rollback. Exact SQL, restricted
separate logins, two genuine failed native browser logins, one additional
LOGIN_ERROR per stage and cleanup pass. The isolated recovery measurement is
61,766 ms; it is not a production RTO or live/offhost recovery result. The
[private-console proof](main-native-console-verification.json) passes its 16
positive controls, with both creation flags false and public denial boundaries
preserved. These native results apply only to disposable CI environments.

The [53-file inventory](../../releases/readiness-thirteen-operator-tools-2026-12-01.json)
is pinned to the qualified head and matching main tree. Earlier inventories,
failures and selected-source records remain immutable history. The handoff check
preserves all 60 task definitions and the frozen historical runtime, rejects
contradictory metadata including mutable image references, and binds the verdict
to a closed shared clock. Cursor's next actual work is
[batch 07](../../production-readiness/cursor-batch-07.md), beginning with the
established route and baseline. Monitoring is still blocked before SMTP;
application selection, host/human/provider/device acceptance and production
readiness remain unaccepted.
