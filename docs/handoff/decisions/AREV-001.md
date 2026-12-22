# AREV-001

**22 December 2026 UTC · Implemented in source · Feature checklist section C (Trust and Governance: regular access reviews), assigned by the coordinator 22 December 17:45 UTC · Administrators confirm or remove every reason by a due date**

- **Problem.** Reasons to use an app's capabilities ([ASSIGN-001](ASSIGN-001.md)) build up. Nothing asked anyone to confirm, now and then, that each is still needed.
- **Decision.** Migration `039_access_reviews`, contract `accesslobby.access-reviews.v0.1`.
  - An owner or administrator of the customer organization starts a review of one installation with a title, a due date (1-90 days) and a rule for what is not reviewed by then: keep or end. One open review per installation. The review copies every reason open at that moment (at most 2,000); later reasons wait for the next review.
  - Reviewers keep or end each item once. Nobody decides on their own reason. Ending an item ends the reason at once.
  - Closing needs every item decided, or the due date to have passed; then the rule applies to the rest, and those items are marked as missed. A review closes once.
  - Start and close are events on the installation's stream ([EVT-001](EVT-001.md)). Reviews and their items are never deleted or rewritten.
  - Routes under `/v1/organization-installations/{installationId}/access-reviews`: `GET`, `POST`, `GET .../{reviewId}`, `POST .../{reviewId}/items/{assignmentId}/decision`, `POST .../{reviewId}/close`.
- **Not yet.** No schedule that starts reviews by itself, no reminder before the due date and no web page; nothing closes a review automatically at the due date.
- **Risks and reversal.** A rule of "end" removes access that nobody looked at; it is chosen explicitly at the start and shown on every item. Reverse by removing the routes; the tables can stay.
