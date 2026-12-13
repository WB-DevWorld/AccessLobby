# ADR 031 — Platform roles, permissions and the sign-up switch

Status: **Proposed, first step implemented — 12 December 2026.** Written against main `5ca40cb`. Builds on ADR 006, 007, 008, 015, 016, 017, 020, 021, 024, 025 and 026, and on the verified-email rule in ADR 028 ([PR #165](https://github.com/WB-DevWorld/AccessLobby/pull/165), merged at `c4b26d6` while this record was in review; main was merged into this branch). ADR 028 and 029 came from that PR and ADR 030 from PR #170 (app logos), so this record takes 031. Relates to issue #10.

## Owner requests

On 12 December 2026 the owner wrote:

> "OPEN TO EVERYONE but the admin can turn on and turn off registration"

> "CREATE 3 MORE ADMIN ACCOUNTS.. ALSO REFINE ALL THE ROLES, PERMISSIONS, ETC THAT ACCESSLOBBY USERS CAN BE GRANTED BY THE ADMIN... REMEMBER THAT SOME USERS WILL BE COMING FROM VARIOUS APPS AND WILL NOT BE DIRECTLY APPROVED OR CONTROLLED BY THE ACCESSLOBBY ADMINS AT THE POINT OF ACCOUNT CREATION"

## In plain English

- **Anyone can create an account** when sign-up is open, and an administrator can open or close sign-up from the operator console.
- **A new account is only a personal account.** Whether it was made on the AccessLobby sign-up page or the first time someone signed in from a connected app, it gets no operator role, no organisation role and no access to an app that needs a grant. Nobody approves accounts at creation; administrators act afterwards.
- **Administrators are people with roles.** An admin is an ordinary AccessLobby person who has been given one or more platform roles. Roles can be given and taken away from the console, and every change is recorded.
- **There are three kinds of authority, kept apart:** platform roles (this record), organisation roles (owner, admin, member, run by each organisation) and app grants (run by each app's owner). None implies another.

## 1. What exists (verified in source, 12 December 2026)

| Where | Fact |
| --- | --- |
| `009_platform_operators.sql`, `011_person_controls.sql` | `platform_operator_roles` with four roles: `support_reader`, `application_reviewer`, `identity_operator`, `application_operator`. Each grant has a reference, version and revocation. |
| `operators.ts` | Any current role gives console read. `review`, `people` and `activate` each need their own role. |
| `manage-operator.ts` | The only way to grant roles before this record: a protected CLI with database access. |
| `main.ts` `withOperatorPerson`, `operator-assurance.ts` | Every operator route checks the first-party bearer, the live person and session, and the database grant. Step-up (`acr` 2) is enforced for all operator routes only when `OPERATOR_MFA_REQUIRED=true`; deployment files default it to `false`. |
| `application-reviews.ts` | A reviewer cannot review an application they own. Activation needs a current approval from a still-current reviewer. |
| `person-controls.ts` | People holding any operator role cannot be suspended from the console. |
| `identity.ts` | The first verified sign-in from any admitted client creates a person (just-in-time) with status `active`. No approval step. |
| `applications.ts`, `application-grants.ts` | App admission is `authenticated_open` or `grant_required`, set per app; grants are given by the app owner. |
| `reconcile-realm.sh` (iam-config) | Writes Keycloak `registrationAllowed` from `PUBLIC_REGISTRATION_ENABLED` at every deployment. The web home page shows "Create account" from the same variable. |

## 2. Three kinds of authority

| Kind | Who grants it | Where it is stored | What it controls |
| --- | --- | --- | --- |
| **Platform role** | A platform owner or administrator, or the protected CLI | `platform_operator_roles` | The operator console and platform-wide actions |
| **Organisation role** (owner, admin, member) | The organisation's own owners and admins (ADR 006, 007) | `organization_memberships` | That organisation only; projected to apps that ask |
| **App grant** | The app's owner, for `grant_required` apps (ADR 008) | `application_grants` | Entry to that one app |
| **App staff role** | The app itself (ADR 024 section 3) | The app's database | Everything inside the app |

No row in one column confers anything in another. Being an organisation owner, an app owner, the first person to register, or holding an IAM realm role never confers a platform role.

## 3. Platform roles

Existing roles keep their meaning. Two governance roles are added now; three more are proposed.

| Role | Status | Purpose |
| --- | --- | --- |
| `platform_owner` | **Added (migration 021)** | Super-administrator for governance: grants and revokes every role, including administrator and owner. At least one active owner must always exist. |
| `platform_admin` | **Added (migration 021)** | Day-to-day administrator for governance: grants and revokes the capability roles below for ordinary people, opens and closes sign-up. |
| `support_reader` | Existing | Read-only console: directories, person and app detail, history, CSV export. |
| `application_reviewer` | Existing | Records the independent review of an application. |
| `identity_operator` | Existing | Suspends and reinstates people, ends their recorded app sessions. Proposed: organisation suspension (ADR 024 phase 1). |
| `application_operator` | Existing | Queues and retries private activation, suspends apps, sets launch links. |
| `security_auditor` | Proposed | History and CSV export only, without person or app detail. Today `support_reader` covers this. |
| `case_reviewer` | Proposed in ADR 024 | Reads moderation cases and records findings. |
| `settings_editor` | Proposed | Legal links and other public text settings, if the owner wants them separate from administrators. Until decided, governance roles hold this. |

**Governance roles do not include the capability roles.** An administrator who should also suspend people holds `platform_admin` **and** `identity_operator`. This keeps every powerful action tied to an explicit, separately revocable grant and leaves the existing role checks (`person-controls.ts`, `activation-jobs.ts`, `application-reviews.ts`, `application-suspension.ts`, `application-launch.ts`) unchanged. Every role gives console read.

### Suggested bundles

| Person | Grants |
| --- | --- |
| Owner (the person who runs AccessLobby) | `platform_owner`, plus any capability roles they want to use themselves |
| Full administrator (the "3 more admin accounts") | `platform_admin`, `identity_operator`, `application_operator` |
| App reviewer | `application_reviewer` (never on someone who also requests the same activation) |
| Support or moderation | `support_reader`, or `identity_operator` to act |
| Auditor | `support_reader` (later `security_auditor`) |

## 4. Permission matrix

Y = allowed, — = refused, Y¹ = with the conditions in section 5, Y² = added by [ADR 033](033-app-sign-up-open-or-closed.md) on the owner's choice of 13 December 2026, for AccessLobby and every app. "Step-up" means a fresh native second factor (`acr` 2).

| Action | owner | admin | reviewer | identity op. | application op. | support reader | Step-up | Built |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Open console, directories, person/app/org detail | Y | Y | Y | Y | Y | Y | When `OPERATOR_MFA_REQUIRED` | Yes |
| Operator history and CSV export | Y | Y | Y | Y | Y | Y | When `OPERATOR_MFA_REQUIRED` | Yes |
| View a person's recorded sessions | Y | Y | Y | Y | Y | Y | When `OPERATOR_MFA_REQUIRED` | Yes |
| End a person's recorded app session | — | — | — | Y | — | — | When `OPERATOR_MFA_REQUIRED` | Yes |
| Suspend or reinstate a person | — | — | — | Y¹ | — | — | When `OPERATOR_MFA_REQUIRED` | Yes |
| Record application review | — | — | Y¹ | — | — | — | When `OPERATOR_MFA_REQUIRED` | Yes |
| Queue or retry activation; suspend an app; launch links | — | — | — | — | Y | — | When `OPERATOR_MFA_REQUIRED` | Yes |
| Grant/revoke capability roles | Y¹ | Y¹ | — | — | — | — | **Always** | **Yes (this PR)** |
| Grant/revoke `platform_admin` or `platform_owner` | Y¹ | — | — | — | — | — | **Always** | **Yes (this PR)** |
| Open or close sign-up | Y | Y | — | — | Y² | — | **Always** | **Yes (this PR), applied by protected step** |
| Suspend or reinstate an organisation (ADR 024) | — | — | — | Y¹ | — | — | Always | No |
| Change app designation (ADR 026) | — | — | — | — | Y¹ | — | Always | No |
| Edit legal links and public settings | Y | Y | — | — | — | — | Always | No (other PR) |
| App grants for a `grant_required` app | — (app owner only) | — | — | — | — | — | — | Yes (owner flow) |

## 5. Separation of duties

1. **No self-change.** Nobody can grant, revoke or change their own roles from the console (`self_role_change_forbidden`), or change their own person status (existing).
2. **Owner-only escalation.** Only a `platform_owner` grants or revokes `platform_admin` and `platform_owner`, and only an owner changes any role of a person who holds a governance role. An administrator cannot strip another administrator (`platform_owner_required`).
3. **Last owner.** Revoking `platform_owner` is refused when no other *active* owner would remain (`last_platform_owner`), in the console and the CLI. Owner revocations lock every owner grant, so two concurrent revocations cannot both pass. Operator-role holders cannot be suspended from the console (existing), so the last owner cannot be suspended there either.
4. **Independent review.** A reviewer cannot review their own application; activation needs a current independent approval (ADR 015, 016). Unchanged.
5. **Two-person rules.** Only where already required or proposed: operator closure of an account and organisation ownership changes (ADR 024 decision 11, 13). This record adds none. Recommended later: a second owner approves a new `platform_owner` grant (decision 3).
6. **Step-up.** Governance actions always need native `acr` 2 from the browser, even where `OPERATOR_MFA_REQUIRED` is still `false`, because a stolen first-factor session must not create new administrators. Before the privileged MFA flow ([runbook](../runbooks/privileged-mfa.md)) is applied to a realm, the console cannot grant roles or change sign-up there; the protected CLI remains the path. Production should also set `OPERATOR_MFA_REQUIRED=true`.
7. **Audit.** Every change writes `operator_audit_events` in the same transaction, with the actor (null for the protected CLI), action, target and reference. History is append-only (migration 018).

## 6. People who sign up, and people who arrive from apps

| Path | What happens at creation | What they get by default |
| --- | --- | --- |
| Sign-up on AccessLobby (when open) | Keycloak creates the credential; email must be verified (ADR 028). The first verified call to `/v1/me` creates the AccessLobby person (`identity.ts`). | A personal account. No platform role, no organisation role, no app grants. |
| First sign-in from a connected app | The app sends the person to AccessLobby sign-in, which offers sign-up when open. The same just-in-time person creation happens. AccessLobby administrators do not approve it. | The same personal account. Entry to the app that sent them follows that app's admission: `authenticated_open` admits any active person; `grant_required` needs a grant from the app owner. The app maps the person to its own local account and decides local permissions (ADR 004, 024). |
| Invitation to an organisation | The person signs in or signs up first, then accepts (ADR 006). | Membership with the invited organisation role only. |

When sign-up is **closed**, the sign-in gateway (or Keycloak, when the deployment forbids sign-up) refuses new credentials, so neither path can create a new person; existing people still sign in. Closing sign-up does not affect existing accounts, sessions or grants.

Administrators act **after** creation: grant platform roles (sections 3–5), suspend or reinstate a person (`identity_operator`), and, under ADR 024, review referrals from apps. An app cannot give anyone a platform role, and a platform role gives nothing inside an app.

## 7. The sign-up switch

### What is built now

- `platform_registration_setting` (migration 021) holds the operator's saved choice: on or off, a version, a reference, who saved it, and which version was last applied to the IAM realm.
- `GET/POST /v1/admin/registration`: owners and administrators save a choice with an expected version (stale pages get 409), a reference and step-up. Each save writes `operator.registration.opened` or `operator.registration.closed`.
- `/admin/registration` shows whether sign-up is open now, the saved choice and whether the deployment allows sign-up.
- `node dist/apply-registration.js --check|--apply --token-stdin`, run on the protected runner with a short-lived realm-management token on stdin, the same pattern as the activation worker. It reads the realm, refuses to open sign-up while the realm does not require a verified email (ADR 028), writes only `registrationAllowed`, reads it back, records the applied version and writes `operator.registration.applied`. `--check` changes nothing and exits 3 on drift. It also reports whether `PUBLIC_REGISTRATION_ENABLED` matches the saved choice.

### Why the console does not change Keycloak directly

IAM administration credentials never enter the public API or web configuration (ADR 015, privileged MFA runbook). A browser click therefore saves the decision, and the gateway in front of Keycloak enforces it.

### How a saved choice takes effect (12 December 2026 follow-up)

Keycloak creates a password account only through `protocol/openid-connect/registrations` and `login-actions/registration`. The public IAM gateway asks the API (`GET /v1/public/registration`) before passing either path on. Only a success passes. A closed setting, an error or an unreachable API gives a short "New accounts are not open right now" page. Ordinary sign-in never depends on the check. Other spellings of the two paths return 404. The API keeps the answer for two seconds.

The gateway reaches the API over a separate internal network, `registration-gate`, which neither database joins. No IAM credential is involved, so the ADR 015 boundary is unchanged. `infra/scripts/registration_gate_smoke.py` runs the real gateway image through the open, closed, failing and missing API cases in CI.

### Precedence

1. `PUBLIC_REGISTRATION_ENABLED` is the deployment's upper limit: iam-config applies it to the realm, and `false` keeps sign-up closed whatever is saved.
2. Within that limit, the operator's saved choice decides, at the gateway and on the home page, and it survives deployments. With no saved choice, sign-up is open when the deployment allows it.
3. `apply-registration` stays available as an optional second lock inside the realm. After it closes the realm, reopening also needs that step or a deployment; the console says so.

### Known limits

- Keycloak's own sign-in page still shows its **Register** link while the console has sign-up closed. Following it leads to the closed page. A `prompt=create` request can show the form, but submitting it is refused.
- The check covers the public gateway. The private administration route can still create people, as before.

## 8. Bootstrap and the "3 more admin accounts"

Accounts are not created by AccessLobby administrators: each future administrator signs up (or is invited) with their own email, verifies it and sets their own password. Nobody else sets or sees it. Then:

1. Each person signs in once, opens the identity page (`/identity`), and sends their AccessLobby ID to the owner through a trusted channel.
2. The **first owner** is granted by the protected CLI only: `node dist/manage-operator.js PERSON_ID grant platform_owner REFERENCE`.
3. The owner enrols the second factor (privileged MFA runbook), signs in to `/admin/operators` with step-up and grants `platform_admin` plus the chosen capability roles to each of the three people. The CLI can do the same where step-up is not yet available.
4. Each administrator enrols their own second factor before using governance actions.

The [operator console runbook](../runbooks/operator-console.md#platform-roles-and-sign-up-adr-031) has the exact commands.

## 9. Decisions

| # | Decision | Recommendation | Default until decided |
| --- | --- | --- | --- |
| 1 | Role model | Accept sections 2–5 | Implemented as written |
| 2 | One-click runtime sign-up change | Built as a gateway check; no realm-management credential needed (section 7) | The gateway check |
| 3 | Second owner approval for new owners | Yes, once there are two owners | One owner suffices |
| 4 | `security_auditor` role | Add when an auditor who must not see person detail exists | `support_reader` |
| 5 | Settings role for legal links | Governance roles hold it | Governance roles |
| 6 | Turn on `OPERATOR_MFA_REQUIRED` in production | Yes, after enrolment | Off; governance actions still need step-up |

## 10. Consequences

- Migration 021 is additive: a wider role check and one new table. Rollback is the previous API image; the extra roles then give console read only and the setting is ignored.
- PR #170 took migration 020 first, so this record's migration is 021, and every migration-count fixture moved to 19. Another branch adding a migration must renumber if it merges second.
- No IAM credential was added to the API or web. No realm, deployment file or live environment was changed.
