# Twelve work lanes and Cursor agent13 — 1 December 2026

This is new work after the qualified PR104baseline. Twelve assigned source lanes
were covered. After the runtime follow-up, ten lanes correct source and two
verify existing controls. Twelve material corrections are grouped honestly;
lane04contains two corrections and lane06contains two. The private Cursor agent13prompt is delivered separately.
The [local record](local-regression-record.json) preserves source identities,
positive/negative evidence, actual counts, six scoped reviews and limitations.

|Agent|Scope|Result|Resulting behavior or verified boundary|
|---|---|---|---|
|01|Organizations and invitations|VERIFIED_NO_CHANGE|Existing last-owner, recipient and transactional expiry controls remain consistent; integrated real-PG API run covers them.|
|02|Application provisioning readback|CORRECTED|Refuse competing audience writers and ambiguous mapper names/protocol; preserve unrelated native mapper compatibility.|
|03|Recorded session controls|CORRECTED|Exclude central revocations and use actual completion-time receipt expiry; historical exact retries remain distinct.|
|04|Native web acknowledgements and consumer lifetime|CORRECTED|Confirm actual app-request/DNS replies; preserve absolute signed-access/response lifetime in consumer callbacks.|
|05|Consumer account-choice deadline|CORRECTED_ROOT_COMPLETION|Enforce the existing five-minute setup window on the server, separately from completed session lifetime.|
|06|Monitoring and storage|CORRECTED|Preserve known SMTP acceptance before duplicate receipt persistence; refuse incomplete S3 declared bodies before retention.|
|07|WordPress reconciliation|CORRECTED|Bound cached/throttled/awaited authority by receipt expiry, clock direction and strict90-second grace.|
|08|Private IAM TLS-file custody|CORRECTED|Check protected ancestors before certificate/key reads while retaining legitimate operator/root-sticky paths.|
|09|PWA lifecycle and offline truth|VERIFIED_NO_CHANGE|29focused controls pass; no private cache or speculative lifecycle redesign introduced.|
|10|Runtime/build inputs and image security|CORRECTED_BY_AGENT08_AND_ROOT|Original IAM pins remain unchanged; a fresh8HIGH image failure leads to immutable Node/nginx bases and two checksum-bound signed OpenSSL security APKs.|
|11|Private operator directory|CORRECTED|Recheck actual bearer expiry after the final awaited database result.|
|12|First-party web callback lifetime|CORRECTED|Retain signed access-token expiry and response-observed deadline through JWKS/account waits; preserve distinct ID lifetime.|

Core suites pass954tests with one local Docker-only skip; private-IAM author
runs additionally pass76Python and11Node controls. Typecheck/build,15production
Next/Chromium UI groups and the full9-group joined Code+PKCE/API/PostgreSQL
receipt/outage fixture pass. The30/60/90-second limits are unchanged.

Native PHP8.4.27 reproduced nine WordPress failures; all14corrected cases pass.
PHPUnit discovery/runner is added but was not run locally. Actual PHP8.3/8.4/8.5
and native Docker/IAM/WordPress matrices are required CI gates. The private test
runtime was extracted from official Debian packages with final InRelease
signature verification and package SHA256 checks; nothing was system-installed.
PHPWASM was explored but not used for these results.

The independent mapper review's proposed custom-field refusal was disproved by
both exact pinned and legacy native engine source and was not implemented.
Compatible unrelated/default mappers and the distinct ID-token lifetime remain.
Agent05's incomplete turn was finished and revalidated by root; agent10's
routine input checks were completed by root. No unknown worker time or completed
independent-agent result is invented.

Exact-head CI, main integration and source-bound published images still require
their actual results. Priorad84qualification remains historical and is held for
these newly reproduced corrections. No rollout, installed tool, live email,
provider/schedule/policy/grant or WordPress-data change is selected. Committed
f724ec3 remains blocked before SMTP, and production remains NO_GO.

## Preserved initial CI failures and qualified local follow-up

The [original source-bound CI record](original-ci-failures.json) retains head
2e9f5c5, native archive SHA256 and exact analyzer errors. Remote PHPUnit already
passed56tests/124assertions before PHPStan reported three cached-boolean errors.
The native matrix passed48integration/33security controls before inventory
projected HTTP for an HTTPS fixture whose stored siteurl equality had passed.
The earlier upstream-input cause is not established.

The [follow-up](wordpress-ci-followup.json) marks the time-reading helper impure
for the analyzer, preserving every runtime recheck. The exact locked PHPStan
2.3.7 passes full level5analysis with no rule waiver; all14native PHP cases still
pass. Native setup/lifecycle CLI commands now bind each exact HTTPS --url,
including the subdirectory, while retaining inventory equality. Actual fresh
native CI remains required. The previously passing API/web/consumer source
trees are unchanged by this WordPress-only follow-up.


The [second native failure](second-ci-failure.json) is retained at494c51c5:
all three native analyzer/unit jobs now pass, while the global HTTPS context
exposed an HTTP-only negative control that relied on the former implicit CLI
state. The [reviewed fixture correction](wordpress-http-negative-context.json)
explicitly projects HTTP for that one negative case, asserts HTTP-home/HTTPS-
callback preconditions, keeps the original refusal assertion and restores both
the filter and option in finally. Production runtime code is unchanged. All14
native PHP boundary controls remain green; the fresh full native matrix is
still required rather than inferred from these local results.


## Preserved final image-audit failure

Head9eb0a4/tree0f086 passed its WordPress, IAM recovery and private-console
jobs, but the final five-image audit failed the existing HIGH/CRITICAL gate.
The [full failed report](initial-local-image-audit.json), [source/archive binding](initial-image-audit-failure.json)
and [independent finite read](initial-image-audit-independent-read.json) retain
all16matched inputs, current-at-audit database identities, complete coverage,
zero unknown versions,8HIGH/0CRITICAL findings and96lower findings.
The Node images contain libcrypto3/libssl3 at3.5.9-r0; the gateway has3.5.9-r1.
All8HIGH entries identifyCVE-2026-124709 and fixed3.5.9-r2. The IAM image has
zeroHIGH/CRITICAL. No severity or coverage rule is waived. The primary-byte,
trusted-signature and offline compatibility follow-up remains separate from
actual rebuilt-image acceptance; its final source CI and publication are required.


The [runtime input follow-up](openssl-runtime-inputs.json) verifies official
base index/child bytes and signatures using the original base's trusted key.
Owned offline package-db controls upgrade both Node and nginx OpenSSL libraries
to3.5.9-r2, preserve nginx1.31.10-r1 and reject missing trust/tampered bytes.
Node24.22.3 and nginx1.31.10 remain fixed. All8FROMreferences now use immutable
official digests; four final runtime stages use exact HTTPS APK URLs and BuildKit
SHA256checksums followed by offline trusted installation. All16critical inputs
remain bound through their Dockerfiles. The Node source guard is tightened to
require immutable digests; every scanner severity/coverage/freshness gate remains.
All90audit/publisher tests and the full220infra Python tests pass. This is the
12th material correction, completed by agent08and root for the initially
incomplete lane10. Fresh actual Docker/native/source CI and publication remain
required; no local Docker or live outcome is claimed. Runtime follow-up targetslinux/amd64; noARMqualification is claimed.


## Complete runtime-source preflight follow-up

Head1f943passed13source jobs, but the audit refused its pinned nginx source
before scanning. The [original report](pinned-gateway-preflight-report.json) and
[failure binding](pinned-gateway-preflight-failure.json) retain all16input hashes
and explicitly record zero images audited. The remaining first-line comparison
still expected the earlier unpinned gateway form; it is now replaced by the
complete actual-repository runtime-source validation path.

The [follow-up](complete-source-preflight-followup.json) checks all four actual
Dockerfiles, existing role dependency versions and all16hashes. It requires the
exact nginx1.31.10 version with a lowercase64hex immutable digest, rejects
unsupported stages/options/tags and preserves input hashes on refusal. Independent
review also found split instruction keywords:8before-correction false accepts
are retained, and36escaped/directive/BOM variants now refuse. Existing RUN/COPY
argument continuations remain valid. This constrains the reviewed default-escape
Linux source form; it does not claim to implement a general Dockerfile parser.
All93focused and223full infrastructure tests pass, zero skips. The updated
publisher hash matches the complete helper; no runtime, severity or coverage
gate is weakened. The unchanged core components plus the current infra suite
represent957passing local checks. Fresh full source CI and actual image audits
remain required.

The [theme429failure](theme-maven-429-failure.json) and actual attempt-specific
[successful unchanged retry](theme-unchanged-retry-job.json) are retained. No
source or locked input was changed to obtain that retry pass. Both source-rule
follow-ups qualify the existing runtime correction; no extra feature count is
invented.
