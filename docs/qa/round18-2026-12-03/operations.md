# Round18 — private IAM, backup and monitoring

Reviewed from actual main `9f15350436f20d09552cb75c5af2c4fb034db0ef`.
This continues existing areas09/10 and the canonical batch08, without selecting
an installation or changing any protected host, provider, recipient or engine.

## Reproduced false-green monitor results and correction

The native offline fixture drives Python's actual `HTTPResponse` parser over
owned wire bytes. Before the change, a valid chunked JSON body accompanied by
Content-Length was accepted even though its framing was contradictory. A
response with `status: failed` followed by a second `status: ok`, or a healthy
status containing NaN/overflowing numbers, also passed. The monitor now rejects
conflicting/unsupported transfer framing and duplicate/nonfinite JSON. Bounded
complete chunked, Content-Length and close-delimited replies retain positive
controls. Fixed PostgreSQL metric JSON uses the same strict reply parser.

The receipt-file fixture additionally reproduced three false-green cases:

- An interrupted capture receipt advance left `latest` on a new successful run
  and `last-success` on an older still-fresh run, yet the old assessment passed.
- An unverified latest report borrowed an earlier success receipt's integrity.
- Both receipts belonged to another environment, yet the current monitor cycle
  reported PASS.

Backup assessment now requires both successful receipts to retain strict true
upload/ACL verification, agree as one report, and match the monitor's configured
environment. Failures leave original backup receipts unchanged. Numeric/string
boolean imitations cannot establish integrity. Capture-tool source provenance
may differ from the current monitor or deployed app; it is not a running-image
attestation, and a valid different-source positive control still passes.

The initial reproduction command ran12 tests and failed with7 failure reports
(including three JSON subcases); its matching-environment and valid chunked
positive controls passed. No original assertion or acceptance gate was removed.
Existing fixtures now supply the real environment field emitted by backup.py.

## Verification

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s infra/operations -p 'test_*.py'
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s infra/private-iam -p 'test_*.py'
```

Final operations suite: **145 passed**, 6.517seconds. This includes native
OpenSSL/owned loopback TLS/SMTP fixtures, retention, CMS recovery, receipt
ambiguity and the new framing/environment/interrupted-pair regressions. All
SMTP interactions are owned local test fixtures; no approved monitoring message
was submitted. Private-IAM suite: **79 passed**, 3.255seconds, with its source
unchanged. `git diff --check` passes.

The actual helper's strict26.8.2 pin still refuses26.7.4 before mutation. Its
interrupted/ambiguous recovery path still attempts and reads back disabled
state under a bounded cleanup deadline. No version bypass, enforcement change,
new factor/authentication method, session lifetime or public route was added.

## Remaining actual acceptance

The attributed installed source8f63578/IAM26.7.4 remains the dated baseline;
there is no new host observation here. Existing-provider inspection, current
capture/format/policy/key custody, independent download/decrypt, genuine isolated
restore/login and untouched rollback pair remain actual operational gates.
The separately approved one-message test still needs exact qualified monitor
bytes, private prior-submission reconciliation and the existing sender/recipient
custody. SMTP acknowledgement, inbox delivery and human response remain separate.
No real backup, restore, mail, timer, WordPress, account or provider action was
performed. New exact-source CI and artifact/tool qualification are required;
production remains `NO_GO`.
