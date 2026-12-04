# Round21 — independent current-key provider diagnostic

Baseline is actual main `ebb70ac2826baac072d079d354ac571eeb3c90dd`, tree
`2b203863de042f50feb84f7e4276d10d2d38e8bc`.
This adds the independent-client diagnostic envisaged by batch12. The previous
four Python no-Range responses remain400 with no retained body or download.
Neither equal status nor this new tool establishes their cause. This round
prepares and qualifies source; no actual provider invocation was selected or
performed.

`infra/operations/diagnose_provider_anonymous.py` uses native curl rather than
Python's HTTP client. Its default **prepare** mode reads protected existing
selection/inspection metadata and checks the existing native client, making
zero storage requests. The separate `--probe-current-keys` action has at most
one unconditional current-key GET for each of exactly IAM and identity. There
is no listing, HEAD fallback, version query/retry, Range, request body, signing,
download, new state or report rewrite. Configuration/web-server objects are
outside this diagnostic.

## Selection and authority boundaries

The protected inspection configuration must match the original private
inventory and public report under its existing output directory: roles,
prefixes, exact keys/selections, ETags, sizes, recorded modification times,
version identities, object handles and recorded current-listing agreement.
Every role is checked before any client request. A previously failed400
inspection can supply its metadata for this separate diagnostic; it cannot
supply an accepted download or restore input. The original files remain
unchanged.

An explicit probe additionally requires an externally supplied
`--approved-config-sha256` reference from preserved independently approved
private custody. The digest is compared with the same stable protected bytes
that are then parsed. It is not loaded from a field in the mutable configuration.
Missing or mismatched references stop before a request. Do not self-anchor a
changed configuration merely by hashing that changed file. Prepare mode
remains available without an anchor and emits no computed configuration digest.

The old inventory does not attest its destination. Consequently a matching
configuration digest is reported separately from
`destinationProvenanceVerified:false` and
`historicalDestinationRevalidated:false`. Operator custody must preserve the
already approved endpoint, region and bucket. No prefix or destination is
changed. The referenced storage credential file is deliberately never opened:
an unsigned observation needs no credential copy or authentication.

The record proves a snapshot matched its listing at the recorded time. This
tool performs no authenticated revalidation now. It reports the recorded
inspection time, `recordedCurrentListingSnapshotMatched:true` and
`currentSnapshotRevalidated:false`. Returned current-GET metadata is compared
where present; that comparison is neither provenance nor privacy acceptance.

## Native request and output bounds

Native curl8 is the supported interface profile; the actual version is reported.
The local actual version tested is **8.14.1**, with binary SHA256
`52e9ceef96bd7c7dd4c2c9d8ac4c5f466c563dc0d16817720518b430da7a94b7`.
This does not establish that every other8.x version has run these fixtures.
Missing, unsafe, nonexecutable or unsupported clients fail preflight. No native
client is installed by this work.

The first curl option disables configuration files. The subprocess receives
only fixed PATH/LANG, no inherited proxy, home, credential, cookie or trust
environment. Explicit proxy bypass, HTTP1.1, verified HTTPS with TLS1.2 minimum,
no redirect following and zero retries are fixed. There is no user-supplied
header/flag/resolver extension. URL authorities reject userinfo, encoded hosts,
ambiguous numeric hosts and prohibited local literal addresses. Keys are encoded
once; queries/fragments cannot select a different target.

The `--head --request GET` combination was verified on the actual native client
against an owned real TLS server. It sends **GET**, returns after headers while
the advertised response body is unavailable, and reports zero downloaded bytes.
The fixture also sends an actual body in a separate case; no body content reaches
the diagnostic output. This is application-level headers-only behavior, not a
claim that a socket/kernel buffer cannot receive unused bytes with headers.

Connect time is capped at5seconds, each request at15seconds or the lower configured
limit, and the whole operation at60seconds or the lower configured total.
Subprocess output is bounded before parsing; headers are at most16KiB, with at
most100lines per block and four response blocks. Failures kill/reap the owned
client process group. Global timeout preserves the attempted-role count and
stops the second role. No retry is introduced.

Raw headers, URLs, object keys, error text and stderr are never returned. The
report contains fixed status/transport categories, closed content-type/server
hints, snapshot-comparison booleans and SHA256/length for bounded allowlisted
correlation identifiers. Invalid/duplicate identifiers, ambiguous framing and
oversized headers fail categorically. A server hint is an untrusted header
observation, not proof of the actual response origin.

HTTP400/404 and other uncertain statuses remain `privacy_unconfirmed`.
HTTP200/206 records anonymous success headers;401/403 records denial only for
that exact current-key observation. Even then `privacyAccepted`,
`originalInspectorResultChanged`, `bodiesRetained`, `downloadsRetained`,
`captureProvenanceVerified`, `recoverabilityAccepted`, `backupReady` and
`productionReady` remain false. Diagnostic completion is not backup acceptance.

## Observed verification

The initial **17new tests passed in5.652seconds** locally. Independent review
reran all17 in5.864seconds and initially approved helper SHA256
`4c51dc3e1b0d17c75672bb8ad39aab084d663cb76fa7e787d6579268a224cf0e`.
That scoped approval was superseded by the later cleanup finding below; those
original17 passing results remain history, not complete successor qualification.
The fixtures exercise real TLS/native GET behavior, exact encoded current-key
targets, no auth/Range/query/body,200/206/401/403/400/404/500 distinctions, no
redirect/retry, environment/curlrc isolation, TLS rejection, a fixed native
connect limit, actual request/total deadlines, header/identifier bounds,
categorical failures and immutable old reports.
The actual CLI also defaults to zero-request preparation.

Late cross-review found that selector construction/registration followed Popen
outside the supervisor's cleanup try/finally. A setup failure could therefore
return while its owned child remained alive. Two new fixtures reproduce this
with actual owned subprocesses: both fail before the correction because the
child was not reaped when the runner returned. The negative fixtures always
clean their own surviving child; no actual provider continuation occurred.

The correction covers selector creation, registration and timer/output setup
inside the kill/reap lifecycle, then closes any created selector and stdout
through nested cleanup even when setup fails. The two corrected fixtures prove
SIGKILL/reap, closed output/selector resources and no future marker-producing
continuation. All **19cases pass in5.890seconds** on helper SHA256
`eb3c88c41a56b647d9a96908cfcefd0008e5ecb7cf4bccf8fa9deff0dada0ded`.
Native request, authority, body and privacy semantics are unchanged. The new
cleanup source passed final scoped independent review at the same SHA: both
new actual-child groups independently pass in0.721seconds. That is a focused
correction review after the prior17-case independent run, not a claimed second
full19-case replay. Hosted successor qualification remains required.

The executor's provided native curl is nobody-owned, so the original fixture
correctly failed the unchanged protected-tool guard. Fixtures now use an exact
owned private copy of those existing binary bytes, as other native operation
fixtures do. This is isolated fixture custody, not a host installation or a
waiver of the runtime guard. Test-only DNS routing directs the synthetic trusted
hostname to the owned loopback TLS server; the production API/command exposes no
resolver override. These facts do not qualify the actual host's installed curl.

Self-review also found an introduced authority-validation gap before publication:
an encoded host and empty userinfo were accepted by the first parser. Two pure
guard subcases failed before correction and now pass. No live request or claimed
actual-provider exploit established that finding.

The preparation invocation is:

```sh
python3 -E -s -B "$AL_QUALIFIED_TOOLS/infra/operations/diagnose_provider_anonymous.py" \
  --config "$AL_APPROVED_SELECTION_CONFIG" --curl "$AL_EXISTING_NATIVE_CURL"
```

Preparation is not a selected real-provider execution. Actual host client custody,
the independent approved-config reference and the existing serialized operator
lane remain separate. No source test converts the historical400, observed hashes
or found objects into accepted privacy/capture/restore evidence.

No application/IAM/WordPress/provider state, retention, schedule, role, grant or
pin changed. No message was sent. The prior real monitoring acknowledgement
consumes its single-test authority: preserve its event/outbox/receipt, with no
resend or reset. Production remains **NO_GO**.
