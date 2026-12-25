# ACCESS-001

**22 December 2026 UTC · Implemented in source · Audit EX10, restarted by the owner on 22 December 15:12 UTC · Apps ask one narrow question about the signed-in person**

- **Problem.** An app installed by a company needs to know, at the moment of a write, whether the signed-in person may use one capability for that company now. It must not learn the company's teams, other staff, other workspaces or the person's profile, and asking must not change anything.
- **Decision.** `POST /v1/my-organization-access/check`, contract `accesslobby.organization-access.v0.1`, no new migration.
  - Request: `{ installationId, capability, expectedTermId? }`; any other field is refused. The app is the token's verified client and the person is the token's person; neither can be named in the request.
  - The calling app must be an active first-party app. The person must already have entered it (an `application_members` row) and, when the app requires one, hold a current grant. The check reads admission; it never takes the entry path and never adds a member.
  - The installation must be the calling app's own and confirmed, for an active customer organization; anything else is `404 installation_not_found` with no detail. The person must have an open membership period ([INST-001](INST-001.md)) and, if given, it must equal `expectedTermId` (`409 term_changed`). At least one reason must hold now ([ASSIGN-001](ASSIGN-001.md)).
  - Answer: `{ contract, personId, organizationId, installationId, termId, revision, capability, decision:"eligible", checkedAt, validBefore, requestId }`. `validBefore` is at most 5 seconds after `checkedAt`, earlier if a reason or the token ends sooner. `revision` is the installation's authority stream ([EVT-001](EVT-001.md)).
  - Every refusal is an error status, and an unavailable service is `503`: an app treats anything but an eligible answer as no. The app still makes its own business decision.
- **Unchanged.** `GET /v1/my-organizations` v0.1 and opt-in v0.2, `GET /v1/application-entry` and every other contract. An unknown memberships version is still refused.
- **Differences from the audit text.** There is no separate refusal body (`decision:"refused"`); refusals use the existing `{ error, requestId }` shape, which every peer already handles.
- **Risks and reversal.** No app calls it yet. Reverse by removing the route; nothing is stored.
- **When the database hangs** (24 December 2026). `organization-access-hanging.integration.test.ts` runs the check with the API's own connection settings. If the database goes silent, every caller is refused within 11 seconds (5 for a connection, 6 for an answer), the silent connection is dropped and the next check works again. A check that waits behind another change is refused after about 3 seconds. Measured on local PostgreSQL 16, without the network or the web server in between.
