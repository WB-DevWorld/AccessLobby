# Final source and artifact qualification

Selected source: `00f143a5683b5d70073ef3c2b0badd87951b82b1`  
Selected tree: `ac7887ce27b74dcfedb0af86b768874c6a002708`

**Source and artifacts are qualified for a controlled rollout to the existing staging setup. Production acceptance is NO-GO.** The coordinator made no live changes. [Selection and rollback disposition](../../releases/production-readiness-selected-2026-11-28.json) and [current Cursor batch](../../production-readiness/cursor-batch-02.md) govern the next execution.

| Evidence | Actual result and boundary |
|---|---|
| Final main CI | Run46244050194 attempt2: verify, native IAM and private console pass. Original successful producer executions were carried unchanged; only failed private job reran. |
| Theme and WordPress | Theme46244050217 and WordPress46244050280, all10 WordPress jobs pass. This does not upgrade actual sites. |
| Published images | Run46247771356 attempt2/audit141302614163: all five exact image digests audited, complete required coverage, zero HIGH/CRITICAL and zero unknown versions per role; actual runtime/config/manifest identities and cleanup checked. |
| Native private browser | Genuine disposable master login, trusted TLS, visible realm/client creation controls, logout and public denials pass. No realm/client was created. Actual host/private profile remains unaccepted. |
| Native recovery/rollback | Actual two-store dumps, two new-store restores and two old-store rollback restores matched inventories; fresh native authentication passed. Measured39.764seconds in the isolated fixture. No host, off-host or production RTO claim. |
| Archive verification | Reader46249838890/job141305337332 actually verified six archives, source/attempts/producer windows/bytes/schemas/guards; see [safe projection](final-release-verified-archives.json). |
| Operator tools | Reader46249690618/job141304862882 verified45 fixed public source files against the exact Git tree/blob/size and projected raw-file SHA-256. [Bundle](../../releases/production-readiness-operator-tools-2026-11-29.json) does not include private credentials or prove host installation. |
| Existing live baseline | Direct HTTPS live/ready200 at09:56:42UTC both reported8f63578. This proves public health/source only. |
| Host/human/operations | New release deployment, affected signed-in flows, actual private route, human MFA/recovery, off-host/timer/monitor-response and installed Android/iOS acceptance remain separate open gates. |

The [complete verified archive projection](final-release-verified-archives.json) records each digest, actual producer/reader identity, five image references and manifest/config/runtime correspondence. The reader performs no scanning or deployment; it verifies the actual producer evidence. Source qualification is not production promotion.

## Implemented changes and review

The integrated implementation covers account and organization actions, reviewed application activation, current operator authority, participating-session controls/history, owner grants and CSV, audit/filtering, native recovery/MFA support, backup/monitoring tooling and migration/rollback safeguards.

Four finite independent reviews at1b58c13 covered identity/authority, applications, receipts and operations. They found two implementation defects and credential-scope documentation drift. PR95 fixed authentication revalidation immediately before both session-ending commits and Dokploy propagation of `OPERATOR_MFA_REQUIRED`; actual PostgreSQL waiting/expiry/SID regressions and both Compose definitions ran. Original reviewers closed the frozen deltas. The privilege docs now explicitly state the real realm-wide temporary roles and runner-side job restriction.

PR93/94 retained raw OCI byte/hash binding and correctly separated classic config IDs from containerd manifest IDs. Actual dual-profile qualification and final full published audit passed. PR96 changed only the compiler ICU download URL to an official immutable snapshot with identical package/version/checksum; no runtime or guard relaxation.

The final tree includes those independently reviewed deltas; this is not a claim that reviewers reread every unchanged file at00f. Earlier incomplete review turns remain uncounted.

## Retained failures

- [Private browser investigation](private-browser-diagnostic-continuation.json): the original first-navigation failure was read/hash verified and reproduced. Later observation-only and unchanged required-job flows passed all original guards. Its precise underlying cause remains unestablished; logging is not claimed as a fix.
- [Published audit read investigation](final-published-audit-read-failure.json): attempt1 stopped on a GitHub metadata read before scanning. Ten unchanged source-bound diagnostic requests passed; only the failed audit reran, then performed the complete successful audit. Its original HTTP/transport cause remains unestablished; the failed run supplied no payload-security verdict.
- Original failure archives and carried-job timestamps/steps are checked in the final reader. No accepted image build, verify or native-IAM execution was repeated for the task count. No timeout, TLS, provenance, coverage or severity check was weakened.

## Operations and administration

Use the [daily operator guide](../../runbooks/accesslobby-operator-daily-guide.md) for the AccessLobby console and the [private IAM guide](../../runbooks/private-iam-console.md) for engine-level realm/client controls. Native browser proof does not provide an already accepted host browser URL. Public IAM administration remains denied.

Follow the exact selected IAM/helper upgrade and corresponding-store recovery sequence. Keep both effective/durable `OPERATOR_MFA_REQUIRED=false` until actual human enrollment and independent recovery qualify. After the engine/JRE transition, prove real Forward Email delivery and targeted recovery again.

The separate reference consumer is an in-memory conformance fixture; it is not a production account/notes service or named-peer adoption. Preserve existing WordPress alpha.9/hybrid/JIT-off/enforced-off and accepted customer/link/order policies.

The [requirements matrix](../../production-readiness/requirements-matrix.md), [sixty-package task ledger](../../production-readiness/task-ledger.json) and [shared clock](../../production-readiness/active-work.json) retain source/CI/environment distinctions. Umbrella issues59/72/74/76/85/90/10 remain open for their full gates.

Earlier evidence stays bound to its recorded source: [previous exact-main index](https://github.com/WB-DevWorld/AccessLobby/blob/00f143a5683b5d70073ef3c2b0badd87951b82b1/docs/qa/production-readiness-2026-11-28/README.md), [prior evidence checkpoint](https://github.com/WB-DevWorld/AccessLobby/tree/edb659900d3ac346ce311988ba3ba888ebf2d032/docs/qa/production-readiness-2026-11-28) and the individually preserved reports in this directory.
