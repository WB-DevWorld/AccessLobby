# Round16 integrated source and evidence

Relates to #10, #59, #74, #76, #85 and #90. Base:published 448d5ab followed by
Cursor's legitimate62a2cbd fixture-only correction. That correction is preserved.
The [twelve-area map](../../production-readiness/round16-major-workflows.md)
identifies actual changes and verified existing controls without claiming
twelve completed host acceptances.

## Integrated validation

|Suite|Pass|Skip|
|---|---:|---:|
|Actual PostgreSQL 17.11 API|264|0|
|Web component/protocol/transport|264|0|
|Reference consumer|77|0|
|Operations|124|0|
|Private IAM|78|0|
|Infrastructure scripts|231|0|
|Owned source preparation|75|1|
|Owned runtime|39|0|
|Total|1152|1|

API/web typecheck and production builds pass. Actual joined
PostgreSQL 17.11/API/production Next/Chromium passes 87 groups. Production PWA
browser checks pass 5 groups and signed-loopback authentication HTTP passes 4.
Private native-MFA assertions pass 8 controls. Author PHP 8.4.27 process proof
passes 18 cases and 35 lints using verified official Debian package bytes, with
independent native PHP review. Those PHP cases simulate WP/core custody;
they are not installed-estate browser proof. The joined run records a
workflow-only dirty tree; application files were unchanged through freeze.

The [machine-readable local result](integrated-local-validation.json) hashes
actual logs and keeps repeated author/reviewer checks out of the component
sum. Production browser and HTTP reports are retained alongside it.

## Original evidence and corrected interpretations

- PR110 448d original operator archive 15619080276: 327381 bytes,
  SHA256 eb356b705608230ecb1c55902f110c16c0950f64d8ac7f588c16f1b4060af578,
  86 passes/1 failure (429 instead of 403). Later missing-artifact errors came
  from the stopped verify job. Cursor's fixture-only repair is preserved.
- Both console and capacity API children inherit 10000/10000 auth/private-read
  limits. Their measurements cannot establish capacity under production
  defaults. The independent small-limit HTTP controls remain unchanged.
- Initial local API 263/264: the short grant expired before its positive read.
  The same row now proves a finite future grant, then a real 100 ms deadline is
  armed, PostgreSQL waits 150 ms and the stored expiry is checked before denial.
  This removes a scheduling assumption; no product deadline changes.
- Owner c23 initially broke gzip/br because Fetch returns decoded bytes while
  retaining wire Content-Length. Independent actual HTTP proof caught it.
  The corrected owner/audit readers compare exact length only for identity
  bytes and retain decoded limits. Constructed Response checks establish
  adapter defense, not a demonstrated native Fetch framing bypass.

Scoped finite independent reviews cover web callbacks/redirects, consumer/WP
captured-token custody, privileged framing/protected JSON, PWA clock behavior,
the fixture timing repair, and corrected actual CSV compression behavior.
The first CSV review's blanket clear conclusion was corrected after native
transport reproduction; its original failure remains preserved.

## Qualification boundaries

The source is a new candidate after 62a2cbd; earlier head success does not transfer.
Exact new-head hosted/native/image checks, actual-main CI and real published
five-image inspection remain required. Original 14/15 successful 448d checks
and source-bound native archives retain only their own component scope; the
whole original run failed at the operator fixture. New private IAM code still
requires its own native qualification.

Cursor local 77fa7f0 remains unpushed and preserved. The reported 900-second
interval was imported once; the later 420-second interval overlaps the current
coordinator and adds only 77 seconds outside that coverage. No duplicate clock
or inferred unobserved work is introduced.

Authenticated operator access remains unavailable after the last public-key
denial. No new login attempt, host mutation, actual SMTP/mail, provider restore,
WordPress estate change or physical-device acceptance occurred. Production NO_GO.

## Publication fingerprint correction

The first published round16 candidate `8d74731` placed SHA-256 log digests
under filename keys containing authentication terms. GitGuardian identified
three as generic high-entropy values. All eight digests match the retained
local log bytes; no credential is represented. The JSON now declares path,
algorithm, digest and byte length separately. PR110 preserves the historical
candidate and scan result. The successor branch starts from Cursor's preserved
`62a2cbd` and retains the reviewed final content with explicit digest metadata.
No history is rewritten and no scanner exception is added. Its fresh security
and complete hosted checks are still required.
