# ADR 032 — Connected apps, disconnecting an app, and deleting an app account

Status: **Proposed — 12 December 2026.** Model agreed by the owner; decision 1 taken 13 December 2026 (option A). On 13 December 2026 the owner said to build it with the recommended defaults for decisions 2 and 3 (no disconnect event to apps, no step-up). Section 2 implemented on branch `claude/project-thread-fc299f`. Written against main `306975d`. Builds on ADR 018 (account sessions), ADR 022 (session-following receipts), ADR 024 (moderation boundary) and ADR 031 (accounts can start in any app).

## Owner's words

On 12 December 2026 the owner wrote:

> "but the users account does only below to Matlao. the user is connected to other apps."

> "Deleting their data from MAtlao does not return Matlao from their accesslobby. it just mean that they start all over again on Matlao."

and, when asked to pass the model to Matlao: "yes pass it to matlao". The coordinator added that disconnecting is a separate action in AccessLobby's connected apps, which also ends that app's sessions.

## In plain English

There are three separate things, and each has its own action:

| Thing | Owned by | Action | Effect |
| --- | --- | --- | --- |
| The person's AccessLobby identity (ID, sign-in, organisations) | AccessLobby | Delete my AccessLobby account (later, not in this ADR) | Ends everything; apps are told. |
| The connection between the person and one app | AccessLobby | **Disconnect** in AccessLobby's connected apps | Signs the person out of that app everywhere and removes it from the list. The app's data stays. It comes back if they sign in to the app again. |
| The person's data inside one app | That app | **Delete my account** inside the app (Matlao: with a 30-day window) | The app removes its own data. The AccessLobby identity and the connection stay. Signing in again later gives a fresh, empty account in that app. |

Deleting in an app never deletes or changes the AccessLobby identity, and disconnecting in AccessLobby never deletes the app's data. Each page says which one it does and links to the other.

## 1. What exists today (source at `306975d`)

- No durable record of which apps a person uses. `peer_session_receipts` (migration 005) holds only unexpired sessions; `application_grants` covers apps that admit people by grant, not open apps such as Matlao.
- `/security` lists and ends recorded app sessions one at a time (ADR 018). There is no "end all sessions for this app".
- The API holds no Keycloak admin credential at runtime; admin calls exist only in protected CLIs (`provision-app.ts`, `suspend-app.ts`, `apply-registration.ts`). So the API cannot revoke Keycloak refresh tokens for one client.
- No export or deletion exists for the AccessLobby identity.

## 2. Proposal

**2.1 Record connections.** New migration: `person_application_connections (person_id, client_id, first_connected_at, last_signed_in_at, disconnected_at, version)`, primary key `(person_id, client_id)`. A row is created or refreshed when an app calls `GET /v1/me` with the person's token for that client, or records a session receipt (ADR 022); both happen at the app's sign-in callback. A sign-in after `disconnected_at` clears it (the person used the app again). No backfill beyond current receipts and grants.

**2.2 Connected apps page.** `/apps` gains "Connected apps": every app with a connection row or a current grant, showing name, logo (ADR 030), first connected, last sign-in, current sessions, and how the person gets in (open app, individual grant, organisation). States designed per Chameleon CX-05: empty, loading, failure, disconnected, partial (some sessions could not be ended).

**2.3 Disconnect.** `POST /v1/account/connections/:clientId/disconnect` with the person's own first-party token, a version check and a confirmation step. In one transaction it ends every recorded receipt for that person and client (the ADR 018 mechanism, so participating apps end their local sessions on their next check), sets `disconnected_at`, and writes an `account_security_events` row. The confirmation says plainly: the app keeps your data, delete it inside the app if you want it gone, and the app reappears if you sign in to it again. It does not remove an individual grant or an organisation's access; those keep their own controls.

**2.4 Peer contract (peer guide section to add).**
- An ended receipt means the person disconnected or signed out: end the local session, keep the local account.
- "Delete my account" in an app deletes only the app's data. Do not call AccessLobby to delete or suspend the identity, and do not end other apps' sessions.
- After deletion, the same AccessLobby `person.id` may sign in again. Treat it as a new local account; never restore deleted data. An app may keep the minimum its own policy needs (for example a moderation ban under ADR 024), and must say so in its own privacy notice.
- During an app's own cancellation window (Matlao: 30 days), what signing in does is the app's choice; AccessLobby is not involved.

## 3. Open decisions for the owner

1. **Refresh tokens. Decided 13 December 2026: option A.** The owner chose "End sessions; apps must check". With receipts alone, an app that ignores ADR 022 could keep refreshing tokens until its Keycloak session ends. Option A (recommended for now): accept this and require receipt checks from every peer. Option B: give the API a narrowly scoped Keycloak service account to revoke that client's tokens and consent for the person (`DELETE /admin/realms/{realm}/users/{id}/consents/{client}`); this adds a Keycloak admin credential to the running API, which today has none.
2. **Notify the app.** Should AccessLobby also send the app a signed "disconnected" event (a new back-channel), or is the ended receipt enough? Recommended: the ended receipt for now.
3. **Step-up.** Should disconnect need a recent sign-in (ADR 025 `recent_authentication_required`)? Recommended: no; it only removes access and is undone by signing in.

## 4. Out of scope

Deleting or exporting the AccessLobby identity (needs its own ADR: it must end every connection, tell every app, and keep the audit and moderation records the law and ADR 024 require). Branded self-service for name, email and password (PR 162 and follow-ups).

## 5. Effort

About 3–4 engineer-days: migration and API (1.5), web page and states (1–1.5), peer guide and tests (0.5–1). Each step needs its own PR, CI and staging evidence.

## 6. Implementation notes (13 December 2026)

- Migration `023_person_application_connections` adds the table, backfills from unexpired receipts (not `accesslobby-web`), and widens `account_security_events` to allow `app_disconnected` with a zero count (original constraint names kept, listed as reviewed widenings in the migration rehearsal).
- `GET /v1/account/connections` and `POST /v1/account/connections/:clientId/disconnect` (body `{ "expectedVersion": n }`) accept only the first-party web's token. Errors: `app_connection_not_found` 404, `app_connection_changed` 409, `invalid_app_disconnect` 400.
- Since 22 December 2026 the list is read 25 at a time, most recently active first: `?q=` searches app names and client IDs, `?after=` takes the returned `nextCursor`; anything else is `invalid_account_connections_query` 400. The page says "Last active", because an app's own checks also move `last_signed_in_at`.
- `GET /v1/me` records the connection for any other client, at most every 5 minutes, and never blocks sign-in. After a disconnect, only a token issued after it (`iat`) brings the app back; an older token does not.
- Web: `/apps/connected`, linked from `/apps`, the account menu and `/identity`; disconnections appear in `/security/history`. Peer rules: [peer guide section 15](../peers/README.md#15-disconnecting-and-deleting-an-account-in-your-app).
