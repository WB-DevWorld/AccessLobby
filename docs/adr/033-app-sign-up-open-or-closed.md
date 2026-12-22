# ADR 033 — Opening and closing sign-up per app

Status: **Accepted by the owner, implemented — 13 December 2026.** Written against main `6a7b837`. Builds on ADR 008 (app admission), ADR 026 (ecosystem and external apps) and ADR 031 (platform roles and the AccessLobby sign-up switch). Migration `025_application_signup.sql`; `023` is left for the connected-apps change (PR 197). Relates to issue #10.

## Owner request

On 13 December 2026 the owner wrote:

> "Each app's admin should be able to open and close signups for their app... Accesslobby admin and operator should be able to close and open signups for itself and also for all apps... the default for all is open... though we have closed it for now till launch"

Asked which operators, the owner chose (decision card, 19:00 UTC): **platform owners, platform admins and application operators**. Identity operators, reviewers and support readers cannot change sign-up.

## In plain English

- Every app has its own sign-up switch, **open by default**.
- **Open:** anyone can create an AccessLobby account from the app's sign-in and join the app (subject to its entry policy).
- **Closed:** nobody new joins that app. AccessLobby will not create a new account started from it, and people who have never entered it are refused. **Existing members keep signing in.** On a grant-required app the grant decides instead: people with a current grant can still enter, even for the first time, and a member whose grant ended cannot.
- The **app owner** switches it on `/apps/manage/<id>`. **Platform owners, admins and application operators** switch it for any app in the operator console, with a fresh second sign-in step and a change reference.
- AccessLobby's own sign-up stays the platform switch from ADR 031 (`/admin/registration`), which the same three roles now change. Closing it stops every new AccessLobby account, which no app setting overrides.

## Sign-up is not admission

| Setting | Question it answers | Values |
| --- | --- | --- |
| Visibility (ADR 008) | Who sees the app listed? | `discoverable`, `hidden` |
| Admission (ADR 008) | Who may enter? | `authenticated_open`, `grant_required` |
| **Sign-up (this record)** | **Can new people join?** | **open, closed** |

They combine, and every screen must describe the combination, not the switch alone (22 December 2026: `effectiveSignup` takes the app's status, entry policy, sign-up switch and the AccessLobby switch; the confirmation shows the same words as the result). A `grant_required` app with closed sign-up still admits a person with a current grant (the owner's own invitation) but refuses new accounts started from its sign-in. An `authenticated_open` app with closed sign-up admits members only.

## Design

1. **Setting.** `applications.signup_open` (default `true`) with its own `signup_version` for stale-page protection, who changed it, whether as `owner` or `operator`, when and with which reference. It is not part of the administration version or the reviewed configuration, so changing it never invalidates review or activation.
2. **Members.** `application_members(application_id, person_id, first_entered_at)`: written on the first admitted `GET /v1/application-entry` or peer-session receipt check. The migration backfills everyone with a recorded app session or an entry grant, and the connected-apps record (migration 023) when present. Membership grants nothing while sign-up is open.
3. **Enforcement at entry.** `ApplicationStore.entry` reads `signup_open` with the app row `FOR SHARE`. A person who is not a member is refused with `403 application_signup_closed` when sign-up is closed, unless the app is `grant_required` and the grant check passed. A change takes the app row `FOR UPDATE`, so no member is added after a close commits.
4. **Enforcement at account creation.** The sign-in gateway already asks `GET /v1/public/registration` before Keycloak's two account-creation paths (ADR 031). It now adds the `client_id` from the original request line (only `[a-z0-9_-]{1,80}`; anything else is not passed). The API refuses when the AccessLobby switch is closed or that app's sign-up is closed. An unknown client leaves the AccessLobby switch to decide. The API also gets the deployment's `PUBLIC_REGISTRATION_ENABLED` (the same value `iam-config` writes to the realm's `registrationAllowed`); when it is `false` the answer is 403 before any switch is read (amended 14 December 2026: production answered 204 while the realm was closed). Answers are cached for two seconds and the cache entry is dropped after each change commits.
5. **App list.** `GET /v1/applications/visible` marks an app `signupClosed: true` with `admitted: false` for a person who is neither a member nor a grant holder, so the card says it is not taking new members instead of offering a launch link. It also returns `membersOnly: true` when a person can enter a closed open-to-signed-in app because they entered before, and `grantEnded: 'expired' | 'revoked'` when a grant-required app refuses a person who once had a grant (added 22 December 2026). For a grant-required app the card always talks about the grant, because a current grant admits even when sign-up is closed.
6. **Audit.** Every change writes `application.signup_opened` or `application.signup_closed` to `application_events` (the app's own history, which the owner sees). Operator changes also write `operator_audit_events` with the reference, target type `application`.
7. **AccessLobby itself.** `accesslobby-web` and `accesslobby-api` refuse the per-app switch (`protected_application`); their sign-up is the platform switch.

8. **Register link.** The login page loads `js/accesslobby-signup.js` (content-hashed address) only when the realm allows registration, with the validated Keycloak `client.clientId` in a data attribute, never the URL. The script asks the gateway's public, same-origin `GET /accesslobby/sign-up?client_id=` (the same API answer, client ID alphabet only, GET only, 60 a minute per visitor). On an explicit 403 it replaces the link with "New accounts are not open here right now". Any other answer or a failure keeps the link.

## API

| Route | Who | Notes |
| --- | --- | --- |
| `GET /v1/applications/:id/signup` | App owner | Setting, members count, AccessLobby switch |
| `POST /v1/applications/:id/signup` | App owner | `{ open, expectedVersion }`, optional `reference` |
| `GET /v1/admin/application-signups?after=` | Any operator role | 50 per page, not cancelled apps |
| `GET /v1/admin/applications/:id/signup` | Any operator role | `canChange` for the three sign-up roles |
| `POST /v1/admin/applications/:id/signup` | Owner, admin, application operator | `{ open, expectedVersion, reference }`, step-up always |
| `GET /v1/public/registration?client_id=` | Sign-in gateway | 204 open, 403 closed (deployment limit, AccessLobby switch or app switch), 503 unknown |
| `GET /accesslobby/sign-up?client_id=` (IAM host) | Sign-in page script | Same answer through the gateway |

Errors: `invalid_signup_change` (400), `stale_signup_change` (409), `application_signup_unavailable` (409, cancelled request), `protected_application` (403), `operator_step_up_required` (403), `application_signup_closed` (403 at app entry).

## Precedence

1. `PUBLIC_REGISTRATION_ENABLED=false` (deployment upper limit, ADR 031) closes AccessLobby sign-up whatever is saved. The pages show that as "Closed for everyone".
2. The AccessLobby switch closes new AccessLobby accounts for every app.
3. Each app's switch closes that app to new members, including people who already have an AccessLobby account.

So with AccessLobby sign-up closed (production until launch, 13 December 2026) an open app still takes people who already have an AccessLobby account.

## Known limits

- Keycloak's sign-in page hides its **Register** link when sign-up is closed for the app or for AccessLobby (section 8). Without JavaScript, or when the check cannot be answered, the link stays and leads to the closed page (as in ADR 031).
- An app that never calls `/v1/application-entry` or the peer-session receipt is not stopped at entry; only new account creation through it is. Peers should check entry at sign-in (integration contract).
- People who used an app before this change without a recorded session or grant are not backfilled as members. With sign-up open (the default) nothing changes for them; if an owner closes sign-up straight away, such a person would need a grant or a reopen.
- Closing sign-up does not end anyone's sessions or remove members.

## Consequences

- Migration 025 is additive: six nullable or defaulted columns and one table. Rollback is the previous API image; the columns are then ignored and every app behaves as open.
- `manageRegistration` in `/v1/admin/access` is now true for application operators too. The ADR 031 permission matrix row "Open or close sign-up" now includes application operators.
- No IAM credential, realm, deployment file or live environment was changed.
