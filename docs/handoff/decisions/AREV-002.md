# AREV-002

**24 December 2026 UTC · Implemented in source · Products page item "Regular access reviews", assigned by the coordinator 24 December 09:54 UTC at the owner's request · Reviews start by themselves and close at their due date**

- **Problem.** [AREV-001](AREV-001.md) reviews started only when someone remembered, and a review past its due date stayed open until a person closed it, so its rule for unreviewed lines (keep or end) did not apply on time.
- **Decision.** Migration `075_access_review_schedules`, contract `accesslobby.access-reviews.v0.1` (extended, nothing removed).
  - An installation's owners and administrators set one schedule: a name, every 30 to 365 days, reviewers have 1 to 89 days (less than the interval), and keep or end for unreviewed lines. Setting a new one ends the old one. `POST .../access-review-schedule` and `POST .../access-review-schedule/end`; `GET .../access-reviews` adds `schedule`, and each review says `scheduled` and, once closed with no person, `closedAutomatically`.
  - The API runs a pass 30 seconds after start and every 5 minutes. It first closes every open review past its due date, applying its rule (also for reviews a person started), with `closed_by` empty. Then it starts the review of each due schedule, as the person who set it, unless one is open for that installation; either way the next start moves one or more whole intervals into the future. A schedule whose installation is no longer confirmed ends. Each step is its own transaction and skips rows another API instance holds (`SKIP LOCKED`).
  - Schedules only move forward or end once, and are never deleted; setting and ending are events on the installation's stream ([EVT-001](EVT-001.md)).
- **Differences from AREV-001.** AREV-001 said nothing closes a review at its due date. Now everything does, by its own rule.
- **Not yet.** No reminder by email before the due date.
- **Risks and reversal.** A rule of "end" now removes access at the due date without a person pressing Close; it is chosen when the review or schedule starts and shown on every line. Reverse by not starting `AccessReviewScheduler` and removing the two routes; the table and column can stay.
