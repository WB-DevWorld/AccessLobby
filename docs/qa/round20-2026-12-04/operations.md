# Round20 operations — bounded native gzip investigation

Baseline: main `2ef8d757799d0f64acb7ce8b6209649fc17104ce`, tree
`821cc5819e11b873939f3a8ae4f94ade5b9c71c4`. This continues the existing
72-shared-active-hour mission and batch11; it does not repeat its qualified
anonymous-response fixture as new provider evidence.

| Existing package | New work and remaining boundary |
|---|---|
| 1. Operator custody | This execution environment has an SSH executable but no agent socket, configured agent, SSH configuration/key directory or tool for the existing protected host. The known denied public route was not retried. Cursor retains the existing serialized protected lane. |
| 2. Protected baseline | No host read occurred. The attributed 16:32 return and dated 11:08 full-source/count baseline retain their original scope. No newer baseline or absence of other host activity is claimed. |
| 10. Provider/recovery | Added an offline verifier for a successfully inspected, retained database object. It validates byte custody and complete single-member gzip integrity without publishing plaintext, contacting storage or connecting to a database. Real provider/privacy, archive, capture provenance, restore/login and rollback acceptance remain open. |
| 11. Approved monitor test | Discovery established no local credential/host custody. Root recovered the separate private handoff; this worker created no live configuration, event, state or SMTP submission. The existing single-test authority and global no-submission/uncertainty rules remain. |

The previous recovery reader deliberately accepts only the operations CMS
format. The installed writer's reported `.sql.gz` objects must not be fed to
that reader. Batch11 had a manual actual-format investigation step; the new
`infra/operations/inspect_native_gzip.py` makes its integrity portion executable.
This is a new scoped capability, not a claim that an earlier accepted source
test failed or that the existing provider's objects were corrupt.

The input is the unchanged protected `report.json` from a successful
`inspect_offhost.py inspect --download` result. The selected IAM or identity row
must record a retained download, exact byte count/hash and observed anonymous
denial for both version/current-key forms. The corresponding fixed role object
must remain protected, regular and unchanged through the read. A failed or
anonymous400/404 result cannot supply this input. The original report is never
rewritten, and its observed denial is not promoted to a universal ACL claim.

The verifier bounds compressed/expanded bytes and total wall time, streams in
64KiB blocks, keeps only bounded prefix/tail bytes and requires one complete
gzip member with verified CRC/trailer. It refuses corruption, incomplete input,
concatenated members and trailing bytes. It emits hashes, sizes and categorical
observations; no decompressed file, SQL body, object key or private path is emitted.

PostgreSQL plain-dump markers, bounded numeric version fields and custom-archive
magic are observations only. The tool does not parse SQL, validate a custom
archive, inspect database-creating/connection directives, choose a safe reader,
verify encryption or establish producer authenticity. Even a marker-bearing
payload with unsafe SQL keeps `singleTransactionPsqlQualified:false` and
`readerSelectionRequired:true`. A matching downloaded hash remains post-read
byte custody, not an independently trusted capture reference. All recovery,
login, production and live-change flags remain false.

After the new source itself is qualified, the private operator invocation is:

```sh
python3 -E -s -B "$AL_NEW_QUALIFIED_TOOLS/infra/operations/inspect_native_gzip.py" \
  --inspection-report "$AL_RETAINED_INSPECTION_REPORT" --role iam \
  --max-compressed-bytes 268435456 --max-plaintext-bytes 268435456 \
  --total-timeout-seconds 120
```

The original refused inspection/downloads cannot be substituted for a successful
retained result. Use the independently selected identity role for its own
inspection. Actual format-specific restore still requires the isolated target,
producer flags/SQL inspection, matching native reader and batch11's remaining
capture/configuration/login/rollback evidence. This helper writes no plaintext
that could accidentally be used as a qualified restore input.

The focused owned fixtures verify gzip CRC/trailer, truncation, concatenation,
trailing bytes, a 2MiB expansion cap including the exact boundary, valid-gzip hash
substitution, same-byte path replacement, private permissions/symlinks, ambiguous
JSON/role binding, refusal of an unconfirmed provider result and categorical CLI
failures. An actual wall timer interrupts a stalled read. A separate real owned
TLS/SigV4 inspector-to-retained-object case exercises the existing actual
download mechanism before offline inspection, with no additional request and
byte-equivalent original report afterwards. These are isolated fixtures with
synthetic payloads, not real provider, native pg_dump, database or human evidence.

The first focused run passed 13 cases in 1.764 seconds. The final affected suite
passes **39 cases in 3.442 seconds**: 14 helper cases and 25 existing off-host
inspection cases, including the new real TLS/SigV4-to-offline integration.
The actual documented script entry point separately proves categorical success
and failure without stderr/path disclosure. Independent review found
an introduced reporting error: the first classifier discarded version-label
kinds, so reordered comments swapped engine/dump versions and duplicate dump
labels could falsely supply both markers. Both actual gzip fixture subcases
failed before correction. The final classifier requires one label of each kind
and assigns by label. The helper source passed scoped independent review with
six additional actual multiblock/member/trailer boundary checks; the proof binds
its exact SHA256. No SQL validity or safety claim was added. Exact-head/main
CI and artifact qualification remain separate. No live host, provider, backup,
schedule, retention, mail, IAM, application pin or WordPress state changed.
Production remains **NO_GO**.
