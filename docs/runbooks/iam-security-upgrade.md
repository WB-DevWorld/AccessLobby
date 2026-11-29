# IAM security upgrade candidate

This source prepares the explicitly AccessLobby-maintained derivative `26.8.2-accesslobby.guava1`, with a managed Guava/failureaccess source patch, pinned vendor archive JRE and complete locked Ubuntu runtime. It is not an official Keycloak release or a selected deployment. Stock26.8.2-3 supplied compatibility evidence but retained affected Guava and SQLite. The complete actual source build, dependency models, image inventory/scan, native engine and old-database recovery gates must pass for the owned final artifact. See the source-build and runtime instructions under `infra/keycloak/`.

26.7.5 was evaluated and rejected as the final candidate. Its older runtime remains affected, and its email sender enables opportunistic STARTTLS. 26.8.1 introduced mandatory STARTTLS when enabled. The native human fixture now contacts an owned SMTP peer advertising AUTH without STARTTLS and requires refusal before authentication or mail. This uses dummy credentials and never contacts the deployed mail provider.

## Private provisioning

26.8.2 requires the native `kc-admin-api` scope and its Admin API audience. The temporary provisioning helper requests that scope and verifies its signed audience, current short lifetime, subject, authorized client and exact management roles. It refuses refresh tokens, expired or missing expiry, foreign audiences, missing scopes and additional realm-management roles.

Protocol mapper writes now require `manage-realm` under the default native policy. The temporary private service therefore has `manage-realm` together with `manage-clients`, `query-clients` and `view-clients`. This is broader IAM authority than client management alone. The trusted private process must remain confined to the approved operation; the engine does not enforce an individual application boundary for that token. The helper removes its unpredictable temporary client after success or failure. Cleanup failure prevents acceptance and needs private investigation.

Connected consumer clients receive none of those roles or the Admin API scope. Do not disable the native audience check or relax the realm's permitted mapper policy. Keep the provisioning credential out of the public API/web process, browser and application settings. The native private-provision smoke proves client creation, a real audience mapper write/readback, consumer separation, both callback outcomes and native audit recording. It does not prove registry review, DNS verification or activation jobs.

## Native MFA compatibility

26.8.2 checks an action execution's ancestry against the bound top-level flow. The copied primary browser flow must be a genuine non-top-level child under LoA1. The helper preserves the copied native execution/configuration shape and validates the exact parent-child relationship. It retains LoA2, fresh OTP, enrollment, signed token/session binding and recovery checks.

An older managed wrapper whose copied primary remains top-level is refused. Inspect and qualify that existing policy through the protected operator route before rollout; do not bypass the engine check or treat a fresh fixture as an upgrade of existing enrollment.

## Two-store upgrade and rollback

The recovery fixture accepts an optional `IAM_DATABASE_UPGRADE_BASELINE_IMAGE`, containing the actual immutable local image ID of the independently verified pinned26.7.4 baseline. It rejects tags, malformed IDs and the candidate's own image ID. The workflow must separately verify the baseline registry digest and platform.

The old engine creates a native user, client, role, signing keys and a real API identity/operator grant. After both writers stop, two encrypted custom archives are uploaded and downloaded through the authenticated local TLS storage fixture. Each exact archive is restored into two new databases: the candidate pair and a separate pre-upgrade rollback pair. All table counts and schema inventories must match before either engine opens them.

The candidate must authenticate with Code+PKCE and preserve the native subject, durable person, client settings, native and operator roles, issuer and signing keys. After it stops, the old engine must authenticate against the untouched pre-upgrade rollback pair. Never start the old engine against the migrated candidate store. Cleanup failure keeps the rehearsal failed.

This isolated rehearsal does not qualify a live database copy, remote backup service, production recovery time or a changed custom distribution. Repeat the complete image/native/integration gates against the exact final artifact, then serialize any approved live rollout with current two-store backups and protected operator acceptance.

Primary references: [26.8.2 upgrade guide](https://www.keycloak.org/docs/26.8.2/upgrading/), [patched Java runtime container notice](https://www.keycloak.org/2026/11/java4shell-vulnerability-cve-2026-114938), [26.8.2 native execution ancestry](https://github.com/keycloak/keycloak/blob/26.8.2/services/src/main/java/org/keycloak/authentication/AuthenticatorUtil.java), [26.8.2 registration parent](https://github.com/keycloak/keycloak/blob/26.8.2/themes/src/main/resources/theme/keycloak.v2/login/register.ftl), [Google Guava advisory](https://github.com/google/guava/security/advisories/GHSA-xxph-c9ww-hj94).
