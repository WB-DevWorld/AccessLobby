# Optional two-step sign-in and passkeys

Owner decision, 12 December 2026: two-step sign-in and passkeys are available **only to people who want them**. Nobody is required to set either up. Password sign-in stays available to everyone. Operator MFA (`OPERATOR_MFA_REQUIRED` and the [privileged MFA package](privileged-mfa.md)) is a separate policy and is unchanged by this feature.

This runbook covers what the source configures, how a person uses it, how an operator recovers a lost second step, and how to roll the sign-in flow back. A source merge deploys nothing. Staging and production need their own evidence.

## What the realm gets

| Piece | Source | Behaviour |
| --- | --- | --- |
| Owned browser flow `accesslobby-browser` | [realm template](../../infra/keycloak/realm.template.json) for new realms; [reconciler](../../infra/keycloak/reconcile-realm.sh) for existing ones | Cookie, then username and password (with passkey sign-in on the same form), then a **conditional** second step. |
| Second step `accesslobby-browser-second-step` | same | Runs only when the person has configured one (Condition - user configured) **and** did not sign in with a passkey (Condition - credential, config `accesslobby-passkey-skips-second-step`). Authenticator app, security key and recovery code are alternatives. |
| Passkeys | realm WebAuthn passwordless policy | Enabled with conditional (autofill) mediation and a *Sign in with a passkey* button. User verification and a discoverable credential are required. RP ID: the issuer host from `IAM_PUBLIC_ORIGIN`; empty means the engine uses its configured host name. |
| Authenticator app | realm OTP policy | TOTP, HmacSHA1, 6 digits, 30 seconds, look-ahead 1, codes not reusable. |
| Required actions | reconciler | `CONFIGURE_TOTP`, `UPDATE_PASSWORD`, `webauthn-register`, `webauthn-register-passwordless`, `CONFIGURE_RECOVERY_AUTHN_CODES` and `delete_credential` enabled and **not** default actions. The template omits `requiredActions` on purpose: a partial list would drop the engine's other defaults on import. |

The engine's built-in `browser` flow is never edited. Keycloak does not migrate it for existing realms (26.3 upgrade notes), so its shape depends on when the realm was created. The owned flow also has no identity-provider redirector or organization step ([ADR 021](../adr/021-own-authentication-policy.md)).

Keycloak 26.8.2 behaviour this relies on was checked against the 26.8.2 source and documentation: passkeys are supported since 26.4 and enabled by default as a feature; recovery codes are supported since 26.3; `Condition - credential` exists since 26.4; `delete_credential` is an application-initiated action that takes the credential identifier (`kc_action=delete_credential:ID`); `kc_action_status` and `kc_action` are returned on the callback.

## Reconciliation on every deploy

`iam-config` runs the reconciler before the gateway, API and web start. It:

1. refuses before any write if identity providers or external user storage exist (ADR 021), or if the realm's browser binding is neither `browser` nor `accesslobby-browser` (someone else's reviewed choice);
2. sets the realm, OTP and WebAuthn policy values;
3. enables the six required actions as non-default, registering any an older realm lacks;
4. creates the owned flow when missing, deletes and rebuilds an **unbound** owned flow left by an interrupted run, and **refuses** when the **bound** owned flow differs from the reviewed shape (it is never rewritten during a deploy);
5. binds `accesslobby-browser`, reads everything back and rechecks the ADR 021 inventories.

A converged realm sees only the existing realm settings write on each rerun. Inputs: `IAM_PUBLIC_ORIGIN` (Dokploy and production Compose pass the issuer origin; only `https://host[:port]` or `http://localhost` is accepted) and `IAM_OPTIONAL_SIGN_IN_METHODS` (`true` by default).

All its admin commands run in one Java process, started from a small helper in the image ([DEL-005](../handoff/decisions/DEL-005.md)). If the log says *The shared admin session stopped*, the job went on with one Java start per command: the result is the same, but the install keeps sign-in away longer. Find out why before the next release.

If reconciliation refuses with *differs from the reviewed shape*, inspect the flow privately (requirements, order and the passkey condition config) and restore it, or roll back as below. Do not delete a bound flow.

## When operator MFA is on

With `OPERATOR_MFA_REQUIRED=true` ([MFA-001](../handoff/DECISIONS_LOG.md#mfa-001)) the website signs in through its own flow with the same steps. One thing changes for everyone who has a second step: adding another or removing one on `/security` asks for an existing one first (authenticator code, security key, passkey or recovery code). Someone with only a passkey is asked for the passkey. `IAM_OPTIONAL_SIGN_IN_METHODS=false` does not affect the website while operator MFA is on; switch both off to return it to the built-in flow.

## Rollback

Set `IAM_OPTIONAL_SIGN_IN_METHODS=false` for `iam-config` and redeploy. The reconciler rebinds the engine's built-in `browser` flow and turns passkey sign-in off. It keeps the owned flow for review and does not delete anyone's credentials. In older realms the built-in flow still has its own conditional authenticator-app step, so people who set up an app keep being asked for a code. Passkey-only sign-in stops; those people use their password. The AccessLobby security page hides passkeys automatically, because the engine's account API stops offering that type.

**Before rolling back, check who has only a security key or only recovery codes as their second step.** The built-in flow asks only for an authenticator-app code, so those people cannot finish signing in after a rollback. Have them add an authenticator app first, or remove that credential for them privately with an operator check, then roll back.

Re-enable by setting the variable back to `true` (or removing it) and redeploying.

## How a person uses it

The AccessLobby **Security** page (`/security`) shows *Sign-in methods*: password, two-step sign-in (authenticator apps and any security keys), passkeys and, once a second step exists, recovery codes. Status is read from the engine's account API (`GET /realms/{realm}/account/credentials`) with the person's **own** access token. No administrator credential is used and only identifiers, the person's own labels, dates and remaining recovery codes are kept. If the read fails, the page says status is unknown and shows only *Change password*.

Each button is a document link to `/auth/login?action=…`. The route accepts a finite list of actions, requires a current web session, seals the session's subject into the one-time flow cookie and starts the matching `kc_action`. Removal also checks that the credential appears in the person's own list. The callback returns to `/security` with the engine's reported result. If the engine page was completed as a **different** person, the callback keeps the existing web session and shows a warning instead of installing the other person's session. The engine asks for the password again when the sign-in is older than its action limit (five minutes by default). Removal shows the engine's confirmation page.

These pages are served by the engine with the AccessLobby theme, so the web content-security policy and form-action allowlist are not involved. The AccessLobby page itself uses links only, with no inline script or style.

## Lost second step: operator recovery

This is about a lost second step. For a lost email address, use [account recovery](account-recovery.md). There is no self-service reset without a passkey or recovery code yet. A person who lost their authenticator app can:

1. sign in with a passkey (it skips the second step) or a recovery code, then remove the lost app on `/security`; or
2. ask the administrator who invited them.

For case 2 an operator with private IAM console access ([private IAM console](private-iam-console.md)):

1. **Verify the person through an existing independent channel** before any change, as for any account recovery. A recovery key, or an email address changed through [account recovery](account-recovery.md), is not proof for this step. Never accept codes, passwords or sign-in links over chat or email, and never search or link accounts by email alone.
2. Find the person by their existing durable mapping. In the IAM console open *Users* → the person → *Credentials*.
3. Delete only the lost **OTP** credential (*Authenticator app*). Also delete *Recovery codes* if the person no longer has them, because recovery codes alone still trigger the second step. Leave the password and passkeys unless the person asks.
4. If theft is suspected, end the person's IAM sessions (*Sessions* → *Sign out*) and coordinate the AccessLobby person cutoff as in [privileged MFA](privileged-mfa.md#enrollment-and-lost-factor-recovery).
5. Record the reference, time, operator and outcome privately. Tell the person they can set up a new app on `/security`.

Equivalent native CLI from the protected route, with read before write:

```sh
kcadm.sh get users/PERSON_IAM_ID/credentials -r accesslobby-first-party --fields id,type,userLabel,createdDate
kcadm.sh delete users/PERSON_IAM_ID/credentials/OTP_CREDENTIAL_ID -r accesslobby-first-party
```

Platform operators under `OPERATOR_MFA_REQUIRED` use the separate, audited `recover` procedure in [privileged MFA](privileged-mfa.md), not this one.

**Proposed follow-up:** self-service recovery via a reviewed process (for example a verified-email reset of the second step), plus prompting people to save recovery codes when they add an app (the engine's `CONFIGURE_TOTP` *Add recovery codes* option). Neither is configured by this change.

## Privileged MFA interplay

The [privileged MFA helper](privileged-mfa.md) copies the **effective** browser flow into a per-client step-up wrapper when it is applied. If it was applied before this change, `accesslobby-web` keeps that older copy until the helper is planned and applied again. Inside it, passkey sign-in still works because it comes from the realm policy and the login form, but a passkey sign-in may still be followed by the older copy's code step, and only authenticator apps are asked for. Re-plan the helper after this flow is deployed so that LoA1 copies `accesslobby-browser`. Its LoA2 step (`acr_values=2`) is unchanged.

## Evidence

| Check | Scope |
| --- | --- |
| `python3 -m unittest discover -s infra/scripts -p 'test_optional_sign_in_methods.py'` | Reconciler against a stateful stand-in of the admin CLI: new and imported realms, reruns, drift, interrupted runs, other bindings, required actions, readback failures, rollback and RP ID. |
| `node --test`/`pnpm --filter @accesslobby/web test` (`sign-in-methods.test.ts`) | Action list, route and callback custody, account-API parsing and the security section. |
| CI `iam-smoke`: *Converge an older realm …* | Real 26.8.2 image: built-in flow → owned flow, rerun without flow writes, rollback. |
| CI `iam-smoke`: [`iam-sign-in-methods-smoke.mjs`](../../infra/scripts/iam-sign-in-methods-smoke.mjs) | Real engine pages and tokens: password-only sign-in, authenticator app via `kc_action`, code asked and wrong code refused, passkey via a Chromium virtual authenticator skipping the code, recovery codes, `delete_credential` scoped to the signed-in person, themed pages. |
| CI `verify`: round-14 account browser smoke | Production web build with a synthetic issuer: section, links and the `kc_action` round trip. |

None of these is staging, user acceptance or production evidence.
