# Round15 integrated evidence — 2 December 2026

Relates to #10, #25, #27, #44, #59, #74, #76, #85 and #90.
Baseline main7ba0d4f42f162aef6a132c91c0077bf4b0a09609.
The [twelve-area map](../../production-readiness/round15-major-workflows.md)
states source behavior and host limits. This is one continuing mission.

## Implemented corrections

Eight reproduced classes: Docker SOURCE framing; consumer delayed cookie
deletions; signed malformed logout events; accepted SMTP receipt clock/format;
private HTTPS Content-Length; queued operator invitation expiry; HEAD sign-in
side effects; optional PWA channel failures. The accepted own-authentication
policy additionally gains a before/after reconciliation guard and private
temporary administration configuration. No provider is removed automatically.

Five isolated implementation lanes plus coordinator policy/integration work
contributed. Source-author commits are b7b41c4 (publication),7175e51(consumer),
f2195ec(operations),e79f285(organization) and9a9a303(account/PWA).
Policy and prompt audits were separate finite source-retrieval work.
No raw conversations, source packs, private contacts or credentials are included.

## Integrated local validation

| Suite | Pass | Skip | Scope |
|---|---:|---:|---|
|API|264|0|Actual PostgreSQL17.11, isolated per-test schemas|
|Web|253|0|Node24.22.3 component/protocol/authority checks|
|Reference consumer|74|0|Signed protocol and real local HTTP cases|
|Operations|121|0|Local SMTP/TLS/storage/archive/inspection fixtures|
|Scripts|231|0|Includes actual Bash reconciliation process with mocked native CLI|
|Private IAM|76|0|Local TLS/certificate/path/materialization controls|
|Owned IAM source preparation|75|1|Docker-only local case not executed|
|Owned runtime|39|0|Existing unchanged runtime guards|
|Total component cases|1133|1|Does not include repeated author/reviewer runs|

API typecheck/build and web typecheck/production Next build pass.
Four integrated production browser checks pass: HEAD without discovery/cookies;
deliberate GET with sealed state/nonce/verifier/challenge/finite expiry; actual
service-worker and appearance behavior under denied optional channel/storage at
390px and1366px. This browser group now runs in the existing hosted verify job.
The independent exact checksum-verified Go1.27.4 template run passes25cases.

Author-local production experience25/account5 checks and reviewer-focused runs
are retained in their scoped records, not added again to the component total.
No physical installation, native engine or external provider is inferred.

The first integrated web build refused dependencies symlinked outside the
workspace root. Existing unchanged locked dependency bytes were copied inside
the root; normal production build then passed. No lockfile/configuration was
changed to bypass that environmental boundary. Earlier author browser launcher
failures and the original publisher failure are retained separately.

## Independent review

Finite read-only cross-reviews cover own-auth policy/CLI semantics, consumer
captured handles/logout events, PWA/HEAD/browser/CI, queued invitation expiry,
SMTP timestamps/private TLS and actual Docker/Go SOURCE framing. No remaining
blocker was reported. One browser assertion gap was corrected: the new
production fixture now verifies nonce/verifier/challenge binding and finite
expiry, not merely the S256 label. Source review does not replace native CI.

The actual failed publisher archive15554085452 was independently downloaded:
665bytes, SHA2567638b2c4dba6cd952f1531f541cad3f8e017c779f03e4a2a502bab8c6573ffc3.
It reports API positive-comparison/source_readback_invalid and successful
five-container/image/private-input cleanup. Original raw stdout is unavailable;
the demonstrated framing defect is consistent with that category.

## Open gates

Final immutable-head CI, actual-main CI and source-bound publication including
the real five-image Docker fixture are required. The older main publisher
failure is not a pass, and qualified PR106 artifacts are historical after these
corrections. No installation or affected host rollout is selected here.

Cursor13 must import any missing local prompt returns, restore the established
protected route, read actual current state and continue only unresolved
authorized host work. Successful activation remains accepted; monitoring
f724ec3 remains blocked before SMTP in the last fetched evidence. No host,
real mail, provider/schedule/grant/WordPress estate mutation or production
acceptance occurred in this source session. Production remains NO_GO.
