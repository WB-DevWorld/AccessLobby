# UNIT-002

**22 December 2026 UTC · Implemented in source · Follows [UNIT-001](UNIT-001.md) (owner request, 22 December 19:03 UTC) · An organization gives an app to a whole branch, department or team**

- **Problem.** Giving an app to a team meant giving it to each person by hand, and someone who left the team kept it until somebody noticed.
- **Decision.** Migration `067_unit_app_rules`, contract `accesslobby.unit-app-rules.v0.1`, routes under `/v1/organizations/{id}/units/{unitId}/app-rules`.
  - An organization's owners and administrators choose a unit, one of the organization's installed apps ([INST-001](INST-001.md)), 1-6 capabilities and 1-400 days. Everyone in the unit gets it at once (at most 500 people), and anyone added later gets it when they join. One open rule for each app and unit; to change it, stop it and give it again.
  - A rule owns one group of that installation ([ASSIGN-001](ASSIGN-001.md)) and acts only through ordinary group stays and group reasons, so the access check is unchanged. Nobody can be added to, removed from or given more through that group by hand or by a job rule (409 `group_follows_unit`). That is why, unlike [JOB-001](JOB-001.md), no separate record of effects is needed: everything in the group came from the rule.
  - Database triggers start and end the stays. Leaving the unit, closing it, stopping the rule, leaving the organization or ending the installation ends exactly what the rule gave, for every writer. Access given directly, by job or through another unit stays.
  - Only people directly in the unit are covered, not people in units inside it. The page says so. Moving a unit therefore never changes anyone's access.
  - Rules starting and ending are events ([EVT-001](EVT-001.md)): `unit_rule.*` on the installation's stream, beside the usual group and reason events.
- **Alternatives.** Reusing job rules with the unit as the job: a person has one job but can be in several units. Letting a rule share an existing group: a job change could then end a stay that the unit's access hung on.
- **Not yet.** Access from a rule ends after its days for each person and is not renewed by itself; stopping and giving again renews it.
- **Risks and reversal.** A wrong rule reaches the whole unit at once; stopping it removes what it gave. Reverse by stopping every open rule, then removing the routes and dropping the `organization_unit_members_follow_rules` trigger; the table can stay.
