# Targeted qualification recovery email

> **28 December 2026:** the old staging (`realjanelove.com` names) is stopped ([STG-002](../handoff/decisions/STG-002.md)). This tool accepts only the old issuer, so it cannot be used until it is changed.

Use this private operator tool to request native `UPDATE_PASSWORD` mail for the existing `al-qual-jane` qualification account. It uses the existing realm and mail provider. The default is a read-only preflight; `--send` permits exactly one native action-email request for an explicit private operation ID.

The tool does not set a password, change a contact, mark an email verified, alter SMTP or realm policy, grant a role, or open a recovery link. A successful HTTP204 means Keycloak accepted the request. It does not establish SMTP delivery, completed recovery, old-password refusal or AccessLobby/WordPress continuity.

## Private execution boundary

Run the verified tool inside an existing protected operator environment with Node24 and the matching API package's installed `jose` dependency. A read-only mount at `/app/infra/scripts/request-fixture-recovery-email.mjs` and `--api-package-root /app/apps/api` works with the existing private API-artifact arrangement. It requires no token or credential in the public API/web environment and no administrative permission on a WordPress or relying-app client.

Use the established private human IAM administrator session. Its signed master-realm access token must identify `admin-cli` or `security-admin-console`, contain a native session ID, remain current, and belong to a client with service accounts disabled. The tool also reads the actual server version and native metadata. An ordinary first-party or client-management bearer cannot substitute for this session.

The token must contain signed `sub` and `sid` claims. A default lightweight admin
token that omits them is refused. Do not change the existing live master client
to work around that refusal automatically. Obtain a conforming full native token
through the approved private administration arrangement; otherwise this step
remains blocked. The native CI fixture explicitly requests full admin tokens
only in its disposable IAM and reports that configuration, separately from live acceptance.

The session is borrowed. The tool neither refreshes it nor logs it out. Its caller remains responsible for ending any fresh session the caller created. Do not end another operator's existing session merely to finish this command.

Use existing protected custody to prepare the files; never paste credentials or action links into chat, Git, command arguments, screenshots or public logs. Config and session must be ordinary single-link files, owned by the executing user, mode0400 or0600. Symlinks and unsafe ancestors are refused. The existing state directory must be owned by that user and private0700. Match the one-off runner's UID rather than widening permissions. Do not weaken a shared directory such as an unsafe Dokploy ancestor to make a check pass.

## Configuration

Create this document only in the approved protected directory. The placeholders are intentionally not executable fixture data. Resolve the target UUID from the existing trusted mapping privately; never look up or link a person by email.

```json
{
  "contract": "accesslobby.fixture-recovery-email-config.v1",
  "profile": "live-first-party",
  "base": "http://iam:8080",
  "issuer": "https://iam.accesslobby.realjanelove.com/realms/accesslobby-first-party",
  "engineVersion": "26.7.4",
  "target": {
    "id": "<existing exact IAM user UUID>",
    "username": "al-qual-jane",
    "email": "<existing approved exact receiving address>"
  },
  "approval": {
    "reference": "QUAL-RECOVERY-BASELINE",
    "quiescentFixture": true
  },
  "sessionFile": "/run/accesslobby-operator/human-session.json",
  "stateDirectory": "/run/accesslobby-operator/recovery-state",
  "operationId": "<new operation UUID>"
}
```

The common private session envelope is:

```json
{
  "contract": "accesslobby.private-iam-admin-session.v1",
  "access_token": "<fresh private human master-realm access token>"
}
```

An existing native token-response document is also supported. An optional refresh token is never used by this borrowed-session tool. Use engineVersion26.8.2 only after the actual corresponding transition/readback; the command refuses another engine version rather than guessing a profile. The `owned-native-fixture` profile is for explicit CI loopback fixtures, not a substitute live endpoint.

Preflight requires the intended user to be enabled, genuinely verified, have complete normal name fields, match the exact expected current contact and have no pending required actions. The current qualification realm remains enabled, with public password reset and realm-wide verification off, duplicate emails disallowed, a300-second access-token lifetime and enabled/nondefault `UPDATE_PASSWORD`. Live SMTP metadata must still match the existing Forward Email587/auth/STARTTLS profile. No field is repaired automatically.

`quiescentFixture` records a concrete runtime precondition under the already authorized qualification: the controlled fixture is not being edited or recovered elsewhere. It is not a request for renewed generic owner permission. The local lock serializes this tool's writers using the same state directory; it does not lock another IAM administrator or user interface.

## Request and inspect

```text
node /app/infra/scripts/request-fixture-recovery-email.mjs --config /run/accesslobby-operator/recovery.json --api-package-root /app/apps/api

node /app/infra/scripts/request-fixture-recovery-email.mjs --config /run/accesslobby-operator/recovery.json --api-package-root /app/apps/api --send
```

Prepare dependencies and private files before supplying a fresh token. A token with fewer than ten seconds remaining is refused. No password, token or contact value is a command-line argument or receipt field.

The command rechecks the user/contact, realm policy and enabled/nondefault `UPDATE_PASSWORD` action immediately before the single request, writes a private intent journal, invokes only that user's native action-email endpoint with `["UPDATE_PASSWORD"]`, and reads the user, realm and action policy back. A changed or unavailable action policy refuses before sending or records accepted-but-unconfirmed after HTTP204. It follows no HTTP redirect and never retries the write.

Keycloak's action-email API has no atomic expected-contact precondition. These reads cannot close a concurrent change between the last read and native send. Accordingly `contactBindingAtomic` is alwaysfalse. A post-send mismatch or lost response remains uncertain, even when the request already committed. The command does not restore contacts or undo credentials to hide that uncertainty.

Each operation ID is exclusive. A journal written before a request may mean the request committed, even if the process later failed. The same ID cannot send again. Inspect the private journal, existing native audit and approved inbox before deciding whether a distinct new request is necessary. Never delete the marker or repeat the command blindly. A cleanup failure can follow an accepted request; that still exits nonzero and must not trigger another email.

Receipts deliberately separate `preflightPassed`, `requestAttempted`, `requestAccepted`, `requestMayHaveCommitted` and selected post-read observations. `deliveryObserved`, `smtpConnectionTested` and `passwordRecoveryComplete` remainfalse. A nonzero exit does not imply no request was sent.

## Complete the authorized live recovery proof

If the historical fixture password is unavailable, use two genuine delivered cycles:

1. Request the baseline email, observe actual delivery in the existing approved inbox, and let the intended person complete the native form with P0. Keep P0 only in existing protected custody. Fresh ordinary authentication must resolve the same existing person. This establishes a known baseline, not denial of an unknown old password.
2. Use a distinct operation ID/reference and fresh session for a second native message. Complete it with P1. In separate fresh credential prompts, observe P0 refusal and P1 success. Quiet SSO does not prove either result.

Check consumed-link refusal separately and report expiry only when actually exercised. Confirm the existing central identity and WordPress49 mapping without relinking, new account creation or email matching. Keep JIT and enforced WordPress login off. Preserve realm/public-reset/verification/SMTP/token policy, other fixtures and commerce data.

## Owned native qualification

`infra/scripts/request-fixture-recovery-email-native.mjs --profile legacy|selected --output /owned/report.json` is an isolated Actions driver. Its caller supplies an existing private0700 output directory and pre-pulled exact IAM image. It creates its own engine and loopback-only SMTP capture, genuinely verifies the owned fixture through native email, runs the real CLI, proves wrong subject/contact/peer refusal and one intended recovery delivery/form, and cleans owned resources. The caller-owned session is checked and ended by the driver, not by the borrowed-session tool.

Only typed status/count/boolean/hash evidence is exported. Generated realm files, credentials, SMTP messages, links and user/session identifiers stay in the owned private fixture and are removed. Local unit tests are not native execution; an Actions pass is not deployed Forward Email delivery, central/WP continuity, public self-service recovery or production acceptance.
