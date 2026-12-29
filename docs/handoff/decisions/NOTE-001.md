# NOTE-001

**25 December 2026 UTC · Implemented in source · Unfinished list item 2 (24 December), assigned by the coordinator at the owner's request · What needs attention in an organization, on its page**

- **Problem.** Nothing told administrators that an access request was waiting, told people that a colleague had lent them access, warned sponsors before a guest's or supplier's time ran out, or showed a guest their own end date. When a sponsor left or stopped being an administrator, nobody noticed.
- **Decision.** `GET /v1/organizations/{id}/notices`, contract `accesslobby.organization-notices.v0.1`, no migration. It is worked out from existing records each time the person looks; nothing is stored or sent.
  - Every current member: access lent to them in the last 7 days that has not ended ([DLG-001](DLG-001.md)), and their own guest or supplier end date ([GUEST-001](GUEST-001.md)).
  - Owners and administrators also: access requests waiting per app ([AREQ-001](AREQ-001.md), not their own), guests and suppliers they sponsor whose time ends within 14 days, and guests and suppliers whose sponsor is no longer an owner or administrator here.
  - The organization page shows these under "Needs your attention", each with a link to act. A failed read says so and never reads as "nothing to do". `GET /v1/contexts` adds `participation` (guest or supplier, and until when) to each organization the person belongs to, and the organizations list shows it.
- **Not yet.** Email or push notices: they need the mail settings, which the owner has not supplied. (Requests for an app of one's own: [NOTE-002](NOTE-002.md).)
- **Risks and reversal.** It only reads. Reverse by removing the route, the card and the `participation` field.
