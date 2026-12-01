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
health. Exact-head CI and source-bound publication remain separate gates.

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
independent controls and recovery. New-head GitHub qualification is still required.
