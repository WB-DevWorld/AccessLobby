# AccessLobby daily operator guide

| Task | Interface and action |
|---|---|
| Check your console access | `/admin` — current capabilities; `/admin/operators` — filter recorded operator grants |
| See what waits for you | `/admin` → **Waiting for an operator**: recovery, approval, deletion, reported invitation and service requests. Check it daily: recovery requests and approvals close by themselves. App reviews are under **Applications** |
| Find or investigate a person | `/admin/people` → person → **Inspect relationships** (`/admin/people/{id}/relationships`) |
| Change an eligible person's status | `/admin/people/{id}` → change reference → **Suspend person** or **Re-enable person** |
| Inspect an organization | `/admin/organizations/{id}` → **Members**, **Invitations**, **Organization history** |
| Manage your organization | `/contexts` → `/organizations/{id}` → **Create invitation**, **Save role**, **Revoke invitation**, as permitted |
| Request or edit your app | `/apps/manage` → **Save app request**; `/apps/manage/{id}` → **Save request changes**, **Cancel request**, **Resubmit for review** |
| Review another owner's app | `/admin/applications/{id}` → **Approve first-party review** or **Reject request** |
| Inspect prerequisites and activate | Application → **Check readiness** (`/admin/applications/{id}/readiness`) → **Queue private activation**; track `/admin/activations/{id}`; eligible failures offer **Retry activation** |
| Manage your app's individual entry grants | `/apps/manage/{id}/grants` → **People who asked** (**Let in** or **Not now**; compare the code first), **Grant or renew entry**, **Revoke entry**; **Download grants CSV** uses `/apps/manage/{id}/grants/export` |
| Set an app's entry link | `/admin/applications/{id}/launch` → **Save launch link**; blank opens the app's front page |
| Set an app's logo | `/admin/applications/{id}/logo` → **Save logo** (PNG); sign-in pages show it within about five minutes |
| Suspend an app's AccessLobby admission | `/admin/applications/{id}/suspension` → exact client ID + change reference → **Suspend application** |
| Review a reported invitation | `/admin/invitation-reports`; check the organization and the inviter, act on them separately if needed, then close the report with a reference ([INV-002](../handoff/decisions/INV-002.md)) |
| Handle an account deletion request (within 30 days) | `/admin/deletion-requests` → **Complete or decline**, then **Removals to verify** for each sign-in binding; follow [account deletion](account-deletion.md) |
| Handle a recovery request from someone who lost their email address | `/admin/recovery-requests` → **Notice sent, start the wait**, **Approve recovery** (two operators), **Email changed, complete** or **Decline**; follow [account recovery](account-recovery.md) |
| Handle a request for a new owner of an organization | `/admin/owner-requests` → **Code sent** (only for a code to a contact), **Message sent, start the wait**, **Approve new owner** (two operators) or **Decline**; follow [new owner for a company](company-owner-rescue.md) |
| Set the support contact shown on help pages | `/admin/legal` → **Support contact** (email address or HTTPS page) → **Save legal links** |
| Inspect another person's recorded sessions | `/admin/people/{id}/sessions` → reference → **End app association** |
| End your own recorded app session | `/security` → **End recorded session** → confirmation; `/security/history` → own ending history |
| Investigate operator changes or download CSV | `/admin/audit` → **Filters** → **Apply filters**; **Export CSV** uses `/admin/audit/export` |
| Create a realm or configure a technical client | Separately qualified private Keycloak Admin Console → **Create realm** / **Clients**; see the private procedure below |

Use the approved web origin and existing record UUIDs. Find people by name, by the start of their ID, or by their whole email address. A name appears after the person's next visit; until then the console says "No name known". People choose their own names, so compare the ID before you change anything. **Next page** / **First page** usually cover 25 records per page.

## Access and daily checks

1. Open `/admin`. Current platform roles supply read access; `identity_operator` changes people/sessions, `application_reviewer` reviews, and `application_operator` queues/retries activation and manages launch/suspension.
2. Confirm target/state and use a non-secret change reference. Reload stale pages. Re-enabling a person requires fresh authentication.
3. Platform administrators and owners manage operator roles at `/admin/operators` ([rules](operator-console.md#platform-roles-and-sign-up-adr-031)); [protected tooling](operator-console.md#deploy-and-bootstrap) grants the first owner. Organization roles and app ownership apply to their own screens.

Organization **Members → Filters** combines membership status, role and **Name** and **Person ID starts with**. The operator view is read-only; names are self-asserted. Person relationships link to records and targeted history.

## Application workflow

1. Owner: request the app, publish its exact TXT record, then **Verify DNS record**. Editing an inactive request clears proof/review.
2. Different reviewer: inspect owner, first-party eligibility, exact URLs, visibility and entry policy; record a decision/reference. Approval leaves the app inactive.
3. Application operator: inspect readiness, queue activation, then inspect the job. A configured private worker rechecks approval, DNS and IAM settings. Readiness displays stored prerequisites.
4. Owner: grant existing people entry to an active restricted app. Expiry is future UTC ending in `Z`; blank means indefinite. Grants CSV: first 1,000 stored assignments.

Launch links use public HTTPS on the callback origin. Suspension ends AccessLobby admission/receipts; IAM disabling and peer cookies remain separate. Core/person protections apply. Details: [activation](operator-round-2.md), [suspension](operator-round-3.md), [grants/launch](operator-round-4.md), [onboarding](../consumer-onboarding.md).

<details>
<summary>Sessions and audit: interpret the result</summary>

Recorded sessions cover participating apps' unexpired associations, not every device/sign-in. Peers apply endings on their next check/expiry policy; the person may authenticate again. Entry grants and peer permissions remain separate.

Own history shows recorded endings within 30 days. Audit filters cover exact action, the operator's name, actor/target IDs, reference substring and inclusive UTC days. CSV starts at the first match, capped at 1,000. Keep downloads private; Keycloak/apps retain additional histories.

</details>

<details>
<summary>Private Keycloak realms and custom clients</summary>

1. Qualify [private IAM access](private-iam-console.md), TLS and administrative login first. Public admin/master paths stay denied; a live private browser URL remains unverified.
2. With sufficient IAM privileges and an approved trust-domain decision, select **Create realm**. **Clients** manages the selected realm's registrations. Normal apps use the existing realm; organizations create no realm.
3. Follow [client onboarding](../consumer-onboarding.md) and [realm boundaries](../adr/008-realm-boundaries-and-automation.md). Manual clients do not complete AccessLobby registry review/admission. New issuers or confidential/custom profiles need separate review.

</details>

## Delivery and escalation

**Source implemented; live gates remain separate.** New controls require their recorded live acceptance. Original console visibility/navigation has [staging acceptance](../qa/operator-staging-2026-11-27/README.md). Consult [selected staging deployment](operator-round-4.md) and [new-feature acceptance](operator-round-5.md). Delivery remains staging-only with immutable pins; this mission finalizes the existing environment. Production promotion, recovery and pilot acceptance remain separate unqualified gates.

Operator MFA is per deployment (`OPERATOR_MFA_REQUIRED`, [MFA-001](../handoff/DECISIONS_LOG.md#mfa-001)). When prompted, choose **Verify access** and use your authenticator app, security key, passkey or a recovery code; the first time, choose which one to set up. You can keep several. Then create recovery codes on **Security** and keep them somewhere safe. Live acceptance is recorded per deployment in `CURRENT-WORK.md`; the flag alone does not prove it.

Escalate lockout, wrong authority or failures to the project owner/authorized operator through the established handover channel. Confirm the approved alert recipient privately; no emergency mailbox is specified here. Share environment/time/request-or-job ID/reference. Follow [recovery](recovery.md), [operations escalation](production-operations.md#required-evidence-and-incident-queue) and private IAM instructions through independent access. Preserve evidence and accepted data; use compatible recorded rollback pins.
