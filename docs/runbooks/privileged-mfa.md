# Privileged native MFA and independent recovery preparation

R4.04 is not accepted by source, a role marker, a required action, a visible QR code or a configured engine capability. This package is preparation for the next reviewed release. Actual Keycloak 26.8.2 CI, exact-artifact private deployment, human enrollment and independent production recovery remain separate gates. It changes no live realm, current owner, accepted WordPress identity/session, selected image, database migration or application API.

The intended application boundary is **both** a current database operator grant and an issuer-verified access token carrying the native, qualified `acr:"2"`. An IAM marker role is not authority or assurance. Neither a browser-supplied value, an ID token pasted to the API, a newly issued `iat`, `CONFIGURE_TOTP`, nor a hardcoded claim mapper is proof of a second factor. Root owns the application assurance/role policy and any migration; this helper creates none.

## Platform operators: switched on with one variable

Since [MFA-001](../handoff/DECISIONS_LOG.md#mfa-001) the `accesslobby-web` client no longer needs the private helper below. Set `OPERATOR_MFA_REQUIRED=true` for the deployment and redeploy: `iam-config` builds and binds the `accesslobby-step-up` flow before the API starts to require it, and prints `operator_mfa=true`. Do not also apply the helper's `platform` profile: the reconciler refuses a binding it does not own. The helper stays for the IAM console (`iam-console`) and for recovering one person.

What an operator sees: **Verify operator access**, then any second step they have: an authenticator app, a security key, a passkey or a recovery code. They may keep several of each and use any one. On the first visit without one, the console shows **Set up a second sign-in step** with the choices; a new key or passkey returns to the same console page, which then asks for it. If the website cannot read the person's methods it shows the plain request, and the engine offers the authenticator setup to someone with none. Each operator should add a second method or create recovery codes on `/security` straight afterwards. Console access lasts as long as the access token; the next request after that asks again.

Switch off: set `false` and redeploy. A lost authenticator without recovery codes needs the recovery steps in this runbook or [the operator steps for optional methods](optional-sign-in-methods.md#lost-second-step-operator-recovery).

Proof: `infra/scripts/test_operator_step_up.py` and, on the real engine in CI, `infra/scripts/iam-operator-step-up-smoke.mjs`.

## Exact engine-native preparation

The helper accepts only the `accesslobby-web` client in `accesslobby-first-party`, the `security-admin-console` client in `master`, or an explicitly named owned `al-mfa-UUID` CI realm. It requires actual server version26.8.2, bounded current client/flow/target inventories and a read-only plan hash. It copies the effective existing browser flow instead of overwriting it, creates an owned per-client wrapper, and changes only that client's browser binding and native ACR settings. Realm default browser/registration/reset bindings are never written. Standard code flow remains required; direct/implicit grants are refused for the selected browser client. Existing custom ACR mappings that conflict with native numeric levels1/2 are refused, not overwritten.

The managed flow is the native step-up pattern below. A primary copy without the native LoA1 condition is deliberately insufficient: an initially unknown level can otherwise trigger LoA2 for ordinary sign-in.

| Parent | Execution | Requirement / configuration |
|---|---|---|
| Client wrapper | Cookie (`auth-cookie`) | `ALTERNATIVE` |
| Client wrapper | Authentication subflow | `ALTERNATIVE` |
| Authentication | LoA1 subflow | `CONDITIONAL` |
| LoA1 | Native level condition | `REQUIRED`; `loa-condition-level=1`, `loa-max-age=36000` |
| LoA1 | Exact copy of previous effective browser flow | `REQUIRED`; original remains intact |
| Authentication | LoA2 subflow | `CONDITIONAL` |
| LoA2 | Native level condition | `REQUIRED`; `loa-condition-level=2`, `loa-max-age=0` |
| LoA2 | Native OTP form (`auth-otp-form`) | `REQUIRED` |

The client mapping `acr.loa.map` preserves other existing entries and binds native `"1":1,"2":2`. This is the engine's level selection, **not** a protocol mapper manufacturing a token claim. The helper rejects non-native `acr` claim mappers on the client and its bound default/optional scopes. Native browser tests must still prove which signed claim is actually issued.

For `accesslobby-web`, default/minimum ACR settings are preserved: ordinary account requests do not automatically become privileged authentication. The application must deliberately request native step-up (`acr_values=2`) for operator access, preserve real state/nonce/PKCE/callback checks and separately validate assurance and its current DB grant. The LoA1 lifetime must be checked against the actual accepted SSO policy before deployment; the helper does not change realm SSO/token settings. Existing optional MFA in the primary flow remains and may create another native challenge. Tests wait for valid nonreused native codes instead of disabling reuse protections.

For `security-admin-console`, `minimum.acr.value=2` additionally prevents an omitted or explicitly lower requested ACR from downgrading the browser administrator. A default ACR alone is insufficient for this policy. This is the browser administration boundary; independent protected host recovery is a different authority route. Do not expose master/admin/private recovery endpoints or retain password-only management shortcuts publicly to make a test pass.

**Optional sign-in methods (12 December 2026).** Ordinary people may now opt in to an authenticator app or a passkey through the owned `accesslobby-browser` flow ([runbook](optional-sign-in-methods.md)). That flow is not a step-up policy and does not change `OPERATOR_MFA_REQUIRED`. A wrapper applied before it was deployed keeps its older LoA1 copy of the realm flow; plan and apply the helper again so LoA1 copies `accesslobby-browser`. The LoA2 OTP step is unchanged.

## Protected tool and bounded behavior

`infra/private-iam/privileged_mfa.py` uses stdlib, fixed scoped REST resources, verified HTTPS (or exact loopback HTTP for a protected local runner), no redirects and a bounded noninteractive stdin bearer. No administrative credential enters public web/API configuration, arguments, URLs, normal logs or receipts. Config/password files must be private regular files with protected ownership/ancestors and no symlinks. Core dumps are disabled. The operation has a120second deadline with at most15seconds of fail-closed disable cleanup. Per-realm host file locks serialize this tool's writers sharing the protected configuration directory; they do not lock other IAM administrators or create a distributed transaction.

`plan` performs reads only and returns hashes/counts with `nativeBrowserQualified:false`, `applicationAssuranceQualified:false`, `productionQualified:false`. `apply` requires the exact freshly reviewed baseline hash and an exclusive private receipt. It preserves the original flow and validates the full native levels/requirements/configuration order and selected binding after applying. It does not enroll a person, revoke existing access tokens, grant platform roles or qualify production MFA. A partial failure can leave an unattached owned flow; stop and inspect exact state instead of deleting arbitrary flows or replacing the realm. Another administrator changing the realm concurrently invalidates the qualification and needs a new plan.

An illustrative private config (not real target evidence):

```json
{
  "contract": "accesslobby.privileged-mfa.v1",
  "base": "https://PRIVATE_AUTHORIZED_IAM_ORIGIN",
  "realm": "accesslobby-first-party",
  "profile": "platform",
  "client_id": "accesslobby-web",
  "targets": ["EXPLICIT_EXISTING_PRIVATE_USER_UUID"],
  "reference": "approved-private-evidence-reference"
}
```

Actual target UUIDs are resolved from the existing trusted durable-person/provider mapping privately. Never search by email, automatically link accounts, create another owner or add a role merely to continue. There may be at most ten explicit targets in a plan; recovery requires exactly one. A client-only plan may use an empty target list. Use `profile:iam-console`, `realm:master`, `client_id:security-admin-console` for the separate IAM browser policy.

The protected token producer writes only to stdin of:

```sh
python3 infra/private-iam/privileged_mfa.py plan --config PRIVATE_CONFIG
python3 infra/private-iam/privileged_mfa.py apply --config PRIVATE_CONFIG --expected-hash REVIEWED_BASELINE_HASH --receipt PRIVATE_EXCLUSIVE_RECEIPT
```

These command shapes do not provide a token or authorize a live run by themselves. Cursor uses the existing protected host/private route and exact qualified package, after the independent recovery path and human enrollment handoff are ready. Do not ask the owner to paste a token, password, TOTP secret/code, recovery seed or action link into chat.

## Enrollment and lost-factor recovery

Actual enrollment happens in the engine's native UI after the user's real authentication. Its `CONFIGURE_TOTP` form must accept a correct generated authenticator code before code/PKCE completion. Subsequent wrong/missing codes, weak SSO and lower-assurance requests must refuse elevation. The native OTP seed and action URLs are never part of evidence. Production humans use their own authenticator; the CI harness calculates only its disposable fixture's codes in memory. It does not seed an OTP credential or mark an email verified administratively.

`recover` is an independently authorized private host operation, not a public endpoint or a browser bypass. It requires the managed policy, exactly one selected existing target, a current target-state hash, existing OTP credentials, and native admin event recording with secret representations disabled. Unsupported additional credential types require a separately reviewed recovery procedure. A new high-entropy **temporary** password is supplied through a protected file, never an argument or output.

The sequence disables the target, invokes native logout, observes the engine-generated user cutoff, rotates the password, removes only the selected target's OTP credentials, and requires `UPDATE_PASSWORD` plus `CONFIGURE_TOTP` while preserving other required actions. `UserRepresentation.notBefore` is not treated as a writable revocation command. Before re-enabling, the tool verifies disabled state, observed cutoff, required actions, empty IAM sessions and zero remaining OTP credentials. It confirms enabled state and native successful password-reset/credential-removal audit events after completion. Any failure after disable—including an enable request committed before its response was lost—attempts and reads back disabled state. Unconfirmed disable is an explicit failure requiring private investigation; no old password/factor is restored automatically.

Successful helper completion still says enrollment/recovery qualification is pending. The legitimate person must change the temporary password and complete native new-factor enrollment. Old password, removed factor, old refresh token and old browser SSO must fail; a newly authenticated independent control must survive. Application-specific recorded sessions/bearers have their own cutoff contract: native IAM logout does not retrospectively invalidate a signed access token in an offline JWT verifier. Root must coordinate the AccessLobby person cutoff/session invalidation and require verified current assurance before restoring privileged app access.

Independent break-glass must work without that person's browser, factor or AccessLobby sign-in. The disposable CI proof exercises the engine's documented **offline** route: persist its owned H2 data in an owned labeled volume, stop its sole owned node, run the exact same already-built image/config/database with `bootstrap-admin service --client-id TEMP --client-secret:env VARIABLE --no-prompt`, restart, and authenticate the temporary service. This is more than reusing a startup bootstrap password. Native target recovery/audit/enrollment is then exercised for both the platform person and a master browser administrator. The recovered MFA administrator deletes the temporary service client and its credential grant must subsequently fail. Owned temporary containers, data volume, inputs and factors are removed; cleanup failure makes the fixture fail.

The production recovery command, database driver/options, all-node stopping, backup/rollback, host access and audited operator custody must be qualified against the **actual** environment by Cursor and a second authorized operator. Do not run an H2 CI command against PostgreSQL production, reset a realm, overwrite a live DB, export keys or expose administration. Startup `KC_BOOTSTRAP_ADMIN_*` on an empty engine is not evidence of recovery of an existing installation. A successful disposable offline bootstrap is not human production recovery acceptance.

## Required native checks and source integration queue

The smoke reuses `accesslobby-iam:ci` (or the explicitly supplied already-built image ID), requires actual server 26.8.2 and uses a new loopback-only CI engine. It selects no existing host/realm/user. Its sanitized report binds actual source/image/version and readback hashes, contains only allowlisted signed ACR scalars/presence booleans, and never raw tokens, subjects, seeds, action links or passwords.

| Required observation | Acceptance scope |
|---|---|
| Fresh ordinary default and explicit ACR1 | Completes without forced OTP enrollment; signed token does not assert2 |
| Weak current SSO plus `prompt=none`/ACR2 | Cannot silently issue a privileged token |
| Native first enrollment and subsequent wrong/missing factor | Enrollment/challenge alone never completes authorization; correct actual OTP is required |
| Verified ID **and access** token ACR2 | Signature/issuer/client/nonce validated after native factor; no hardcoded mapper/claims |
| Already authenticated browser requesting2 again | Requires the fresh factor under LoA2 max-age0 |
| Unrelated consumer and ordinary person | Original realm binding and existing client behavior preserved |
| Offline independent service against the same owned DB | No browser factor/session dependency; current independent control survives restart and targeted recovery |
| Platform and IAM administrator lost factors | Old password/factor/refresh/SSO denied, native audit observed, new password/factor mandatory |
| IAM console requests ACR1 or omits ACR | Minimum2 still enforces MFA and actual native administrator authority after it |
| Temporary recovery client removed | New credential grant is denied; owned cleanup complete |

Run the source/guard tests and native CI smoke separately:

```sh
python3 -m unittest discover -s infra/private-iam -p 'test_privileged_mfa.py' -v
node --test infra/scripts/iam-privileged-mfa-assertions.test.mjs
IAM_IMAGE=accesslobby-iam:ci node infra/scripts/iam-privileged-mfa-smoke.mjs
```

The final command requires `CI=true`, `GITHUB_ACTIONS=true`, Docker, the already-built qualified IAM image, installed Chromium and workspace dependencies. It writes only `artifacts/iam-privileged-mfa/report.json` by default. An absent native prerequisite is a failing report, never a skip/pass. Local contract/RFC/browser-guard tests are not substitutes for the native engine run. Current local environment has no Docker execution; the engine proof is **NOT RUN** until the exact-source CI job executes. A missing/bad native ACR, flow/API mismatch or recovery failure must be fixed before this package is promoted.

Root's subsequent app work must independently validate the engine-issued access-token assurance, retain issuer/audience/azp/person/session/cutoff checks and current DB role locks, and require the same gate for every privileged read/mutation. Define the accepted authentication age/session semantics from native signed `auth_time`/refresh observations; a fresh `iat` is not a fresh second factor. The shared web client must use normal account access for ordinary pages and deliberate state/nonce/PKCE-bound elevation for operators. No missing claim may fall back to an IAM role or required action. This package edits no auth/API/web module and makes no app-assurance acceptance claim.

## Separate native engine and compiled API qualification extension

The optional extension runs the **actual compiled assurance API** with `OPERATOR_MFA_REQUIRED=true`, its protected person-authentication cutoff CLI, the pinned PostgreSQL and the same owned native engine. Its source is a separate delta over the original six-file preparation package. It requires the reviewed API assurance integration, including the main-controller gate; a baseline API without that gate must fail the check. It does not supply a synthetic JWT signer or manufacture a native assurance claim.

After the assurance API is compiled, the existing isolated IAM CI job can run:

```sh
IAM_MFA_API_REQUIRED=true IAM_MFA_API_DATABASE_URL="$DATABASE_URL" \
  IAM_IMAGE=accesslobby-iam:ci node infra/scripts/iam-privileged-mfa-smoke.mjs
```

`IAM_MFA_API_DATABASE_URL` must be the explicit loopback URL for the existing disposable `accesslobby_iam_lifecycle` PostgreSQL service, without query-parameter overrides. No remote, production or ordinary default database is accepted. The harness checks actual `server_version_num=170011`, creates a random login with no superuser/role/database/replication/bypass privileges, and assigns its own random schema and role-level default search path. It runs the selected fifteen migrations there. The compiled API and cutoff helper receive only that login. Exact owned schema/login removal and API termination are required before the overall report can pass. The optional `IAM_MFA_API_REPOSITORY` points to a separate already-built integration checkout; absent it, the current checkout is used. Evidence binds actual compiled main and CLI SHA256 values, selected migration count, native version and image; the supplied runtime source string alone is not binary provenance.

| Actual native API control | Required result |
|---|---|
| Ordinary real engine token; native ACR2 without a DB role | Identity resolves; operator access is denied |
| Current DB reader role plus genuine native ACR1 | `403 operator_step_up_required` |
| Current DB reader role plus OTP-generated access ACR2 | Operator read succeeds |
| Separate peer client with its own genuine ACR2 and the same operator person | Identity resolves; first-party operator access is denied |
| Fresh target and independent control before recovery | Both operator reads and actual issued peer-session receipts are current |
| Native lost-factor recovery, then protected app cutoff | Old bearer and receipt are still current immediately before cutoff; afterwards old bearer returns `401 session_ended` and old receipt is invalid |
| Fresh genuine MFA after cutoff | Resolves the same durable person, issues a current receipt and restores operator reads; DB grants and independent control survive |

The protected cutoff request is an exclusive owned `0600` file with contract `accesslobby.person-authentication-invalidation.v0.1`, exact private person UUID, inspected string `expectedStatusVersion` and a generated evidence reference. The actual compiled CLI is invoked only as `--request PRIVATE_FILE`; no UUID, token, receipt or request body is added to arguments or artifacts. Private database checks confirm version advance, receipt deletion, unchanged current roles and the single native application audit record. Native IAM logout is deliberately proven insufficient for an already signed offline-verified bearer before this application cutoff.

The independent API control is a new disposable person. The peer assurance client is also new and uses the native managed flow; the unrelated WordPress control client keeps its existing binding. Genuine audience mapping supplies `accesslobby-api`; no mapper supplies `acr`. The extended report contract is `accesslobby.privileged-mfa-api-native.v1`, scope `isolated_iam_and_compiled_api`, with all API predicates required before `applicationApiPolicyTested:true`. Missing required configuration, engine/API/CLI failure or owned cleanup failure returns nonzero; the required extension cannot fall back to an IAM-only pass. Without the explicit flag, the original IAM-only mode remains available and makes no API claim.

Local tests for the extension require real PostgreSQL and do not prove native MFA:

```sh
TEST_DATABASE_URL=DISPOSABLE_LOCAL_PG17_11_URL node --test infra/scripts/iam-privileged-mfa-api.test.mjs
```

They verify strict destination selection, required-mode refusal, actual pinned-PostgreSQL isolation after URL-option loss and exact cleanup. Joined real native-engine/API execution remains **NOT RUN** locally because Docker is unavailable; it becomes evidence only after exact-source CI executes the required mode. This extension does not replace genuine web step-up testing, a human's enrollment or independent production recovery.

After native CI and independent source review, Cursor's queue is: privately confirm exact source and existing client/realm/SSO/audit settings; establish an independently usable recovery route; plan each selected client without mutation; review hashes and narrow changes; coordinate the current person's app cutoff and native human enrollment; prove signed access assurance and all lower-assurance denials through the actual protected route; exercise authorized owned-fixture recovery with a second operator; remove temporary authority and record exact evidence. Preserve current real owner/WordPress users, roles, mappings, orders and selected release throughout. Do not repurpose the shared WordPress qualification person as a lost-factor fixture.

Primary references: [pinned26.8.2 Admin REST API](https://www.keycloak.org/docs-api/26.8.2/rest-api/index.html), [pinned native constants](https://www.keycloak.org/docs-api/26.8.2/javadocs/constant-values.html), [pinned authentication management API](https://www.keycloak.org/docs-api/26.8.2/javadocs/org/keycloak/services/resources/admin/AuthenticationManagementResource.html), [pinned OTP authenticator API](https://www.keycloak.org/docs-api/26.8.2/javadocs/org/keycloak/authentication/authenticators/browser/OTPFormAuthenticator.html). The exact [26.8.2 administration guide](https://www.keycloak.org/docs/26.8.2/server_admin/index.html) explains the native step-up/minimum-ACR pattern; it is context, not a replacement for the exact 26.8.2 engine qualification.
