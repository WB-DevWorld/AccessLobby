# LEAVE-001

**25 December 2026 UTC · Implemented in source · Owner's request of 25 December to fix every audit finding · One removal ends everything AccessLobby controls and then shows each app's state**

- **Problem.** Removing a person ended their membership and the access given through the company, but not entry given to them one by one to the company's own apps, and nobody could see what each app had done.
- **Decision.** Removing a member (by hand, in a group, by the staff directory, or by leaving) now also ends their entry to the organization's own apps. Apps of other owners are untouched. The same transaction records the departure and each app it concerned (migration 087, never changed afterwards).
- **What is shown.** `/organizations/:id/leavers`, for owners and administrators, gives each app one of three words. **Closed**: the app accepted our notice, or it asks AccessLobby about its sessions and has had two minutes to be refused. **Waiting**: one of those is under way. **Cannot confirm**: AccessLobby ended what it controls, but the app does not report back, so the person is told to check inside it. "Closed" is never said from hope.
- **Limits.** The person's own AccessLobby sign-in continues: it is theirs, not the company's. Their name goes with the membership ([NAM-001](NAM-001.md)), so the page shows the short ID. Notices need `AUTHORITY_NOTICES_ENABLED`; without it an app that receives notices is "Cannot confirm".
- **API.** `GET /v1/organizations/:id/departures`, contract `accesslobby.organization-departures.v0.1`; the member change preview gains `entryEnds`.
- **Reversal.** Remove the call to `recordDeparture`; the tables can stay.
