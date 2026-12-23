# AREQ-001

**22 December 2026 UTC · Implemented in source · Feature checklist section C (Trust and Governance: access request and approval), assigned by the coordinator 22 December 17:45 UTC · People ask for access instead of being told to ask the app's team**

- **Problem.** A member who needs a capability in their company's installation of an app had no way to ask. Administrators had to be found and asked outside AccessLobby, and nothing recorded who asked, why, or who said yes.
- **Decision.** Migration `038_access_requests`, contract `accesslobby.access-requests.v0.1`.
  - A member with an open membership period in a confirmed installation asks for one capability, with a reason (3-500 characters) and the number of days needed (1-400). One open request per period and capability; at most 20 open requests per person.
  - Any owner or administrator of the customer organization, never the asker, approves or declines once, with an optional note. Approval adds an ordinary direct reason ([ASSIGN-001](ASSIGN-001.md)) that lasts the days asked for, so the access check ([ACCESS-001](ACCESS-001.md)) needs no change.
  - A request stays open for 14 days and then reads `expired` with no write; a new request for the same capability closes the expired one first. The asker can withdraw it.
  - Each request and decision is an event on the installation's stream ([EVT-001](EVT-001.md)). Decided requests cannot be rewritten or deleted.
  - Routes under `/v1/organization-installations/{installationId}/access-requests`: `GET` (administrators see all, others only their own), `POST`, `POST .../{requestId}/decision`, `POST .../{requestId}/cancel`.
- **Not yet.** No web page and no notice to administrators when a request arrives; both come with the organization access pages.
- **Risks and reversal.** Approval is only as strong as the administrators' judgement; the reason, note and decider are recorded. Reverse by removing the routes; the table can stay.
