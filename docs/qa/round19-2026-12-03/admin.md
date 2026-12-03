# Round19 organizations/operator acknowledgements and private IAM custody

Relates to #10, #74, #76, #85 and #90. Source baseline:
`3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22`. This continues existing packages07
(organization/operator actions) and09 (guarded private IAM/recovery readiness).
It does not repeat the accepted round18 invitation or commit-expiry fixes.

## Legacy organization and independent-review actions

Three new handler regressions fail against the baseline: a matching-body202
organization creation response becomes a created notice; a matching202 review
becomes an approved notice; a202 context read invokes context-cookie selection.
The corrected controls also exercise matching206 replies. A pending or partial
response cannot establish that a membership operation or review completed.

The common legacy context handler now requires200 for context selection and
PATCH/DELETE completion. Its POST actions accept completed200 or201. This
preserves native Nest POST behavior and the existing200 adapter compatibility;
it does not reject legitimate creation acknowledgements. Tests cover all eight
write intents, plus successful201 creation/invitation/acceptance/decline. They
require exactly one submission when outcome is unconfirmed. Independent review
accepts completed200/201 and refuses202/206 even when decision/application IDs
otherwise match. Activation's separate asynchronous202 queue contract is
untouched, as are the round18 specialized invitation handler and API authority
transactions.

Source review included each context action's actual route/method, the shared
API withPerson response path, and the independent review route. CSRF, exact
fields, current person/roles, target matching and fixed destinations remain.

## Private native-administration input/readback

The real HTTPResponse-based fixture reproduces seven accepted ambiguous or
nonfinite readbacks, three conflicting/unsupported transfer framings and a
duplicate protected configuration. This includes duplicate version values
26.7.4 then26.8.2, contradictory enabled values, duplicate credential types,
NaN/Infinity and overflowing numeric exponents. The ambiguous version document
is a counterfactual parser control, not evidence of an actual engine version.

Admin readback and protected configuration now use a strict duplicate-free,
finite-number JSON parser. HTTP readback refuses simultaneous Transfer-Encoding
and Content-Length and unsupported transfer codings. Unambiguous bounded
chunked JSON and ordinary finite JSON remain supported. Existing empty201/204
native mutation replies remain supported by their existing controls. Refusals
retain only categorical diagnostics; no private field/body/config value is
exported. No request, mutation, credential reset or recovery phase is retried.

## Actual local verification

- Web regression baseline: **0/3 passed**. Corrected five affected web suites:
  **43/43 passed**, no skips, including the existing specialized invitation,
  organization workspace and operator step-up controls.
- New private transport/config baseline: four test groups, one passing and
  three failing, with **11 subcase failure reports**. The valid bounded JSON
  and chunked positive controls already passed.
- Final private-IAM suite: **83/83 passed**, no skips. This includes the new
  four groups, actual owned HTTP/1.1 wire replies, duplicate protected-file
  refusal before Admin construction, and existing strict26.8.2 version,
  interrupted recovery, ambiguous enable/cleanup and native-policy fixtures.
- Web TypeScript check and git diff --check pass. Locked dependencies were
  reused without change. Raw local test logs are retained outside public Git.

All HTTP contacts here are owned loopback fixtures. Stateful native-policy
fixtures are REST contract models; they do not prove genuine Keycloak human
login, MFA, enrollment or recovery. No protected host, IAM policy, operator
grant, account, WordPress, provider, mail, dependency, schema or installed pin
changed. Actual26.7.4 remains incompatible with the26.8.2 helper. New integrated
head/main qualification, same-source artifacts and installed/human acceptance
remain separate. Production remains NO_GO.

The coordinator owns CURRENT-WORK, integration and the canonical shared clock.
