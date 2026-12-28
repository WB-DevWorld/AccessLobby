# Reviewed image-audit exceptions

`image-audit-exceptions.json` is the only way to let the CI and publication
image audits ([container_image_audit.py](../scripts/container_image_audit.py))
pass with a HIGH or CRITICAL finding. The owner introduced it on 11 December
2026 together with the move to the official Keycloak image, replacing the
earlier "no waivers" rule. It is deliberately narrow:

- Each entry names exactly one finding: `id` (CVE or GHSA), `package` and
  `installedVersion` as the scanner reports them, image `role` (`api`, `web`,
  `iam`, `iam-gateway`, `reference-consumer`) and `severity` (`HIGH` or
  `CRITICAL`). A new package version, a different image or a severity change
  no longer matches, so the audit fails again until the entry is reviewed.
- `justification` explains, in 40 to 2000 printable ASCII characters, why the
  finding is acceptable for the time being (reachability, compensating
  control, upstream fix status).
- `reviewer` is `owner approval pending` until the owner approves, then
  `owner approved YYYY-MM-DD`. Never write a personal name or email. CI stays
  red while any entry is pending, because publishing refuses that release.
- `recorded` and `expires` are ISO dates. `expires` is the first day the entry
  stops working and must be 1 to 30 days after `recorded`. Renewing means a new
  review, a new `recorded` date and a new justification check. One entry, the
  Java one, is renewed under the owner's standing approval
  ([DEP-003](../../docs/handoff/decisions/DEP-003.md)); its `reviewer` date is
  then the renewal date.

The audit fails on any unlisted HIGH or CRITICAL finding, on any expired
entry, and on a missing, malformed or duplicate entry. Applied and unused
entries, and whether owner approval is still pending, appear in the audit
report artifact under `auditExceptions`. Add only findings that an actual
audit run observed; record the run in the pull request.
