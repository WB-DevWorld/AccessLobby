# Twelve work lanes and Cursor agent13 — 1 December 2026

This is new work after the qualified PR104baseline. Twelve assigned source lanes
were covered: nine corrected source, three verified existing controls. Eleven
material corrections are grouped honestly; lane04contains two corrections and
lane06contains two. The private Cursor agent13prompt is delivered separately.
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
|10|Locked runtime/build inputs|VERIFIED_BY_ROOT_NO_CHANGE|Four critical pinned input files remain byte-identical;39runtime and75source-build tests pass, one Docker-only local skip.|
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
