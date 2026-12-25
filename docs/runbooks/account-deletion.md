# Complete an AccessLobby account deletion request

Decision: [DAT-001](../handoff/DECISIONS_LOG.md#dat-001). A person asks for deletion on their identity page (`/identity#your-data`). The request appears in the operator console at **Deletion requests** (`/admin/deletion-requests`). An identity operator completes or declines it **within 30 days** of the request. The person can cancel it until then.

This deletes the AccessLobby account only. Each connected app keeps its own data. The person deletes their account inside each app, or asks that app.

## Before you start

- You need the `identity_operator` role. Nobody decides their own request.
- Use a change reference for the ticket or email thread, for example `ticket:1234`. It is stored with the decision and in operator history.
- Never ask the person for a password or sign-in link.

## Steps

1. **Confirm it is the person.** The request came from their own signed-in session, so no further identity check is needed unless something looks wrong. Example: the account was taken over. If it does, decline and contact the person through the support address.
2. **Check what they own.** The request card shows their organizations (and how many they own) and registered apps.
   - **Owned organizations:** ask the person to give each one another owner, or to remove the other members. Completing is refused (`deletion_sole_owner`) while they are the only owner of an active organization that has other members. If the person cannot be reached within the 30 days, decline with a reference that records why.
   - **Registered apps:** suspend each active app the person owns from **Applications**, or move it to another owner first if the app's team asks for that. An app owned by an organization stays with that organization.
3. **Operator roles.** If the person holds any operator role, revoke it in **Operator access** first. Completing is refused while a role is held.
4. **Complete in the console.** Open **Deletion requests**, then **Complete or decline**. Enter the reference and choose **Complete deletion**. While another identity operator exists, the button says **Ask to complete** and nothing changes until that other operator also completes the request ([ROL-002](../handoff/decisions/ROL-002.md)). Agree on who does it before the 30 days run out. Completing does this in one transaction:
   - marks the request completed,
   - suspends the person and ends every AccessLobby and app session (apps that check session status sign them out),
   - captures every sign-in binding the person has (issuer and subject) for the removal record ([DAT-002](../handoff/decisions/DAT-002.md)),
   - records `person.suspended` and `account.deletion_completed` in operator history.
   If the reply is lost, open **Closed** and check the request before trying again. Repeating the same completion changes nothing.
5. **Remove each sign-in binding.** Open **Removals to verify**. For each binding listed under **Sign-in removal**:
   1. In the private sign-in (Keycloak) console ([private IAM access](private-iam-console.md)), open the realm named in the issuer (for `accesslobby-first-party`, the issuer ends in `/realms/accesslobby-first-party`) → **Users**.
   2. Find the user by its **ID**, which is the binding's subject. **Never match by email address alone**: an address can change or belong to someone else. If no user has that ID, or more than one record looks like the person, stop and note it in the ticket.
   3. Check the user's ID once more, then **Delete**. This removes the name, email address, password and two-step sign-in.
   4. Back on **Removals to verify**, enter a removal reference for that binding (for example `kc:2026-12-22-ticket-1234`) and choose **Confirm removed**.
   The request reads **Verified removed** only when every binding is confirmed and the person has no sign-in link outside them. If you were interrupted, read the list again before acting: a confirmed binding shows its date and reference, and confirming it again with the same reference changes nothing. Do not turn on the sign-in service's own self-service account deletion: it would remove the sign-in account without these checks.
6. **Reply to the person** from the support address: their AccessLobby account is deleted, connected apps keep their own data, and how to ask each app. Do not say that any app deleted its data. An app that asks `POST /v1/standing` ([STD-001](../handoff/decisions/STD-001.md)) learns that the account is closed once step 4 completes the request; what it deletes and when is its own rule.

## Removal states

| State | Meaning | What to do |
| --- | --- | --- |
| Waiting for confirmation | Bindings were captured; some are not confirmed yet. | Step 5 for each one. Overdue counts from the original request date. |
| Needs review | A sign-in link exists that was not captured, or no link was found. | **Capture current sign-in links**, then step 5. With no link at all, check the private console by hand and record the result in the ticket; it stays under review. |
| Not recorded | Completed before removals were tracked (before migration 032). | **Capture current sign-in links**, then step 5, one request at a time. Never assume it was removed. |
| Verified removed | Every captured binding is confirmed and nothing is left outside them. | Nothing. The record cannot be changed. |

A person with a completed deletion cannot be re-enabled from **People** (`deletion_completed_person`). Undoing a deletion is a separately reviewed exception, not an ordinary re-enable.

## What stays

- The AccessLobby person ID, its `suspended` status, the request record, the removal record (issuer, subject and removal references) and operator history stay. They hold no name or email address. They prove the request was handled and stop the ID from being reused.
- Backups keep earlier copies until they expire under the backup schedule. After a restore, the deletion is [repeated](recovery.md#after-a-restore-repeat-what-people-stopped), and the sign-in account must be removed again.

## Declining

Decline only with a reason recorded in the reference, for example when ownership could not be handed over, or the request looks like it came from someone else. The person's account is unchanged. They see that the request was declined and can ask support.
