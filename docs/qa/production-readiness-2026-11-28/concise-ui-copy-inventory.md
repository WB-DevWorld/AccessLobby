# Four-page concise UI inventory

Snapshot: current root `b4229cc1839a73b3cb36accff7e77a2d037c3bdf`, copied at the start of this lane. Only the four reserved page files are delivered. Snapshot and control-invariant records are beside this inventory. No component, action, route handler, API, CSS, permission condition, confirmation or test assertion was edited.

## Operator overview — `apps/web/app/admin/page.tsx`

| Before | After |
|---|---|
| Permissions paragraph before task cards | Task cards first; the same visible permission sentences follow them |
| “Find people and view organization records.” | Removed; the existing “Find a person” and “Browse organizations” actions remain |
| “Check requests and record first-party decisions.” | Removed; “Review applications” remains |
| “View operator changes and review decisions.” | Removed; “View operator history” remains |
| “Track application activation requests.” | Removed; “View activation progress” remains |
| “Use private Keycloak administration for realm and sign-in settings. Its browser access has not been verified.” outside disclosure | Exact same text inside the existing closed “Realm details” disclosure |

## Person record — `apps/web/app/admin/people/[id]/page.tsx`

| Before | After |
|---|---|
| “View account status and participation.” | “Account status and records.” |
| Three separate navigation lines | The same three links in one wrapping action group |
| AccessLobby ID precedes status | Status first; all six data fields remain visible |
| “Suspension blocks AccessLobby access. Apps apply their session checks and expiry rules. Re-enabling requires a fresh sign-in.” | “Suspension blocks AccessLobby access. Apps enforce session checks and expiry. Re-enabling requires a fresh sign-in.” |
| “This person holds a platform operator role. Use the protected operator offboarding process.” | “Platform operator. Use the protected operator offboarding process.” |
| “You cannot change your own person status here.” | “You cannot change your own status here.” |
| “Person administration requires an identity operator grant.” | “An identity operator grant is required.” |
| “Use an issue or change reference. Do not enter credentials or personal information.” | “Use a change reference; no credentials or personal information.” |
| “How suspension affects apps” before status controls | Exact same disclosure and retention text after status controls |

Suspension, re-enable, receipt-ending and retained-information confirmations remain verbatim. The visible paragraph still states loss of access, peer session checks/expiry and fresh sign-in after re-enable.

## Application request — `apps/web/app/admin/applications/[id]/page.tsx`

| Before | After |
|---|---|
| “Review this app and its connection settings.” | “Review and connection settings.” |
| Readiness, optional launch and suspension links on separate lines | Same labels, targets and conditions in one wrapping action group |
| State fifth in Registered request | State first; client ID, owner ID, platform and classification remain visible |
| Application ID, visibility and entry policy always expanded | Same fields in closed “Registration details” disclosure |
| Decision, reference, reviewer ID and recorded time always expanded | Decision/reference remain visible; same reviewer ID/time in closed “Decision details” disclosure |
| “The app stays inactive until its approval, domain and connection settings pass.” | “Inactive until approval, DNS and connection checks pass.” |
| “Check the owner, domain and exact URLs. Approval does not activate the app.” | “Check the owner, domain and exact URLs. Approval leaves the app inactive.” |
| “The application owner cannot review their own request. Ask another authorized reviewer.” | “Another authorized reviewer must review your request.” |
| “Use a ticket or review reference. Do not enter credentials or personal information.” | “Use a review reference; no credentials or personal information.” |

Exact URLs and domain proof stay visible. Missing DNS, stale review and changed reviewer authority warnings, readiness link, activation prerequisite, every approval/rejection/activation confirmation, and every permission condition remain intact.

## Developer tools — `apps/web/app/apps/manage/page.tsx`

| Before | After |
|---|---|
| Long new-app form before existing apps | Existing apps, request links, DNS verification and grant controls first; same new-app form follows |
| “Request saved. Domain verification and first-party approval are required before activation.” | “Request saved. Verify the domain and obtain first-party approval before activation.” |
| “Requests need domain verification and first-party approval.” | “Domain verification and first-party approval are required before activation.” |
| “You have not requested an application yet.” | “No applications yet.” |
| “Status: Active. Entry: Grant required.” (or the existing state and “Authenticated open”) | “Active · Grant required” (or the same state and “Open to signed-in people”) |
| “Add this DNS TXT record:” | “DNS TXT record:” |
| “Use an AccessLobby ID. The app’s roles stay unchanged.” | “App roles stay unchanged.”; unchanged Person ID input retains “AccessLobby ID” placeholder |
| “Blank means no expiry. Use UTC with Z; the grant button also renews only the selected person.” | “Blank means no expiry. Use UTC with Z. Grant entry also renews this person’s grant.” |
| Connection details above per-app DNS/grant controls | Exact same closed disclosure after those controls |
| WordPress URL-copy instruction as paragraph | Exact same visible text as inline form help |

All request fields, labels, options, validation constraints, named submitters, DNS data, success/error roles, grant expiry semantics, and revoke confirmation remain intact. The optional shared-sign-out disclosure and separate external-integration disclosure are unchanged.

## Verification scope

Both web and API TypeScript checks passed, the normal Turbopack production build passed, and all 177 web unit tests passed (zero skips). An AST comparison found the same 114 control/data attributes and button/link/option labels across the four pages; data-field labels were preserved as well as form actions and exact confirmations.

Existing broad browser suites were run unchanged. Their unrelated failures are reported separately; no failing assertion was weakened to match this copy. Native IAM, staging, live users and production were not exercised.
