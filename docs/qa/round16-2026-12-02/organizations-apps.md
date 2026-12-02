# Organization and owner-application lanes — round16

Baseline: published PR110 head448d5abf73c82d1bd8f7dc9d745a903aa6e04888.
Relates to #85 and #90. Source/component validation remains separate from
exact integrated CI, immutable publication and protected host acceptance.

## Corrected boundaries

1. At the response-adapter boundary, constructed identity responses could carry
   an empty Content-Length or a declaration different from the completed stream.
   Those malformed adapter responses are now refused before an attachment.
   Native Fetch already rejects incomplete HTTP frames; the constructed tests
   do not establish a transport bypass. Missing length, exact identity length
   and leading-zero decimal declarations remain supported. For gzip/br, Fetch
   decodes the body while retaining the encoded Content-Length, so decoded-byte
   equality applies only to absent/identity encoding. Existing declared-size,
   decoded 1 MiB, fixed-column, count, formula and private/no-store guards stay.
2. The bounded owner-application parser checked the filter echo but did not
   check a row's requested status or its position after the cursor. A malformed
   reply could therefore display an app outside the selected status/page.
   Rows must now match an explicit status and be strictly after that cursor.
   Literal search remains bound to the echoed query and the native database's
   existing collation; no conflicting JavaScript search semantics were added.
3. Owner progress/portfolio discriminators used String coercion, accepting JSON
   arrays such as ["approved"], ["queued"], ["web"], ["hidden"] or
   ["grant_required"] as enum-shaped fields. Strict string/literal comparisons
   now refuse these malformed replies while preserving legitimate stored
   review, activation, visibility and admission values.

These are web response-integrity corrections. They create no grant, invitation,
membership, registration, review or activation, and do not replace current API
authorization. No API product code, migration, dependency or runtime pin changes.

## Reproduction and validation

The three new focused web regression groups failed against the unchanged source
(15 passes, 3 failures), then the focused owner/export suite passed18/18.
The completed full web run passes256/256, zero skips. The broader focused
organization/invitation/owner/lifecycle web selection passes38/38.
Web TypeScript checking passes.

The first length-equality implementation in c23e901 rejected valid compressed
native Fetch replies. Independent review reproduced that compatibility defect;
the added actual loopback HTTP regression fails against that implementation
(12 passes, 1 failure at gzip), then passes13/13 with encoding-aware equality.
It verifies that gzip/br replies retain their encoded lengths while Fetch
exposes decoded CSV, and that plain, explicit identity, chunked, gzip and br
exports all work. Native Fetch itself rejects incomplete plain/gzip frames;
the proxy serves no attachment for either or for a compressed body decoding
beyond1 MiB. The corrected full web suite passes257/257, zero skips, and web
TypeScript checking passes. These later results supersede the earlier256-test
web result for the final source; the unchanged API result remains54/54.

Actual PostgreSQL17.11 runs54 API groups with zero failures/skips across
organization mutation/workspace, recipient invitation, completion expiry,
owner portfolio/progress, review, lifecycle, grants and activation controls.
The native portfolio test now passes real first/continuation/filtered API
projections through the actual web parser, and refuses deliberately inconsistent
status/cursor projections over those same selected records.

The initial native conformance invocation failed at the ESM/CommonJS test
boundary:50 cases passed and the owner-registry file failed before executing.
The test-only cross-package import now uses Node's createRequire for the web
package. The complete corrected native invocation passes54/54. This was a
fixture import issue, not an API product failure.

Tests used a new owned database cluster/loopback port56873, separate from sibling
workers, with Unix sockets disabled and database/clients in one invocation.
The owned database stopped after the run. Local dependencies were reused without
lockfile changes. Raw logs remain private working evidence; their lengths,
SHA256 and counts are recorded in organizations-apps.json.

## Verified organization controls and remaining gates

Current owner/administrator/member boundaries, recipient-only decisions,
last-active-owner protection, sorted person locks, seven-day invitation
replacement and completion-time authentication/expiry rollback pass without a
new organization mutation change. Current owner portfolio, independent review,
captured person/role generations and activation stages retain their native
controls. An owner progress view remains stored facts, not live DNS/IAM health.

Independent integrated review, current-head CI and artifact checks remain the
coordinator's gates. No protected host, mailbox, provider, operator principal,
WordPress estate, schedule, policy or live grant was changed. ProductionNO_GO.
