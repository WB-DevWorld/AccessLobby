# Round16 private IAM and protected operations — 2 December 2026

Relates to #10, #74, #76, #85 and #90. Baseline is PR110 published source
`448d5abf73c82d1bd8f7dc9d745a903aa6e04888`.

## Private native administration framing

The privileged-MFA native administration reader accepted valid JSON shorter
than its declared Content-Length. It also ignored malformed, duplicate and
oversized declared lengths. Five actual loopback HTTP subcases reproduced
acceptance before the correction. The reader now validates one numeric bounded
length before reading and compares the full returned length before parsing or
acknowledging success. Trusted HTTPS/loopback selection, token custody, existing
response limits and operation/cleanup deadlines remain unchanged.

The fixed diagnostic reports only `response_framing` plus a reviewed refusal
code; no header, body, URL, token or target is retained. The native fixture's
allowlists now preserve these fixed codes. Positive actual HTTP controls retain
complete declared/close-delimited JSON, empty POST201 creation and DELETE204
responses. These are source transport tests, not actual IAM policy execution.

## Protected receipt/configuration JSON

The shared operations reader previously accepted repeated JSON fields using
last-value-wins. A protected accepted SMTP receipt with a second delivery field
could therefore be treated as pending and submitted again. An ambiguous backup
success status could similarly be reported as current integrity. Nonfinite
constants and number overflow were also accepted and could be erased when the
receipt was rewritten. Seven legacy subcases reproduce these boundaries.

The existing protected reader now rejects duplicate fields at every object
level, nonfinite constants and overflowing numeric literals before consumers
use or rewrite the document. Path/size/owner/mode/read-consistency guards are
unchanged. The alert regression proves no second submission and byte-for-byte
preservation of the ambiguous receipt. The backup regression refuses the false
success without changing it. There is no automatic receipt repair, delivery
retry, retention deletion or provider mutation.

## Validation and limits

- Full protected operations suite: **124 passes**, zero skips.
- Full private-IAM suite: **78 passes**, zero skips.
- Full native MFA assertion module on Node24.22.3, including actual Chromium
  guards: **8 passes**, zero skips.
- Changed Python compilation and `git diff --check`: pass.
- Original expected failures and final log hashes are recorded in the
  [structured source evidence](source-validation.json); raw local logs remain
  in the coordinator's working evidence, not public private-operation data.

Existing real local CMS encryption/decryption, backup/retention, SMTP/TLS,
certificate/path and failure-cleanup controls pass within those suite scopes.
No external provider, real SMTP recipient or protected host was contacted.
No IAM policy, credential, grant, schedule, WordPress record or live backup was
changed. Native engine/whole integrated CI and immutable publication must be
qualified on the successor head; earlier PR110 native passes do not transfer.
Actual private console access, human recovery, current-provider restore and
mail/inbox/response gates remain open. Production remains **NO_GO**.
