# Recover an account whose email address is lost

Decision: [REC-001](../handoff/decisions/REC-001.md). A person who can no longer open the email address on their account uses the **recovery key** they saved earlier at `/recovery/request`. The request appears in the operator console at **Recovery requests** (`/admin/recovery-requests`).

This is a route attackers will try. Follow every step in order. The console refuses steps taken out of order.

## Before you start

- You need the `identity_operator` role and a sign-in with your second step.
- **Two different identity operators** must approve. With only one, a request can be prepared or declined but never completed.
- A support contact must be set at `/admin/legal`, because the person writes to it.
- The last step needs the [private sign-in console](private-iam-console.md).
- Use one change reference for the whole case, for example `ticket:1234`. Never put an email address in it.
- Never ask for a recovery key, password, code or sign-in link. If someone sends one, do not use it. Ask them to stop the request or make a new key.

The console's first page shows when a request needs an operator: when it arrives, and again when its wait is over. Nobody is sent a message, so open the console every day.

## Never do this

- **Do not help without a request in the console.** No key means no recovery, however convincing the story, the documents or the pressure. Until ZeroTrust Verify can check identity, answer: "We cannot safely tell you apart from someone pretending to be you, so we cannot give this account back. You can create a new account and ask each app to add it."
- **Do not find the account by an address or name from a message.** Use only the *Sign-in account ID* on the request card.
- **Do not change an email address in the sign-in console before the card says *Approved*.**
- Do not approve on another operator's word. Each approver reads the messages.

## Steps

1. **Match the message to the request.** The person writes from their new address and gives the request number. If no message has come, wait. The request closes by itself after 30 days.
2. **Write to the old address.** In the sign-in console, realm `accesslobby-first-party` → **Users**, search `id:` followed by the *Sign-in account ID*. Send this to the email address on that account, from the support address:

   > Someone used your AccessLobby recovery key and asked to change the email address on your account. If this was you, you do not need to do anything. If it was not you, sign in to AccessLobby now, open Security, then Recovery key, and stop the request. You can also reply to this message. We will not change anything for at least 7 days.

   Do not name the new address. Then choose **Notice sent, start the wait**.
3. **Wait 7 days.** If the old address answers that this was not them, choose **Decline**. A message that says only "yes, approve it" does not shorten the wait.
4. **First approval.** Read the messages again. Type the address the person wrote from and choose **Approve recovery**. If the console says the address does not match, stop: the sender is not the person who holds the key. Decline if they cannot explain it.
5. **Second approval, by another operator.** The same check, done independently.
6. **Change the email address**, within 14 days after the wait. In the sign-in console, open the account by its ID again:
   - **Details**: set the new address, turn **Email verified** off, and save.
   - **Sessions**: sign out all sessions.
   - **Identity provider links** (shown only where a [company sign-in](company-sign-in.md) is set up): ask the person which companies may open their account, and remove any link they do not recognise. Recovery removes the password, not these links.
   - **Credentials**: delete the **Password** only, so the old one stops working. Do not set another. Do not delete an authenticator app, security key, passkey or recovery codes, and do not send an action email from here.
7. **Record it.** Choose **Email changed, complete**. In one transaction this ends every earlier sign-in, marks the key as used and closes the request. Do this right after step 6.
8. **Tell the person** at the new address to open sign-in, choose "Forgot your password?" and enter the new address. They may get two messages: one to confirm the address and one to choose the password. The reset ends at the ordinary sign-in page ([RST-001](../handoff/decisions/RST-001.md)), which still asks for the second step they set up. Ask them to review their passkeys and two-step sign-in on **Security**, and to save a new recovery key.

## If they also lost their second step

A recovery key replaces a lost email address and nothing else. **Never remove a second step as part of this case**, even if the person says it is lost too. They can sign in with a recovery code or a passkey. Without one, [lost second step](optional-sign-in-methods.md#lost-second-step-operator-recovery) is a separate case that needs its own proof. The recovery key, the new address and the messages in this case do not count as that proof. If there is no other proof, the answer is no until ZeroTrust Verify is ready.

## If something looks wrong

- **Before completion:** choose **Decline**. The account is unchanged.
- **After completion:** suspend the person in **People**, sign out all sessions in the sign-in console, and treat it as an account takeover. The operator history shows who sent the notice and who approved, under target type `recovery_request`.

## What this does not cover

- **Operators.** An operator's own account is refused here. Use the `recover` procedure in [privileged MFA](privileged-mfa.md).
- **People who can still sign in** with a password or passkey. They change their own email address and need no operator.
- **Limits of the record.** The console cannot see whether the email address was really changed. Someone with sign-in console access could change one without a request, so keep that access to as few people as possible.
