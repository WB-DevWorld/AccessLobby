# Give a company a new owner

Decision: [OWN-003](../handoff/decisions/OWN-003.md). When no owner of an organization can be reached any more, one of its administrators asks to become an owner at `/organizations/<id>/new-owner`. The request appears in the operator console at **New owner requests** (`/admin/owner-requests`).

This is a route attackers will try. Follow every step in order. The console refuses steps taken out of order.

## Before you start

- You need the `identity_operator` role and a sign-in with your second step.
- **Two different identity operators** must approve, and neither may belong to the organization.
- A support address must exist, because you write from it and people answer to it.
- To read the owner's email address you need the [private sign-in console](private-iam-console.md).
- Use one change reference for the whole case, for example `ticket:1234`. Never put a name or an email address in it.

The console's first page shows when a request needs an operator. Nobody is sent a message, so open the console every day.

## Never do this

- **Do not act without a request in the console,** however convincing the story, the papers or the pressure.
- **Do not accept other proof.** Certificates, contracts, letters and calls do not count.
- **Do not give the code to the person who asked,** and do not send it to an address that they name.
- **Do not take the owner's address from a message.** Use only the *Sign-in account ID* on the request card.
- Do not approve on another operator's word. Each approver looks at the request.

## Steps

1. **Proof.** The card says which proof the administrator chose.
   - *DNS record:* nothing to do. AccessLobby checks it.
   - *Code to a contact:* send the code on the card to the address on the card, then choose **Code sent**.

     > An administrator of your organization, [organization name], asks AccessLobby to become an owner, because the owners cannot be reached. If you agree that this person acts for your organization, give them this code: [code]. If you do not know about this, do not share the code and reply to this message.

     If the contact answers that something is wrong, choose **Decline**.
2. **Write to every owner.** When the card says *Proven*, open the sign-in console, realm `accesslobby-first-party` → **Users**, and search `id:` followed by the *Sign-in account ID*. Send this to the email address on that account, from the support address:

   > An administrator of [organization name] asked AccessLobby to become an owner, because you could not be reached. If you are there, sign in to AccessLobby within 30 days. That ends the request at once. You can also reply to this message. If we hear nothing, the administrator becomes an owner too. You stay an owner, and you can undo it for 30 days after that.

   Do this for each owner on the card, then choose **Message sent, start the wait**.
3. **Wait 30 days.** If an owner answers in any way that shows they are there, choose **Decline**. Ask them to sign in and to name a second owner. If an owner signs in or another administrator objects, the request ends by itself.
4. **First approval.** Read the answers to both messages. If the card has the line *Take care*, the person who asked added the app with that web address: open the address and check that it really belongs to the organization. If in doubt, decline. Then choose **Approve new owner**.
5. **Second approval, by another operator,** within 14 days after the wait. The same check, done independently. The administrator becomes an owner at once. The earlier owner stays an owner.

## Afterwards

- The earlier owner sees the change when they sign in, and can undo it on the same page for 30 days. In that time nobody else can remove them or change their role.
- After 30 days the new owner can remove the earlier one like any other member.

## If something looks wrong

- **Before the second approval:** choose **Decline**. The organization is unchanged.
- **After it:** if the earlier owner can sign in, they undo it themselves. If not, treat it as an account takeover: suspend the new owner in **People** and tell the project owner. The operator history shows every step, under target type `owner_request`.

## What this does not cover

- **A company without any administrator,** an ordinary member, family or a buyer of the company. The answer is no. Only a court's decision can count, and only the project owner decides that.
- **An owner who still exists but lost their sign-in.** They recover their own account: [lost email address](account-recovery.md) or [lost second step](optional-sign-in-methods.md#lost-second-step-operator-recovery).
- **A suspended organization.** Settle the suspension first.
- **A deployment without two-step sign-in** (`OPERATOR_MFA_REQUIRED` off). Nobody can ask there, because the API needs a sign-in with a second step.
