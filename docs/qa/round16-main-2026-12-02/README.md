# Owner registry native-POST fixture correction

The first actual-main run after PR111 stopped in the owner registry browser
fixture. Source `d4c361a5e39594f293c1c5ff0f996964772a7865`, CI `46942544019`,
verify job `143680953198`: five groups passed, then the final page-error
assertion saw three undefined `push` errors and four undefined `$RC` errors.
Later missing artifacts are stopped-job symptoms.

A controlled grants-read gate reproduced the same seven errors against the
fresh exact-main production Next build. Their stacks point to the native form
redirect. The fixture disabled scripts before POST, waited only for the new
document commit, then re-enabled them after initial bootstrap scripts had been
skipped while later React/Next stream chunks were still arriving.

The native POST now uses a separate context. It renders and fills normally,
disables scripts before the native click, retains that state through redirect
and readback, and closes without re-enabling scripts. The parent context stays
enabled. A controlled API gate holds real redirect child data until document
commit; no timed sleep makes the regression pass. Both contexts feed the
unchanged complete page-error assertion. The existing truthful no-JavaScript
notice is checked; initial no-JavaScript account rendering is not qualified.

All six production groups pass under the gated condition, independently
repeated by review. An intentional child-page runtime error still fails the
original assertion after five earlier passes and retains a failed artifact.
Reports are now written during cleanup even when a check throws.

This changes the browser fixture and evidence only. New immutable-head CI,
actual-main CI, five-image publication and deployment-inspection qualification
remain required. No application runtime, host, IAM estate, WordPress, real mail,
provider or production state changed. The source and package repair in PR111
is preserved; its original vulnerability and first-main failures remain records.
