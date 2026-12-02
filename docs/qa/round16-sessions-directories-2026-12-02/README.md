# Round16 sessions, directories and audit export review

Baseline: published PR110 head `448d5abf73c82d1bd8f7dc9d745a903aa6e04888`.
Relates to #10, #85 and #90. Source/local proof is separate from final hosted
qualification and all protected-host acceptance.

## Two major areas

| Area | Result | Evidence limit |
|---|---|---|
| Own and operator-recorded sessions, ending, revocation and history | Existing controls verified without a new API change | Native PostgreSQL tests cover current authentication, own/foreign scope, snapshots, exact retry, fresh sign-in survival, receipt expiry, central revocation, history and retention; no actual user session ended |
| Private directories, relationships, organization inspection and audit export | Existing transaction/privacy controls verified; one defensive response-adapter hardening | Native PostgreSQL directory authority/expiry/cursor cases and full web suite; no host role/grant change or CSV download |

## Audit CSV adapter correction

The audit export's bounded Response reader previously accepted an empty declared
Content-Length and did not compare a present identity-body declaration with the
actual UTF-8 byte count. Two new constructed-Response test groups fail on the
baseline: a valid CSV with empty framing and a Unicode body declared using its
character count both became successful downloads. The corrected reader rejects
empty/malformed declarations, stops an identity body once it exceeds the
declared size, and requires exact identity byte agreement at end-of-stream.
The existing one-MiB decoded-body bound, fixed quoted columns, row/count and
spreadsheet-expression controls remain unchanged.

This is **adapter/model defense**, not a demonstrated native Fetch framing
bypass. Native Fetch already rejects incomplete transport. It also decompresses
gzip/br while retaining the encoded Content-Length, so comparing that header
with decoded bytes would break valid exports. Exact comparison is therefore
limited to absent/identity Content-Encoding. Encoded responses retain the same
decoded byte limit; Fetch validates their encoded transport framing.

A new actual loopback HTTP/Fetch group proves valid identity, gzip and Brotli
CSV produce the same safe regenerated download. Incomplete native transfer
never becomes a download. The output does not copy upstream Content-Encoding
or arbitrary disposition/cookies. No new authority or exported column exists.

## Validation

- Full web component suite: **256 passed, zero failures or skips**.
- Selected native PostgreSQL **17.11** suites: **76 passed, zero failures or
  skips**. Includes own/admin sessions, peer completion/revocation, directory
  read fences/status, operator grants, person relationships, organization
  inspection and audit tools. No API source changes were needed.
- Audit-focused web group, including actual HTTP/Fetch compression/truncation:
  **9 passed**; included in the full web count, not additional to it.
- API and web TypeScript checks and `git diff --check`: pass.
- Initial TypeScript check caught an inferred test header-union type mismatch;
  explicit header-map typing corrected the fixture, and both final checks pass.

The original focused adapter regression failed two groups before the source
correction. Its status/count and the final log digests are recorded in the
adjacent source result. Raw test and owned PG logs stay in scratch working
evidence. A separate owned PG cluster/port was used with Unix sockets disabled;
server and clients ran in one invocation, then PG shut down cleanly.

Hosted successor checks, actual publication/native-image controls, protected
operator access, source selection and affected live journeys remain open.
No host, mailbox, WordPress, IAM, backup, provider, migration or grant state
changed. Production remains NO_GO.
