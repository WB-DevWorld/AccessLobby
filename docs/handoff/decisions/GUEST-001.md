# GUEST-001

**22 December 2026 UTC · Implemented in source · Feature checklist section C (Organizations: guests, suppliers and temporary participants), assigned by the coordinator 22 December 17:45 UTC · People from outside have a sponsor and an end date**

- **Problem.** Membership was the only relationship. A contractor or a supplier's staff joined as an ordinary member and kept their access until someone remembered to remove them.
- **Decision.** Migration `052_external_participants`, contract `accesslobby.external-participants.v0.1`.
  - An organization's owners and administrators mark a member as a `guest` or a `supplier` (with the supplier's name), with a sponsor who is another current owner or administrator, and an end date at most a year away (`POST /v1/organizations/{id}/members/{personId}/participation`). `{ "kind": "member" }` makes them an ordinary member again. Owners and administrators cannot be guests.
  - From the end date, the person's reasons in the organization's installations stop counting ([ASSIGN-001](ASSIGN-001.md)) with no write, and the access check ([ACCESS-001](ACCESS-001.md)) refuses with `403 participation_ended`. Extending the date restores them.
  - `GET /v1/organizations/{id}/participants` lists current guests and suppliers, soonest end first, including those already past their date.
  - Changes are events on the organization's stream ([EVT-001](EVT-001.md)); history ends once and is never deleted. Closing the membership period ends the record.
- **Not yet.** The membership itself stays until an administrator removes it, so `GET /v1/my-organizations` still lists the person and does not say "guest"; no reminder before the end date; nothing follows a sponsor who leaves.
- **Risks and reversal.** Reverse by removing the routes and the two added conditions; the table can stay.
