# Peer-facing error catalogue

This page lists every status code and `error` value that a peer app can receive from AccessLobby's peer-facing API endpoints. For each one it gives the meaning and what the peer should do. It was derived from the source at main `a610a43`. Citations are `file:line` under `apps/api/src/` at that revision; lines move as the code changes. Since 26 December 2026 the routes that it cites in `main.ts` are in `controllers/` ([CTL-001](../handoff/decisions/CTL-001.md)). Start with the [quick start](README.md). The [OpenAPI description](openapi.json) lists the same codes per response, under `x-error-codes`.

## General rules

- **Body shape.** API errors are JSON of the form `{ "error": "<code>", "requestId": "<id>" }`. There are two exceptions. A 429 from `GET /v1/consumer-capabilities` has no `requestId` (`main.ts:96`, `:229`). The health endpoints return `{ "status": … }`.
- **Headers.** Every peer-facing `/v1` route sends `cache-control: no-store`, except a successful `GET /v1/legal-links`, which sends `public, max-age=60`. All except `/v1/consumer-capabilities` and `/v1/legal-links` also send `x-request-id`.
  - `/v1/me`, `/v1/application-entry` and `/v1/my-organizations` reuse a caller's `x-request-id` if it matches `^[a-zA-Z0-9_-]{1,80}$`. Otherwise they generate one (`main.ts:162-165`).
  - The peer-session, session-end and machine routes always generate their own (`main.ts:116-117`, `:142-143`).

  Log the request ID and show it to people as a reference.
- **Rate limits.** Every 429 `request_budget_exceeded` carries `Retry-After` in seconds (`main.ts:225-231`, `request-budget.ts:217`). See [request budgets](../runbooks/request-budgets.md).
- **Unverified email is not an API error.** No endpoint returns a code for it. An app that requires `email_verified` checks the ID token itself and follows [Email not verified](README.md#email-not-verified).
- **Unknown codes.** New codes may appear. Treat an unknown code as an unexpected failure. Log it and show a generic message. **Never read an unknown code as a permission decision.**
- **Unknown routes.** These return the framework's default 404. Its body is not part of the contract.

## Code index

| Status | `error` | Endpoints | Meaning | What the peer should do |
| --- | --- | --- | --- | --- |
| 400 | `session_receipt_unavailable` | `/v1/me` with the receipt header | A receipt cannot be issued for this token: it has no `sid`, the issuer is wrong or the token has expired (`peer-sessions.ts:22-24`). | A configuration fault. Make sure your client's tokens carry `sid`. Refuse the sign-in and show "setup needs attention". |
| 400 | `unsupported_memberships_contract` | `/v1/my-organizations` with `x-accesslobby-memberships-contract` | The header names a contract other than `accesslobby.memberships.v0.1`, `accesslobby.memberships.v0.2` or `accesslobby.memberships.v0.3` (`organization-profile.ts`, `membershipsContract`). The API never silently downgrades. | A client fault. Send exactly `accesslobby.memberships.v0.2` or `accesslobby.memberships.v0.3`, or omit the header for v0.1. Do not retry the same value. |
| 400 | `invalid_access_check` | `POST /v1/my-organization-access/check` | The body is not exactly `installationId`, `capability` and an optional `expectedTermId`, or a value is not valid (`organization-access.ts`). | A client fault. Fix the request; do not retry it unchanged. |
| 400 | `invalid_machine_pass` | `/v1/machine-passes` | The body is not `clientId` with an optional `permissionId`, and with it an optional `changeId` (`machine-passes.ts`). | A client fault. Fix the request. |
| 400 | `invalid_agent_change` | `POST /v1/machine-changes` | The body is not exactly `clientId`, `permissionId` and `summary`, or the summary is not one line of 10 to 300 characters (`agent-changes.ts`). | A client fault. Fix the request. |
| 400 | `invalid_machine_entry_query` | `/v1/machine-entry` | The query is not exactly one valid `clientId`. | A client fault. Send your own client ID and nothing else. |
| 400 | `invalid_standing_query` | `/v1/standing` | No questions, more than 100, an unknown field or something that is not an ID (`standing.ts`). | A client fault. Send 1 to 100 questions. |
| 400 | `invalid_platform_application` | `POST /v1/platform-applications` | A field is missing or unknown (`platform-applications.ts`). | A client fault. The organization comes from the service and is never sent. |
| 400 | `invalid_client_id` | `POST /v1/platform-applications` | Not 1 to 80 lower-case letters, numbers, `-` or `_`, or a reserved name (`applications.ts`). | A client fault. Choose another. |
| 400 | `invalid_application_name` | `POST /v1/platform-applications` | Not 2 to 120 characters. | A client fault. |
| 400 | `invalid_application_description` | `POST /v1/platform-applications` | Not one line of 10 to 280 characters. | Shorten it or leave it out. |
| 400 | `invalid_application_url` | `POST /v1/platform-applications` | An address is not exact https, or has a query or fragment. | A client fault. Send the address the app really uses. |
| 400 | `application_origin_mismatch` | `POST /v1/platform-applications` | The addresses are on different origins. | Use one https origin. |
| 400 | `invalid_visibility` | `POST /v1/platform-applications` | Neither `discoverable` nor `hidden`. | A client fault. |
| 400 | `invalid_admission` | `POST /v1/platform-applications` | Neither `authenticated_open` nor `grant_required`. | A client fault. |
| 401 | `unauthorized` | Bearer routes | The `Authorization: Bearer` header is missing or malformed, or the token failed verification. Verification covers signature, issuer, audience, expiry, `azp` admission, `iat` and `sid` shape (`main.ts:167`, `:174`, `auth.ts:22-49`). For `POST /v1/session/end`, any request body also gives this code (`main.ts:119`, `:125`). | Do not retry with the same token. At sign-in, show "no access" (PR #148 classes it with access refusals). Later, end the local session and sign in again. |
| 401 | `session_ended` | Bearer routes | Several conditions give this code (`main.ts:179-184`, `request-authentication.ts:13-49`, `applications.ts:245`):<br>• the token's `sid` was signed out<br>• the token predates the person's cutoff<br>• the subject link no longer matches<br>• the token expired during the request<br>• the app's registry row stopped being active | End the local session and send the person to sign in again. |
| 401 | `missing_session` | `POST /v1/session/end` (any client); `/v1/me` etc. only for `accesslobby-web` | The bearer has no `sid` claim (`main.ts:127`, `:178`). | Peers: your client's access tokens must carry `sid`. Treat this as session ended. |
| 401 | `invalid_peer_session` | `/v1/peer-sessions/*`; `/v1/me` with the receipt header | **Status and end:** the header is malformed, the client ID is missing, a body was sent, or the receipt is unknown or belongs to another client (`main.ts:144-147`, `peer-sessions.ts:103-111`, `:86-87`). Receipts are deleted when an app is suspended, when a person's status changes, or when the person or an operator ends that app session. After that, the old receipt also gets this code. For **end**, the session is also no longer active (`peer-sessions.ts:130-131`, `:142`, `:147`).<br>**Issuance at `/v1/me`:** the client is not allowed, or the person is not admitted. This includes a client with no active registry row and a person without a grant (`peer-sessions.ts:27-28`, `:37`, `:45-47`, `main.ts:48-56`). | **Status/end:** delete that local session (it has ended); do not retry with the same receipt.<br>**At sign-in:** show "no access". Never retry without the receipt header. |
| 403 | `identity_suspended` | Bearer routes | The person is suspended (`main.ts:130`, `:183`, `request-authentication.ts:38`). | Refuse. End local sessions. Show "your account is not active". Hide their public content while the suspension lasts ([moderation guide](moderation.md)). |
| 403 | `application_entry_denied` | `/v1/application-entry` | Your app is `grant_required`, and this person has no active, unexpired grant (`applications.ts:260-261`). | Show "you don't have access to this app yet" and link to `/apps/enter/{clientId}` on the AccessLobby website, where the person can ask your app's managers ([ENT-001](../handoff/decisions/ENT-001.md)). Create no local account. |
| 403 | `application_signup_closed` | `/v1/application-entry` | Your app's sign-up is closed (by you or an AccessLobby administrator) and this person has never entered it. Existing members and current grant holders are still admitted (`applications.ts`, ADR 033). | Show "this app is not taking new members right now". Create no local account. Do not retry until sign-up is reopened. |
| 403 | `application_unavailable` | `/v1/application-entry` | Your client has no active first-party registry row, for example a legacy allowlisted pilot (`applications.ts:250`). | Treat as no access. If unexpected, check your registration with the AccessLobby operator. |
| 403 | `first_party_only` | Portal-only routes such as `/v1/contexts` and `/v1/organizations/*` | These routes serve only `accesslobby-web` (`main.ts:176`). | Do not call them. Peers use only the routes in [openapi.json](openapi.json). |
| 403 | `application_entry_required` | `POST /v1/my-organization-access/check` | The person has not entered your app through `GET /v1/application-entry`. The check never admits anyone (`organization-access.ts`). | Run the entry check first, then ask again. |
| 403 | `not_a_current_member` | `POST /v1/my-organization-access/check` | The person is not a current member of the company that confirmed this installation. | Refuse the change. Do not show the company's data to this person. |
| 403 | `participation_ended` | `POST /v1/my-organization-access/check` | The person is the company's guest or supplier and their end date has passed. | Refuse the change. Say their access to this company has ended. |
| 403 | `capability_not_assigned` | `POST /v1/my-organization-access/check` | The person holds no reason for this capability in this installation now: none given, ended, expired or lent and taken back. | Refuse the change. Say who decides: the company's owners and administrators. |
| 403 | `machine_access_denied` | `/v1/machine-passes`, `/v1/machine-changes`, `/v1/machine-entry`, `/v1/standing`, `/v1/platform-applications` | The service or agent may not do this now. Every reason gives this one code, including an unknown, ended or wrong-app pass. | **App:** refuse the request.<br>**Service:** ask for a new pass once, then look at its page in developer tools. |
| 404 | `installation_not_found` | `POST /v1/my-organization-access/check` | Not your app's confirmed installation for an active company, or it has ended. Nothing more is said. | Refuse the change. Check the installation ID you stored when the company confirmed. |
| 404 | `platform_application_not_found` | `/v1/platform-applications/{clientId}` | No service of the organization asked for this app, or the app has another owner now. | Check the client ID. |
| 409 | `term_changed` | `POST /v1/my-organization-access/check` | `expectedTermId` is not the person's current membership period in that company: they left and rejoined. | Treat them as a new member of that company: drop what you kept from the earlier period, then ask again without `expectedTermId`. |
| 409 | `agent_change_not_needed` | `POST /v1/machine-changes` | The person's permission does not ask before changes. | Use the pass as it is. It says whether you may only read or also change things. |
| 409 | `client_id_taken` | `POST /v1/platform-applications` | The client ID is used, or was sent earlier with other values. Client IDs stay reserved for good. | Read the earlier request, or choose another. |
| 409 | `origin_proof_missing` | `POST /v1/platform-applications/{clientId}/check-address` | The TXT record is not visible yet. | Try again after a minute or more. DNS can take hours. |
| 409 | `public_domain_required` | `POST /v1/platform-applications/{clientId}/check-address` | The address is an IP address, `localhost` or not https. | Register the real domain. |
| 409 | `application_verification_unavailable` | `POST /v1/platform-applications/{clientId}/check-address` | The request no longer waits for a proof, or it changed during the lookup. | Read its status. |
| 429 | `too_many_application_requests` | `POST /v1/platform-applications` | 20 apps of this organization, asked for by its services, already wait. | Finish or cancel some first. |
| 429 | `agent_change_limit` | `POST /v1/machine-changes` | 5 questions are open, or 50 were asked in the last day, for this permission. | Wait for answers. Do not split one change into many questions. |
| 429 | `request_budget_exceeded` | All peer-facing `/v1` routes | A bounded request budget refused the call before any work. The limits are per server socket for authentication and capability attempts, and per verified person and client for private reads (`main.ts:96`, `:120`, `:149`, `:168`, `:185-186`). | Wait for `Retry-After`. Do not retry in a tight loop. For receipt status, this counts as an outage within the 90 s grace. |
| 429 | `session_receipt_limit` | `/v1/me` with the receipt header | This browser session already has 64 live receipts for your client (`peer-sessions.ts:40-42`). | Usually a retry loop or many tabs. Do not request receipts repeatedly. Ask the person to close other tabs or sign out, then retry later. |
| 503 | `identity_unavailable` | `/v1/me`, `/v1/application-entry`, `/v1/my-organizations`, `/v1/my-organization-access/check`, `/v1/machine-*`, `/v1/standing` | The client registry or the database is unavailable, or another unexpected server failure occurred (`main.ts:172`, `:205-206`). | Fail **new** sign-in closed. For existing sessions, apply your outage policy: with a receipt, the less-than-90-seconds grace applies. |
| 503 | `origin_verification_unavailable` | `POST /v1/platform-applications/{clientId}/check-address` | The DNS lookup did not answer within 5 seconds. | Try again after a minute. |
| 503 | `session_service_unavailable` | `/v1/peer-sessions/*`, `/v1/session/end` | The session store or client registry is unavailable (`main.ts:125`, `:137`, `:154-155`). | **Status:** outage; apply the grace.<br>**Sign-out:** still clear your local session, tell the person that shared sign-out may be incomplete, and let them retry. |
| 503 | `legal_links_unavailable` | `/v1/legal-links` | The legal-link setting could not be read (`main.ts`, `publicLegalLinks`). | Link to the repository drafts listed in the [quick start](README.md#14-legal-documents) and try again later. |
| 503 | (`status: "unavailable"`) | `/health/ready` | Database check failed (`main.ts:88-91`). | Report as not ready. |

## Per-endpoint lists

### GET /v1/me

| Status | Codes |
| --- | --- |
| 200 | `accesslobby.identity.v0.1`, with `peerSession` only when you sent `x-accesslobby-session-receipt: 1` or `2` (`main.ts:100-106`) |
| 400 | `session_receipt_unavailable` (receipt only) |
| 401 | `unauthorized`, `session_ended`, `invalid_peer_session` (receipt only) |
| 403 | `identity_suspended` |
| 429 | `request_budget_exceeded`, `session_receipt_limit` (receipt only) |
| 503 | `identity_unavailable` |

### GET /v1/application-entry

| Status | Codes |
| --- | --- |
| 200 | `accesslobby.app-entry.v0.1` (`main.ts:482-487`, `applications.ts:244-264`) |
| 401 | `unauthorized`, `session_ended` |
| 403 | `identity_suspended`, `application_entry_denied`, `application_unavailable`, `application_signup_closed` |
| 429 | `request_budget_exceeded` |
| 503 | `identity_unavailable` |

### GET /v1/my-organizations

| Status | Codes |
| --- | --- |
| 200 | `accesslobby.memberships.v0.1` by default; `accesslobby.memberships.v0.2` or `accesslobby.memberships.v0.3` when you sent that value in `x-accesslobby-memberships-contract` (`main.ts`, `organizations.ts` `activeMemberships`, `sharedOrganization`) |
| 400 | `unsupported_memberships_contract` (contract header only) |
| 401 | `unauthorized`, `session_ended` |
| 403 | `identity_suspended` |
| 429 | `request_budget_exceeded` |
| 503 | `identity_unavailable` |

### POST /v1/my-organization-access/check

| Status | Codes |
| --- | --- |
| 200 | `accesslobby.organization-access.v0.1`, `decision: "eligible"`; good for one write until `validBefore` |
| 400 | `invalid_access_check` |
| 401 | `unauthorized`, `session_ended` |
| 403 | `identity_suspended`, `application_unavailable`, `application_entry_required`, `application_entry_denied`, `not_a_current_member`, `participation_ended`, `capability_not_assigned` |
| 404 | `installation_not_found` |
| 409 | `term_changed` |
| 429 | `request_budget_exceeded` |
| 503 | `identity_unavailable` |

### POST /v1/peer-sessions/status

| Status | Codes |
| --- | --- |
| 200 | `accesslobby.peer-session.v0.1` with `active` `true` or `false` (`peer-sessions.ts:114-126`). `active: false` covers several cases (`peer-sessions.ts:91-101`):<br>• the person is suspended<br>• the app is no longer admitting the person (inactive app, missing or expired grant)<br>• the `sid` was signed out<br>• the receipt has expired |
| 401 | `invalid_peer_session` |
| 429 | `request_budget_exceeded` |
| 503 | `session_service_unavailable` |

### POST /v1/peer-sessions/end

| Status | Codes |
| --- | --- |
| 200 | `accesslobby.peer-session.v0.1` with `active: false, ended: true`. A retry with the same receipt also returns 200 (`peer-sessions.ts:128-156`). |
| 401 | `invalid_peer_session` |
| 429 | `request_budget_exceeded` |
| 503 | `session_service_unavailable` |

### POST /v1/session/end

| Status | Codes |
| --- | --- |
| 200 | `accesslobby.browser-session.v0.1`, `ended: true`. Repeating it for the same session also returns 200 (`main.ts:114-139`, `logout.ts:34-49`). |
| 401 | `unauthorized`, `missing_session`, `session_ended` |
| 403 | `identity_suspended` |
| 429 | `request_budget_exceeded` |
| 503 | `session_service_unavailable` |

### POST /v1/machine-passes, GET /v1/machine-entry, POST /v1/standing and /v1/machine-changes

An app calls `/v1/machine-entry` with the pass it received. A service or AI agent calls the others with its own token; only an AI agent acting for a person uses `/v1/machine-changes`. A person's token gets `unauthorized`.

| Status | Codes |
| --- | --- |
| 200 | `accesslobby.machine-pass.v0.1`, `accesslobby.machine-entry.v0.1`, `accesslobby.standing.v0.1` or `accesslobby.agent-change.v0.1` |
| 400 | `invalid_machine_pass`, `invalid_machine_entry_query`, `invalid_standing_query` or `invalid_agent_change` |
| 401 | `unauthorized` |
| 403 | `machine_access_denied` |
| 409 | `agent_change_not_needed` |
| 429 | `request_budget_exceeded` or `agent_change_limit` |
| 503 | `identity_unavailable` |

### /v1/platform-applications

Only a service that was approved to ask for new apps ([PLT-001](../handoff/decisions/PLT-001.md)) calls these, with its own token.

| Status | Codes |
| --- | --- |
| 200 | `accesslobby.platform-application.v0.1` |
| 400 | `invalid_platform_application`, `invalid_client_id`, `invalid_application_name`, `invalid_application_description`, `invalid_application_url`, `application_origin_mismatch`, `invalid_visibility` or `invalid_admission` |
| 401 | `unauthorized` |
| 403 | `machine_access_denied` |
| 404 | `platform_application_not_found` |
| 409 | `client_id_taken`; for the address check `origin_proof_missing`, `public_domain_required` or `application_verification_unavailable` |
| 429 | `request_budget_exceeded` or `too_many_application_requests` |
| 503 | `identity_unavailable` or `origin_verification_unavailable` |

### GET /v1/consumer-capabilities

| Status | Codes |
| --- | --- |
| 200 | `accesslobby.consumer-capabilities.v0.1` (`main.ts:93-98`) |
| 429 | `request_budget_exceeded` (no `requestId`) |

### GET /v1/legal-links

| Status | Codes |
| --- | --- |
| 200 | `accesslobby.legal-links.v0.1` (`legal-links.ts`, `resolvedLegalLinks`) |
| 429 | `request_budget_exceeded` (no `requestId`) |
| 503 | `legal_links_unavailable` |

### GET /health/live and GET /health/ready

`/health/live` always returns 200 `{ "status": "ok", "version": … }`. `/health/ready` returns 200 `{ "status": "ready", "version": … }` or 503 `{ "status": "unavailable" }` (`main.ts:84-91`).

## Backchannel logout (issuer to your app)

The issuer calls **your** registered backchannel URL. AccessLobby's own `POST /v1/backchannel-logout` (`main.ts:624-638`) accepts only tokens whose audience is its web portal (`main.ts:45`, `logout.ts:8-23`), so peers must not call it. Mirror its replies at your endpoint:

| Your reply | When |
| --- | --- |
| 200 `OK` | Token verified and new; matching sessions ended. |
| 400 | Token missing, invalid or already seen (replay). |
| 415 | Content type is not `application/x-www-form-urlencoded`. |
| 503 | Your session store is unavailable. |

See [the quick start](README.md#7-sign-out) for the token checks.
