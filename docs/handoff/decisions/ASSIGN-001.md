# ASSIGN-001

**22 December 2026 UTC · Implemented in source · Audit EX09, restarted by the owner on 22 December 15:12 UTC · Direct and group reasons stay independent**

- **Problem.** Inside a customer's installation of an app, a person may be allowed to do something for more than one reason: directly, or because they belong to a team. Removing one reason must not remove the other, and nothing should be guessed from organization roles.
- **Decision.** Migration `037_organization_assignments`.
  - A bounded capability catalogue (`organization_capabilities`): `finance`, `sales.read`, `project.read`, `studio.read`, `studio.write`, `studio.publish`. Adding one is a reviewed migration.
  - `assignment_groups` belong to one installation; `assignment_group_members` is one row per stay of a membership period in a group (no nesting, never derived from roles).
  - `organization_assignments`: a reason for one membership period and capability, `direct` or `group` (pointing at the group stay), with its own start, expiry (required, at most 400 days) and end. One open direct reason per period and capability, one open group reason per group stay. Composite keys stop a reason, group or period crossing from one customer to another.
  - Triggers, for every writer: a closed membership period ends its group stays and reasons; an ended group stay ends its group reasons; an ended installation ends everything in it. Rows only end, once; none are deleted or rewritten. Each start and end is an event on the installation's stream ([EVT-001](EVT-001.md)).
  - `effectiveReasons()` works out, on every call, the reasons that hold now: open, started and not expired, in a confirmed installation of an active organization, for an open period of an active membership, and for a group reason, an open group stay. Expiry needs no write.
  - API (contract `accesslobby.organization-assignments.v0.1`), for the customer's owners and administrators only: `GET .../assignments`, `POST .../groups`, `POST .../groups/{groupId}/membership`, `POST .../assignments`, `POST .../assignments/{id}/end` under `/v1/organization-installations/{installationId}`. Changes carry the expected installation, group or installation-stream revision; a stale one gets 409.
- **Differences from the audit text.** Expected authority revisions use the installation's stream, not one stream per installation and person, so concurrent changes by two administrators in one installation can get 409 and retry. The shadow comparison with redacted discrepancy categories is not built yet: nothing enforces these reasons until EX10's check is used by an app.
- **Risks and reversal.** Nothing grants access from these rows until an app calls the EX10 check. Reverse by dropping the cascade and event triggers; the tables can stay.
