# Round20 — independent consumer diagnosis and WordPress boundary review

Baseline: actual main `2ef8d757799d0f64acb7ce8b6209649fc17104ce`, tree
`821cc5819e11b873939f3a8ae4f94ade5b9c71c4`. This continues packages4 and8 of the
existing mission. It does not explain the historical installed callback502.

## Existing consumer: safe application-failure phase

The consumer already emits a safe request ID and a route/status receipt, but
its generic502 failure record normally says only `kind:Error`. That prevents
an operator from distinguishing several application callback failure layers
using those records alone. Add one fixed `callbackStage` to the existing
`consumer.failure` event. The field is held in an object unique to that request
and assigned only source-defined labels, after the accepted flow/state guard.

For uncaught failures, stages distinguish discovery, token exchange, ID/access-token validation,
entry preflight/completion, identity resolution, receipt validation,
authentication completion and local mapping. No request, token, upstream body,
endpoint or exception-message text supplies a label. Existing response statuses,
browser copy, request IDs, dependency calls, deadlines and all authorization
checks are preserved. Handled entry403/503 refusals keep their ordinary request/
status record; they do not emit a callback failure event. A proxy-generated502 may never reach this process.

The new actual-loopback HTTP fixture follows Code+PKCE, uses disposable signed
JWTs for the later failure stages, and produces six distinct failures plus a
successful callback. On unchanged baseline source, the six failure cases lack
the new field: **1pass/6fail**. With the change, **7/7pass**. The discovery case
also makes a second, separate failing login request and proves its receipt has
no inherited callback stage. Tests match exact receipt keys and correlate the
safe request ID with the actual response header. Fixture privacy checks cover
issued tokens, provider sessions, receipts, code, state, nonce and PKCE challenge.

`node --test examples/reference-consumer/test/*.test.mjs` passes **92/92** in
36.46seconds on Node24.22.3 and exact jose6.2.12. After adding the separate-request
isolation assertion, the focused7cases pass again in1.82seconds. Independent
review also reran the actual focused fixture:7/7pass,0skips in1.96seconds.
The review found no production behavior/privacy defect; its documentation
precision about handled admission refusals was incorporated. `git diff
--check` passes. The new cases verify one diagnostic capability; they are not
six independently discovered security defects. No hosted successor CI or image
qualification is claimed here.

## WordPress: reviewed, no new source change

Reviewed the actual Controller, Oidc, Http, TokenValidator, Store, Sessions and
Config paths. The existing callback consumes its stored one-use state, checks
configuration/browser binding and local captured proof before upstream work,
then rechecks that captured local proof after OIDC I/O before resolve/unlink.
OIDC authentication rechecks signed ID/access/receipt expiry after identity and
admission work. Session establishment checks expiry and recorded SID revocation
under its existing SID lock; explicit linking preserves the peer-local mapping.
The connector defaults remain hybrid with JIT off. These existing controls were
not changed or gratuitously retested.

No consequential new WordPress defect was established in this finite review.
Local PHP is unavailable, so no new native PHP result is claimed. Round19's
hosted PHP/SSO results retain their own evidence and scope. Actual estate
selection, native installed journeys and preservation of existing legitimate
users/data remain separate operator acceptance gates.

No host, IAM engine, live pin, WordPress estate, activation job, grant, SMTP,
provider, schedule, retention, migration or dependency was changed. No login or
callback code was replayed against the installed consumer. Its prior502 and
absence of a local account/session remain unresolved. Production remains NO_GO.
