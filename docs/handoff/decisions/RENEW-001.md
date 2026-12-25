# RENEW-001

**25 December 2026 UTC · Implemented in source · Unfinished list item 1 (24 December), assigned by the coordinator at the owner's request · Access from job and team rules can renew, by hand or by itself**

- **Problem.** Access that a job rule ([JOB-001](JOB-001.md)) or a team rule (UNIT-002) gives lasts the rule's days and then stops, with no warning and no way to extend it short of retiring and re-adding the rule.
- **Decision.** Migration `082_rule_renewals`, contract `accesslobby.rule-renewals.v0.1`; the job-rule and unit-rule lists gain fields only.
  - Each rule says whether it **renews by itself** (`renews`, chosen when the rule is added; to change it, retire the rule and add it again). The API's timer, 45 seconds after start and every 5 minutes, renews such a rule's access a week before it ends, from the old end, while the person still matches the rule. A job change, leaving the team or leaving the organization still ends it as before.
  - The rule lists show, for each rule, how many people's access from it ends within two weeks and the first date (`endingSoon`, `firstEnd`). The rules pages show this and offer **Renew for N days** (`POST .../job-rules/{id}/renew`, `POST .../units/{unit}/app-rules/{id}/renew`), which makes everything the rule gives last its days from today; nothing is shortened.
  - A renewal ends the current reason and starts the same reason with the later end, recorded in `organization_rule_renewals` (who renewed, or empty when the rule did it). Apps see an ordinary end and start on the authority stream ([EVT-001](EVT-001.md)).
- **Not yet.** No email before access ends; the notice is on the rules pages (email waits for the mail settings).
- **Risks and reversal.** A renewing rule keeps access going without anyone looking; access reviews ([AREV-002](AREV-002.md)) still cover it. Reverse by not starting `RuleRenewalScheduler` and removing the two routes; the column and table can stay.
