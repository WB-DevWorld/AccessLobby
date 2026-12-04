# Read-only anonymous-response follow-up — 4 December 2026

This review uses accepted operational source3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22. Its inspector/S3/core bytes match the inspected local source exactly; no source change was made. The new owner-forwarded four no-Range400 observations remain actual-provider evidence at their own scope. Equal status with/without Range establishes no Range cause.

## Exact accepted request and response contract

- HTTPS to the selected endpoint host/port using the configured verified TLS context; no application HTTP proxy, redirect handling or retry is added by this method.
- Path-style target: slash + percent-encoded bucket + slash + UTF-8 percent-encoded selected object key. Key slash separators are preserved. Literal percent signs are encoded once as object-key data; spaces/plus/hash/question-mark/Unicode are encoded rather than becoming query or fragment syntax.
- Selected-version form adds only percent-encoded versionId; current-key form has no query. Anonymous mode never calls the signer and adds no Authorization, signing date/hash or security-token header.
- The new wrapper supplies no Range or conditional header. The actual Python3.12 serializer supplies one Host header and Accept-Encoding:identity. A bodyless GET adds no Content-Length or Transfer-Encoding.
- After response status/critical-header uniqueness parsing, anonymous mode returns the actual status and zero body/count before application body consumption. It closes the connection in finally.400 is not rewritten or accepted as privacy denial.

Four zero-network actual-Python-serializer/synthetic-socket forms independently verify exact target escaping, only the two expected header names, one Host, no Range/signature/session token, unchanged400 and zero response-body read calls. The synthetic keys include spaces,+,#,?,%,Unicode and a punctuation-bearing version ID. This is request construction evidence, not an existing-provider protocol diagnosis or network/TLS acceptance. Proof: anonymous-serialization-review.json.

## Finding and bounded next diagnostic

No consequential source protocol defect was reproduced. Signed and anonymous paths use the same object-target construction; authenticated success plus anonymous400 still does not establish provider rejection semantics. The helper retains only status and critical object/framing headers, so Content-Type/Server/provider correlation headers and the service error code were unavailable in the returned evidence. Without a categorical service rejection reason,400 cannot be assigned to signing, TLS, routing, ACL or Range.

The next useful delta is to correlate the four ALREADY observed requests privately with existing provider/service-side audit or request-diagnostic records, if that read-only surface exists. Use their existing precise times and exact selected version/current target mapping; obtain the categorical rejection code and response origin/correlation, keeping identifiers and private paths out of public returns. This performs no additional object GET and consumes no object body. Absence of such records remains an explicit dependency.

If service-side records cannot be read, a genuinely independent client can be qualified first against an owned fixture for ONE exact current-key GET with the same endpoint/URI, no authorization/Range/condition, no redirects/retries and application-body-read disabled. The only new evidence should be independent client/request-target equivalence and sanitized response metadata (Content-Type/Server/correlation-header presence; actual identifiers private). Do not repeat the same four status-only calls or change addressing/endpoint/prefix to manufacture a denial. A new client/status is still a separate observation, never retroactive acceptance of the original400 or permission to retain/download/restore. No such live request was made in this review; any execution stays with Cursor's existing serialized custody and source-qualified bounded diagnostic.

Official primary references confirm only general mechanics, not the identity or behavior of the actual provider: Python3.12 http.client documents automatic HTTP headers and request body rules; AWS S3 documents anonymous Authorization as optional and maps many distinct errors to common HTTP status codes. The actual provider need not implement every AWS error detail. URLs:
https://docs.python.org/3.12/library/http.client.html
https://docs.aws.amazon.com/AmazonS3/latest/developerguide/RESTCommonRequestHeaders.html
https://docs.aws.amazon.com/AmazonS3/latest/developerguide/ErrorResponses.html
https://docs.aws.amazon.com/AmazonS3/latest/developerguide/ErrorBestPractices.html

## Approved monitoring boundary

The owner-forwarded real09:56:00Z SMTP acceptance receipt623bc07ca792bc13a293762300af1aabbad1bd314a45132b2be41d40d0aaa55a consumes the existing single-test authority. Preserve the actual event, paths, outbox and acknowledgement receipt. No resend, state/event reset, alternate source/fingerprint/path, or new test is authorized by this continuation. Only observation of that same message's inbox arrival/human response remains open. This worker made no SMTP submission and performed no live host/provider request.
