# AccessLobby operator console

**Current operating instructions:** use the [daily operator guide](accesslobby-operator-daily-guide.md) for the implemented controls and the linked release evidence for deployment status. Existing owner grants and visible console acceptance are recorded in [staging evidence](../qa/operator-staging-2026-11-27/README.md); this mission preserves those grants and requires no owner bootstrap. The initial release and bootstrap procedures below are historical context, not instructions to grant the same roles again. New candidate controls require their own exact-release acceptance.

## Historical initial-release procedure

Staging update, 2026-11-27: the qualified29292fbe API/web release and migrations009–015 are deployed, with bounded backup/restore and public/anonymous checks accepted. Initial human role bootstrap and signed-in operator acceptance remain pending; [deployment evidence](../qa/operator-staging-2026-11-27/README.md). The private Keycloak companion is not installed.

Original runbook, 2026-11-25. Use this procedure with a qualified artifact that includes [ADR 015](../adr/015-operator-console.md). The round-two candidate additionally implements [ADR016](../adr/016-operator-controls-and-activation-jobs.md); use its [runbook](operator-round-2.md) for migrations011–013, status changes and queued private activation. Deployment facts come from the evidence linked above. These instructions alone grant no person an operator role.

## Where to manage each responsibility

| Responsibility | Interface |
|---|---|
| Platform directory, application review and operator audit | AccessLobby web origin → `/admin` |
| Own application request, DNS proof and entry grants | AccessLobby → `/apps/manage` |
| Organization memberships and invitations | AccessLobby → Personal & organizations |
| Credential, authentication, session and realm administration | Keycloak's protected administrative channel |
| Containers, qualified images, domains, secrets and backups | The Dokploy instance hosting AccessLobby |
| Local WordPress roles, orders and connector settings | Each installation's WordPress dashboard |

The deployed staging web route is `https://staging.accesslobby.com/admin`. The reported document200 is a page shell. Private role bootstrap and signed-in acceptance are still required for management access; a successful login alone grants no console role.

Do not confuse that address with `https://stagingiam.accesslobby.com/admin/`. The public IAM administration path remains blocked. No working private Keycloak browser URL has been verified in this record.

## Deploy and bootstrap

1. Record the exact source, passing CI and API/web image digests. Verify an existing backup and rollback baseline. Apply migrations 009/010 before starting the corresponding API image; migrations 007/008 remain reserved for external-preview development.
2. Confirm ordinary sign-in, identity, organizations, app-owner controls and the accepted consumer paths still work. Confirm public IAM administration remains denied.
3. Identify the intended operator through the established protected operator process. Obtain that person's existing durable AccessLobby UUID and verify the intended human independently. Never select the first registrant, match an email automatically, or accept a role asserted by the browser.
4. From the protected API artifact's working directory, with its protected identity-database connection available as `DATABASE_URL`, run the appropriate command below. In the current API image, that working directory is `/app/apps/api`. Use the actual approved runner/container selection procedure; no container name or host command is assumed here.
5. Sign in as that person and open `/admin`. The navigation includes **Operator console** only when current API authorization succeeds. Record access and denial results before wider use.

Private CLI syntax:

```text
node dist/manage-operator.js PERSON_UUID grant support_reader CHANGE_REFERENCE
node dist/manage-operator.js PERSON_UUID grant application_reviewer CHANGE_REFERENCE
node dist/manage-operator.js PERSON_UUID revoke support_reader CHANGE_REFERENCE
node dist/manage-operator.js PERSON_UUID revoke application_reviewer CHANGE_REFERENCE
```

Replace the placeholders with an explicitly authorized person and a protected evidence reference. Each role is independent: `application_reviewer` already includes console read access, so it does not require an additional `support_reader` grant. Revoke both if the person holds both and should lose all console access. Repeated grants/revocations that change nothing return `changed:false` and do not fabricate a second change event. Revocation may target an existing suspended person; new grants require an active person.

These commands were prepared for authorized operators. No actual live grants, revocations or production changes were executed merely by writing this runbook. Do not print database credentials, tokens or protected connection strings in acceptance evidence.

## Use the console

| Route | Available work |
|---|---|
| `/admin` | Overview, current role and capability boundaries |
| `/admin/people` | Search by name, ID or ID prefix; inspect status, creation time and participation counts |
| `/admin/organizations` | Search names or exact IDs; inspect status and member/owner counts |
| `/admin/applications` | Find applications across owners by name or client ID |
| `/admin/applications/APPLICATION_UUID` | Inspect exact requested configuration, proof and review; authorized independent reviewer records a decision |
| `/admin/audit` | Page through operator role changes, application reviews and updated private-provisioner activations |
| `/admin/legal` | See and, with `application_operator`, change the page address (HTTPS) and link text for the privacy notice and terms of service. Blank fields use our own pages, `/legal/privacy` and `/legal/terms`, which show `docs/legal/` ([LEG-004](../handoff/decisions/LEG-004.md)). Each change needs a change reference and is recorded in operator history as `platform.legal_link_set` or `platform.legal_link_reset` (`target_type` `legal_link`). Public pages pick up a change within about a minute. The same page publishes the version of the terms that people agree to, once both reviewed pages are saved ([LEG-003](../handoff/decisions/LEG-003.md)). |

List pages return at most 25 records at a time. Use their next-page controls instead of treating one page as the full inventory. The round-one directory is read-only. Round two adds eligible person status controls and private activation progress; merge, delete, credential-reset and organization-owner takeover remain outside these increments.

People data contains the name on the account ([NAM-002](../handoff/decisions/NAM-002.md)), the ID and the status, never an email address. The operator audit is limited to this workflow's events. Existing organization, application, IAM and WordPress event sources are not automatically combined into it.

## Review an application and hand it to the private provisioner

1. The owner requests the application at `/apps/manage`, publishes its exact TXT challenge and selects **Verify DNS record**. This proves callback-host control, not publisher identity or entitlement to first-party activation.
2. A different, explicitly authorized `application_reviewer` opens its console detail. Review the publisher's first-party status, ownership, exact callback/logout/backchannel routes, supported platform, entry policy and visibility. Record the underlying evidence privately. This profile cannot activate arbitrary external publishers.
3. Enter a concise evidence reference and choose **Approve first-party review** or **Reject request**. References accept 4–120 letters/digits or `.`, `_`, `:`, `/`, `-`. Keep secrets and personal data out of them.
4. Confirm the recorded decision and current configuration. Approval reads **Approved · awaiting private activation**; the application remains inactive. A rejection needs one of six reasons, which the owner reads on their page ([REV-001](../handoff/decisions/REV-001.md)); it does not delete the request.
5. **Normally (since 17 December 2026, [ADR 034](../adr/034-activation-from-the-operator-console.md)):** an `application_operator` opens the application, presses **Queue activation**, and watches `/admin/activations`. With automatic activation on and its status reading **On**, the private `activation-worker` runs the job within about 15 seconds and the job reads **Succeeded**. If the status reads **Not set up**, remove `ACTIVATION_WORKER_ENABLED=false` from the deployment in Dokploy and redeploy; **Worker not running** means the `activation-worker` service is down in Dokploy. Steps 5a and 6 below are the manual fallback only; turn automatic activation off before using them.
5a. The protected operator inspects the existing plan, then activates using the exact approved reference:

   ```text
   node dist/provision-app.js APPLICATION_UUID --plan
   node dist/provision-app.js APPLICATION_UUID --activate-first-party REVIEW_REFERENCE
   ```

6. On the private runner only, use the existing short-lived realm client-management `IAM_PROVISIONING_TOKEN` (runner restricted to its selected app) and protected database/internal-IAM configuration. Never add this token to the public service environment or browser. Activation requires a current matching approval and reviewer authority, fresh live DNS proof, and exact IAM client readback. An error leaves the registry inactive.
7. Refresh the console to observe registry status, then qualify the real consumer's login, entry and logout separately. An active registry row alone is not consumer acceptance.

If a request changes while its detail page is open, the server refuses a stale configuration hash. Reload and review the current revision. An identical repeated decision is idempotent; changing a decision for the same revision is refused. After a rejected or outdated review, the owner can re-verify its valid DNS proof to establish a current revision for a new independent decision. This preserves the earlier record. Removing the reviewer's role or suspending that person prevents activation on the old approval.

The existing private suspension command remains separate:

```text
node dist/suspend-app.js APPLICATION_UUID --suspend REFERENCE
```

It first records registry denial in one database transaction: suspended status, deletion of that client's participating-session receipts, an `application.suspended` application event and an operator audit row. The CLI has no authenticated browser person, so `suspended_by` and the audit actor are NULL, as for the other protected shell commands. It refuses `accesslobby-web` and `accesslobby-api`, like the console. It then attempts IAM disable and readback. If IAM was unavailable, retry with the same reference; the retry writes no duplicate history. A different reference for an already suspended application is refused. Reactivation is not provided. Existing peer sessions still follow the documented receipt, recheck and expiry policies.

## Acceptance and recovery

Record exact source/digests, timestamp and categorical PASS/FAIL/BLOCKED/NOT RUN for these checks:

- A current operator can use its allowed pages. A signed-out person, ordinary signed-in person, organization owner/admin and non-web peer client cannot enumerate operator data or submit review decisions.
- A `support_reader` can inspect data but cannot approve/reject. A reviewer cannot review its own application. Revoked/suspended authority is denied on a subsequent request, including from an already open detail page.
- Searches, cursor paging, empty/error states and private/no-store behavior work. No tokens, provider subjects, session IDs or credential values appear in pages or evidence.
- A stale or contradictory decision is refused. A correct decision produces one review and audit event; approval alone creates no IAM client and changes no app to active.
- The protected provisioner rejects absent/rejected/stale approval, inactive reviewer and missing fresh DNS; a controlled approved app activates only after exact IAM verification. Existing active consumers remain usable.
- Desktop/mobile navigation, keyboard use, confirmation behavior and PWA update/offline boundaries pass their applicable checks. Offline pages cannot grant administrative authority.

If authority was granted incorrectly, revoke the affected role through the protected CLI and repeat the denied-request check. Preserve the audit trail. Revoke both roles when applicable. A role revocation does not retract information already read, and application suspension is a separate action.

A deployment rollback must use recorded artifact pins and a compatible schema plan. Do not delete operator/review audit records or re-import an entire realm to roll back a UI change.

## Private Keycloak access and realm creation

Realm administration remains a separate IAM operator responsibility. Once a protected browser route is established and tested, a sufficiently privileged IAM operator selects the administrative realm context and uses **Create realm**; **Clients** manages a selected realm's technical app registrations. Ordinary realm administrators may lack permission to create another realm.

The current gateway intentionally blocks public administrative and master-realm paths. Establishing browser access needs a reviewed private endpoint/tunnel, actual hostname/proxy configuration, trusted TLS, valid administrative login, working console assets/redirects and explicit public-denial regression checks. This procedure is not supplied as an already verified tunnel or URL.

For AccessLobby app onboarding, continue using registry review and private provisioning even when Keycloak's console is reachable. Creating an IAM client manually cannot substitute for AccessLobby's person, ownership, application-entry or publisher review contracts. Creating another realm also requires explicit issuer/mapping and consumer migration decisions under [ADR 008](../adr/008-realm-boundaries-and-automation.md).

## Platform roles and sign-up (ADR 031)

Source only until a release containing migration 021 is installed. [ADR 031](../adr/031-platform-roles-and-registration-control.md) defines the roles, the permission matrix and the precedence rules. Nothing here was run against a live environment when it was written.

### Roles

`platform_owner` and `platform_admin` manage grants and sign-up only; they do not include the capability roles (`support_reader`, `application_reviewer`, `identity_operator`, `application_operator`). Grant those separately. Every role gives console read.

### Bootstrap the first owner and the administrators

1. Each future administrator creates their own account with their own email and password (or signs in from a connected app), verifies the email, signs in once and reads their AccessLobby ID on `/identity`. They send the ID to the owner through a trusted channel. Never search by email, match an email automatically, set or receive anyone's password.
2. On the protected runner, from the API artifact's working directory with the protected `DATABASE_URL`, grant the first owner:

   ```text
   node dist/manage-operator.js OWNER_PERSON_UUID grant platform_owner CHANGE_REFERENCE
   ```

3. The owner enrols a second factor ([privileged MFA](privileged-mfa.md)), signs in, opens `/admin/operators`, selects **Verify access** when asked and grants, for each administrator: `platform_admin`, then the capability roles that person needs (a full administrator usually also holds `identity_operator` and `application_operator`). Until step-up works on the realm, use the CLI for the same grants:

   ```text
   node dist/manage-operator.js ADMIN_PERSON_UUID grant platform_admin CHANGE_REFERENCE
   node dist/manage-operator.js ADMIN_PERSON_UUID grant identity_operator CHANGE_REFERENCE
   node dist/manage-operator.js ADMIN_PERSON_UUID grant application_operator CHANGE_REFERENCE
   ```

4. Each administrator signs in and confirms `/admin` loads, then enrols a second factor.
5. Check `/admin/audit` for one `operator.role.*.granted` event per grant.

Console rules: no self-change; only an owner grants or revokes `platform_admin` or `platform_owner` or changes an administrator's or owner's roles; the last active owner cannot be revoked (also refused by the CLI with `last_platform_owner`); every change needs native step-up.

Roles are changed on one person's page, `/admin/people/:id/roles` ([ROL-001](../handoff/decisions/ROL-001.md)). It shows the result before anything is saved. A grant can have a last day; the role stops at the end of that day (UTC) by itself, except the owner role, which never ends. `/admin/operators` lists ended roles under **Ended by date**. The CLI takes the last day as an optional final argument: `node dist/manage-operator.js PERSON_UUID grant support_reader CHANGE_REFERENCE 2027-01-31`. Granting again without a last day removes the end date. Before rolling the API back to a release without ROL-001, remove every role listed under **Ended by date**: the older release does not know end dates.

**Second operator ([ROL-002](../handoff/decisions/ROL-002.md)).** Giving the owner, administrator or identity operator role (or giving it for longer), removing an owner, and completing an account deletion need two operators. The first one's attempt waits under **Approvals** (`/admin/approvals`) for up to 7 days and changes nothing. The second opens it with **Review** and makes the same change, which completes it. The asker can withdraw it; another operator who could approve it can decline it. The rule is off while nobody else could approve. If the second operator cannot be reached, a change can still be made with the CLI, which does not ask for one.

### Review a change to an app in use

An app's owner can ask for a new address or entry rule ([CHG-001](../handoff/decisions/CHG-001.md)). The first console page counts the requests that are ready.

1. An `application_reviewer` who does not own or manage the app opens **App changes** (`/admin/changes`) and compares **Now** with **New**. The DNS record proves control of the domain, not who is behind it, so check that the new address belongs to the same business.
2. Enter a change reference and select **Approve change**, or open **Decline this request** and say why. The app's owner reads the reason.
3. A new entry rule starts at once. For a new address the owner then presses **Switch to the new address**, and the activation worker moves the app, normally within a minute. The worker must be **On** at `/admin/activations`.

If a switch does not finish, the app keeps its old address and the owner's page says why. "Sign-in settings differ" means somebody changed the client by hand in Keycloak: set its addresses back to what the register shows, then the owner switches again.

Decisions are in `/admin/audit` as `application.change_approved` and `application.change_declined`.

### Show or hide the directory for visitors

A platform owner, platform administrator or application operator opens `/admin/directory`, enters a change reference and selects **Hide from visitors** or **Show to everyone** (second sign-in step required). It takes effect on the next page load. Signed-in people can always read the directory, and the switch never lists an app: only its owner can. Each change is in `/admin/audit` as `operator.directory.closed` or `operator.directory.opened`.

### Suspend an organization, or lift the suspension

For an identity operator, with a fresh second step ([ORG-003](../handoff/decisions/ORG-003.md)). Only for a whole organization that breaks the rules. For one person use their record; for one app use its suspension page; to hide only the public page, take the listing down (below).

1. Open the organization under **Organizations**, compare its ID with the case, and choose **Suspend**.
2. Read who is affected: the number of members, apps and services. Choose the reason. Its owners and administrators will read it, except for "Legal request" and "Other".
3. Enter the case number as the reference, type the organization's name and confirm.
4. Look at **Its own apps keep running**. Suspend an app there only if the app itself is part of the problem: other companies may depend on it.
5. AccessLobby sends no message. If the owners should hear from us, write to the contacts on the organization's record.

To lift it, open the same page, enter a reference and choose **Lift suspension**. Everything works again as it was, except access whose end date passed meanwhile. A member of the organization cannot lift what a colleague decided. If the page says that someone decided meanwhile, read their decision before you try again.

### Take an organization's public listing or an app's pictures down

An organization's owner may list it in the directory without a review ([DIR-004](../handoff/decisions/DIR-004.md)), so a misleading one is taken down afterwards. A platform owner, platform administrator or application operator opens the organization's record under `/admin/organizations`, opens **Take the listing down** in the **Public directory** card, enters a change reference and selects **Take down** (second sign-in step required). It takes effect on the next page load. The owner sees that AccessLobby took it down and cannot list the organization again until an operator selects **Allow listing again**. Each decision is in `/admin/audit` as `operator.organization_listing.blocked` or `operator.organization_listing.allowed`.

An app's owner adds pictures without a review ([DIR-005](../handoff/decisions/DIR-005.md)). To take them down, open the app's record, then **App pictures**, enter a change reference and select **Take down** (second sign-in step required). The rest of the app's page stays. Copies in people's browsers can last five minutes. **Allow pictures again** shows them again while the app is listed.

### AI: health, spending and the switch

`/admin/ai` shows whether the description writer is working and, in plain words, what to do if it is not; what AI has spent this month; and each app's long description as waiting, being written, done or failed.

A platform owner, platform administrator or application operator can turn AI off, lower the monthly limit (1 to 20 US dollars; the ceiling of 20 is in the source, by owner decision) and select **Try again** for a failed text. All three need a second sign-in step. A text already being written is finished after AI is turned off.

The amount is an estimate from the provider's published prices. A request that broke off counts as $1.00, because the provider may have charged for it. The bill is in the Claude Console, where the same $20 limit must also be set. When a price or model changes, update `prices` in `apps/api/src/ai-spending.ts`; a model that is not listed counts at the highest price.

Changes are in `/admin/audit` as `operator.ai.enabled`, `operator.ai.disabled`, `operator.ai.limit_changed` and `application.description_retried`.

### Open or close sign-up

1. An owner or administrator opens `/admin/registration`, enters a change reference and selects **Open sign-up** or **Close sign-up** (step-up required). The sign-in gateway and the home page follow the saved choice within a few seconds; existing accounts are not affected. If the gateway cannot reach the API, new accounts are refused and sign-in continues.
2. `PUBLIC_REGISTRATION_ENABLED` is the deployment's upper limit. It must be `true`, with `IAM_VERIFY_EMAIL=true` (ADR 028), for the console to be able to open sign-up. With `false`, sign-up stays closed whatever is saved. The API reads the same variable, so the gateway and `/accesslobby/sign-up` answer 403 for every app while it is `false`. Set it once for the deployment: `iam-config`, `api` and `web` all take it.
3. Optional second lock: to close sign-up inside Keycloak as well, use the protected apply step below. Reopening in the console then also needs this step or a new deployment. On the protected runner, with the protected `DATABASE_URL`, `IAM_INTERNAL_URL` and the deployment's `PUBLIC_REGISTRATION_ENABLED`, pipe a short-lived realm token with `view-realm` and `manage-realm` (issued and removed by the existing protected procedure) to:

   ```text
   node dist/apply-registration.js --check --token-stdin
   node dist/apply-registration.js --apply --token-stdin
   ```

   `--check` changes nothing; exit code 3 means the realm differs from the saved choice. `--apply` refuses to open sign-up while the realm does not require a verified email (`registration_requires_verified_email`, ADR 028), writes only `registrationAllowed`, reads it back and records the application.
4. Record the source, the command outcome and a fresh sign-up attempt (refused when closed, verification email when open) as acceptance evidence.
