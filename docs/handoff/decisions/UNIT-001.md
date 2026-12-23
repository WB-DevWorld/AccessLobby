# UNIT-001

**22 December 2026 UTC · Implemented in source · Owner request (22 December 19:03 UTC: build what the Organizations page lists as "Not available yet") · An organization arranges its people into branches, departments and teams**

- **Problem.** An organization was one flat list of people. A company with several branches could not show who works where.
- **Decision.** Migration `066_organization_units`, contract `accesslobby.organization-units.v0.1`.
  - A unit is a `branch`, `department` or `team` of one organization and can sit inside another: a branch in a branch, a department in a branch or department, a team in any of them. At most six levels and 200 open units. Two open units in the same place cannot share a name.
  - Owners and administrators add, rename, move and close units, and add or remove up to 25 people at a time. Every active member can see the structure and who is in it, as they already can the member list.
  - A person can be in several units, and a unit can have several leads. **Being in a unit, or leading one, gives no organization role and no app access.**
  - A stay in a unit follows the organization membership: leaving or being removed ends every stay, through a database trigger that also covers the previous API release. Rejoining restores none.
  - A unit is closed, not deleted, and only when nothing sits inside it. Closed units, ended stays and `organization_unit_events` (who changed what, with the name and place at that moment) are never rewritten.
  - Changes hold the organization row, like every organization writer, so two managers cannot make a loop. Renames, moves and closing carry the revision the page showed; an old one gets 409.
  - "Download my data" lists the units a person is or was in.
- **Alternatives.** Using an app's own groups (ASSIGN-001, not merged yet): they belong to one installed app and cannot describe a whole company. Letting a lead manage their own unit: left out until someone needs it, because it is a new kind of authority.
- **Not yet.** Giving an app to a whole unit (migration `067`, after the installed-app and job-rule migrations it builds on). Units are not shown to connected apps. The operator console does not show them.
- **Risks and reversal.** Nothing reads units to decide access. Reverse by removing the routes and pages and dropping the `organization_memberships_end_unit_stays` trigger; the tables can stay.
