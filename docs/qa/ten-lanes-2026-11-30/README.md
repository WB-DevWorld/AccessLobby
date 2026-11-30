# Corrective readiness round — 30 November 2026

PR102 merged normally as48765eb1d26e141e028c04baab417ae0f4fef289, tree71af1dfb.
The exact PR head03af916, audited synthetic merge and fetched main have the same
tree. Six agents worked in isolated checkouts; root integrated and verified the
results. [All20main checks and3publisher checks passed](48765-main-and-publisher-checks.json).
[Seven archives and actual published image identities](48765-publication-verification.json)
were independently hash-read. Complete coverage; zero unknown versions and zero
HIGH/CRITICAL; lower findings remain in the full reports.

| Item | Source/artifact result |
|---|---|
| 1. Main regression status | All20exact-main source jobs passed. |
| 2. Native operator profiles | All6jobs passed across both engine profiles and read-only inspection. |
| 3. Separate IAM publisher | Exact manifest, source/tree, workflow/Dockerfile, job and archive independently matched. |
| 4. Application publication | All4published references match actual image-job outputs. |
| 5. Five-image audit | Actual published/root/runtime/config identities match; complete coverage, zero unknown/HIGH/CRITICAL. |
| 6. Activation outcome | Final readback uncertainty cannot reuse stale early facts; known commit survives separate IAM-check failure. |
| 7. Recovery policy | Native action metadata is re-read before/after one request; uncertain acceptance cannot authorize resend. |
| 8. Existing-object privacy | Current and selected-version anonymous access checked; duplicate listing scalars refused. |
| 9. Consumer completion/logout | Admission rechecked after awaited work; matching logout cancels in-flight callback; signed replay window retained. |
| 10. Audit export authority | Current actor-binding list/CSV coverage added; finite review found no production defect. |
| 11. Own sessions/history | Registry/provider/expiry/SID authority fenced through real transactions; fresh/other-client receipts survive. |
| 12. Build inputs and cache | No-follow archive snapshots, deadlines/unique checksums, and bounded old-cache migration with full current revalidation. |
| 13. Shared storage XML | Encoded DTDs and unsafe encoding errors refused; valid UTF8/UTF16 retained. |
| 14. Native monitoring/recovery | Exact fixed SQL, separate restricted logins, genuine native password refusals, counters0→1/1→2, restore/rollback and cleanup passed. |
| 15. Approved alert recipient | Private destination and exact-source handoff saved; actual SMTP/inbox/response NOT RUN. |
| 16. Durable handoff |53corrective file identities, historical45files,60task definitions and31contradictory status controls verified. |

## Current evidence

- [Exact-main source checks](48765-main-ci-qualification.json), [local audit](48765-local-image-audit-verification.json) and [published audit](48765-publication-verification.json).
- [Separate IAM manifest](48765-iam-publication-verification.json) and [all20build-proof subjects](48765-iam-source-build-proof-verification.json).
- [Main native recovery/private-console verification](48765-native-console-verification.json).
- [Main cache persistence](48765-main-cache-qualification.json): cache11334856808 under refs/heads/main,118package hits/zero acquisition attempts, all125original context identities.
- [53-file corrective inventory](../../releases/corrective-operator-tools-2026-11-30.json), pinned to03af916 whose tree equals main48765. Fetch corrective files from that source SHA, not the historical evidence checkout.
- [Local component integration](local-integration.json), [finite independent reviews](independent-source-reviews.json) and [native API-default correction](monitoring-native-default-projection-followup.json).

## Preserved earlier outcomes

[Four original71068HTTP503 manifests](retained-71068-input-failures.json) remain
failures; the underlying transport cause was not established. The correction
reuses only exact unchanged-input caches and revalidates every byte. The original
[af480native assertion failure](retained-af480-native-monitor-failure.json) remains
retained. Both pinned engines expand empty stored event types into API defaults;
current qualification verifies exact stored policy separately. Fresh native
runs passed without changing SQL, privilege, browser, TLS or deadline requirements.
The reviewed public native-form scanner finding is skipped, not a scan PASS.
[Older b1ad publication proof](b1ad-publication-verification.json) is historical
and remains held for the qualified corrective successor.

## Remaining live boundaries

The [corrective package](../../releases/corrective-48765-qualified-2026-11-30.json)
is source/artifact qualified; no live source/pin was selected here. Older00f/b1ad
rollout stays held pending fresh protected baseline and explicit source selection.
The [current Cursor batch](../../production-readiness/cursor-batch-05.md) covers
actual consumer admission/CSV/sessions/history, private master browser/SSH,
genuine delivered recovery, existing-provider capture/restore/schedule, approved
monitoring delivery/inbox/response and physical-device acceptance. Existing
activation is not repeated. All5linked issues remain open for their live gates.

[Fresh public GETs at19:39UTC](final-public-read-observation.json) return200 and
report API8f63578 and the expected issuer. This is a public read snapshot, not
native host monitoring or durable-pin/engine verification. Cursor retains the
protected live lane. No real email was sent and no coordinator live state was
changed. Production remains NO-GO. Older fixed inline readers were not rerun for
this source; [current reader scope](release-reader-applicability.md) is explicit.
