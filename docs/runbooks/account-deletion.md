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
   - **Owned organizations:** ask the person to give each one another owner, or to remove the other members. Do not complete until no active organization would be left without an owner. If the person cannot be reached within the 30 days, decline with a reference that records why.
   - **Registered apps:** suspend each active app the person owns from **Applications**, or move it to another owner first if the app's team asks for that.
3. **Operator roles.** If the person holds any operator role, revoke it in **Operator access** first. Completing is refused while a role is held.
4. **Complete in the console.** Open **Deletion requests**, then **Complete or decline**. Enter the reference and choose **Complete deletion**. In one transaction this:
   - marks the request completed,
   - suspends the person and ends every AccessLobby and app session (apps that check session status sign them out),
   - records `person.suspended` and `account.deletion_completed` in operator history.
5. **Delete the sign-in account.** In the private sign-in (Keycloak) console ([private IAM access](private-iam-console.md)), open the realm `accesslobby-first-party` → **Users**. Find the user by their email address (ask the person in the ticket if needed), then **Delete**. This removes the name, email address, password and two-step sign-in. Do not turn on the sign-in service's own self-service account deletion: it would remove the sign-in account without these checks.
6. **Reply to the person** from the support address: their AccessLobby account is deleted, connected apps keep their own data, and how to ask each app.

## What stays

- The AccessLobby person ID, its `suspended` status, the request record and operator history stay. They hold no name or email address. They prove the request was handled and stop the ID from being reused.
- Backups keep earlier copies until they expire under the backup schedule.

## Declining

Decline only with a reason recorded in the reference, for example when ownership could not be handed over, or the request looks like it came from someone else. The person's account is unchanged. They see that the request was declined and can ask support.
