# Changelog

## Unreleased

- **The emergency ticket command works.** `wp accesslobby emergency-ticket` asked for `--user`, which WP-CLI keeps for itself, so it never gave a ticket. The option is now `--admin`.
- **Recovery guide:** how to check that a visitor can't choose the address PHP sees.

## 0.2.0-beta.2 — 2026-12-26 (not installed on a live site)

- **Error pages in AccessLobby-only mode** no longer say to sign in with a site password.
- **Tested** with WordPress 7.2 and WooCommerce 11.4.1, and that WooCommerce REST keys keep reading and writing in AccessLobby-only mode.

## 0.2.0-beta.1 — 2026-12-22 (published on the AccessLobby website; not installed on a live site)

- **Sessions follow the AccessLobby sign-in** (SES-008). When the API lists `accesslobby.peer-session.v0.2`, the plugin asks for it: up to 12 hours, or 2 hours without a visit. The 30-second check, the grace of under 90 seconds and backchannel sign-out are unchanged. Heartbeat requests are marked as background and do not count as a visit. With an older API, sessions stay as before.
- **Settings in four steps.** Addresses with copy buttons, a link that opens AccessLobby's request form filled in, a named service instead of two typed addresses, and a list of what is open before AccessLobby only. Messages are plain and translatable.
- **Check this site.** HTTPS (including a proxy that hides it), a moved wp-login.php, reaching AccessLobby, clock, session length, whether AccessLobby knows this client ID and return address, cached sign-in pages, a blocked sign-out notice address, the role for new accounts and the hourly clean-up. The result also shows in Site Health. It replaces "Test connection metadata" and is the ten-minute gate for AccessLobby only.
- **Error pages** say what happened, offer Try again and, where it helps, a fresh sign-in (`prompt=login`), which also gets a person past an ended sign-in (the gap noted in SES-003). Refusals the API explains (no entry, sign-up closed, suspended, session ended, too many attempts) keep their own code. The code stays visible for support.
- **Expired dashboard session.** AccessLobby refuses to be framed, so WordPress now shows its new-tab dialog instead of an empty frame.
- **Privacy tools.** Exporter, eraser and suggested policy text. The eraser removes the connection, not the WordPress account, and refuses an administrator's own connection in AccessLobby-only mode.
- **Page caches** are cleared when a setting changes and when the plugin is activated or deactivated (WP Super Cache, WP Rocket, W3 Total Cache, LiteSpeed Cache, SiteGround Speed Optimizer). Before, a page stored in WordPress + AccessLobby mode kept that mode for visitors after a switch to AccessLobby only. Host caches and CDNs still need clearing by hand.
- **Wordfence 9.1** gives every role permission to manage its own passkeys. New accounts are no longer refused because of it. Permission to manage other people's passkeys still makes a role unsafe.
- **Updates** (WPP-001) from `app.accesslobby.com` with a SHA-256 check. `Update URI` stops a WordPress.org plugin of the same name from replacing this one.

## 0.1.0-alpha.10 — prepared 2026-12-11 (not released or installed)

- **Enforced mode accepts only Application Passwords on XML-RPC and REST.** Previously any XML-RPC or REST request could authenticate with the real account password whenever machine authentication was on. Now a password check that reaches WordPress's `authenticate` filter on those surfaces succeeds only when core reports a valid Application Password for the same user in the same call (`application_password_did_authenticate`). Account passwords are refused, including inside an XML-RPC multicall. Application Password REST and XML-RPC access, WP-CLI and cron keep their existing machine policy. Turning machine authentication off still refuses everything.
- **Unverified email is explained.** A person refused with `verified_email_required` is told to verify their AccessLobby email and sign in again, instead of a generic failure. The check itself is unchanged.
- **Account-link notices.** Connecting an AccessLobby identity to a WordPress account emails the account holder, in their locale, telling them to contact the site administrator if the change was unexpected. Removing a link emails them too. Messages carry no identifiers, tokens or sign-in links. Mail failures are audited and never undo the change.
- **Link removal is a site control.** Account holders cannot remove their own link (project owner decision, 12 December 2026). The existing Disconnect, which needs fresh AccessLobby proof, previously let any signed-in account holder unlink in WordPress + AccessLobby mode; it is now limited to administrators (`manage_options`) and rechecked after the AccessLobby round trip. Administrators can list and remove links under Settings → AccessLobby; in AccessLobby-only mode they cannot remove their own link there. Hosts can run `wp accesslobby link list` and `wp accesslobby link revoke <user-id|login|person-id> [--yes]`. Removal deletes the link row under the same lock and transaction as link creation, audits it, ends that account's AccessLobby sessions on this site and lets the account and the identity link again with the usual fresh dual proof. Email still never links accounts.
- **Deleting a WordPress user removes its link row** and session associations, so the person can link another account and a reused user ID can never inherit the link.
- **A lost-password reset removes the link** in WordPress + AccessLobby mode (project owner approved), because it is account recovery and should end any sign-in path a previous holder added. If removal fails, the reset stops before the new password is saved. In AccessLobby-only mode those flows start AccessLobby instead, and a programmatic reset keeps the link so the person can still sign in.
- **A changed JIT role no longer stops all SSO.** The subscriber/customer safety check runs only when JIT creates an account and when an administrator saves settings with JIT on. A plugin that adds a capability to those roles now blocks only new-account creation; linked people keep signing in. Settings show the role as unsafe.
- **Backchannel logout markers last 13 hours** (`Sessions::REVOKED_SID_MARKER_SECONDS`), longer than the owner-approved 12-hour AccessLobby session maximum, instead of 65 minutes. Hourly cleanup still deletes expired markers. Session lifetime itself is unchanged.
- **A database schema failure no longer takes the site down.** If the connector tables cannot be created or verified, the plugin disables AccessLobby sign-in, refuses sessions AccessLobby created, keeps local passwords closed in AccessLobby-only mode and shows administrators a notice, instead of a fatal error on every request. A missing audit table during a refused local registration now still refuses the registration instead of producing a fatal error.
- Includes the 2026-12-02 source correction: automatic receipt retirement destroys only its captured WordPress token and connector association. It sends no cookie deletion that could erase a newer concurrent login. Explicit site/all-app logout keeps its existing cookie-clearing behavior. Existing receipt expiry, strict less-than-90-second outage grace, configuration checks and no-revival rules remain unchanged.
- Packaging and documentation: readme.txt stable tag and changelog, compatibility record and logout session-length wording now match the source.

## 0.1.0-alpha.9 — 2026-11-24

- Canonicalize trailing slashes in the WordPress configuration fingerprint. A request-phase `home_url` filter that only adds or removes that slash no longer ends a valid AccessLobby session.
- A different site or home host still changes the fingerprint. Sessions sealed before this change remain valid, including through an upgrade.
- Legacy-session recognition covers independent site/home trailing-slash spellings. Real issuer, API, client, host, path, scheme and port changes still fail closed. The browser fixture reproduces a login-init-only slash change across a real callback and later storefront requests.

## 0.1.0-alpha.8 — 2026-11-24

- Treat Wordfence Login Security's own-account capabilities `wfls_show_login_security` and `wf2fa_activate_2fa_self` as non-elevating. Real subscriber and customer roles on the estate include them, and alpha.7 refused every settings save and SSO start because of that.
- Keep administration, shop, and content capabilities unsafe. A regression covers the self-service capabilities and still rejects `manage_options`.

## 0.1.0-alpha.7 — 2026-11-24

- Reject an empty or whitespace-only stored username after local insertion/registration hooks finish. Roll back the new user and identity mapping together.
- Preserve valid local username customization, repeat identity resolution and ordinary core-error behavior. Existing users, roles and commerce are not rewritten.
- Add real WordPress late-hook regressions inspired by Cursor's partial-Join probe and qualify the exact alpha.6 to alpha.7 ZIP upgrade.

## 0.1.0-alpha.6 — 2026-11-24

- Consolidate the hardened first-party connector with Cursor's representative nginx/PHP-FPM/hostname TLS fixture and isolated database/parallel-port tests.
- Keep the two authentication modes, explicit links, local commerce/roles, dedicated login pages and bounded session reconciliation.
- Exercise a real alpha.5 to alpha.6 ZIP update. Stage B external consent/profile APIs and migrations remain preserved in PR61 and are excluded from this first-party release.
- Build the HTTPS fixture API from the frozen repository lockfile, redact authentication queries and guard cleanup of disposable resources.

## 0.1.0-alpha.5 — 2026-11-24

- Let administrators select dedicated frontend login pages without editing a theme. Enforced mode starts SSO server-side, including with JavaScript disabled.
- Preserve validated return destinations, avoid redirecting public pages merely because they contain a login action, and expose a dedicated membership adapter filter.
- Keep local accounts, commerce, roles, guest policy and both logout choices unchanged. External consent review is a separately gated AccessLobby server feature; it does not activate external WordPress clients.

## 0.1.0-alpha.4 — 2026-11-23

- Negotiate optional opaque AccessLobby session receipts, seal them server-side and check fresh SSO sessions for durable shared logout, application admission and identity suspension.
- Record shared-browser logout before issuer redirection; preserve legacy bounded sessions during API/plugin rollout and emergency/machine authentication.
- Use a 30-second check interval and at most 90 seconds of already-authenticated outage grace; never extend existing session expiry.

## 0.1.0-alpha.3 — 2026-11-23

- Restrict enforced-mode frontend submit interception to supported forms with credential fields; an unrelated form class cannot initiate SSO.
- Add actual mounted-modal/mobile, shortcode/block/editor and bounded account disconnect/reconnect browser qualification. Exact passing revisions remain separately recorded.

## 0.1.0-alpha.2 — 2026-11-23

- Independent Codex comparison increment: real HTTPS IAM/API/two-WordPress fixtures, database/security tests, browser CI and HTTP protocol acceptance.
- Fail-closed durable audit, atomic unlink, post-hook safe JIT checks and rollback cache cleanup; custom-capability readiness and schema2 incident reference hashes.
- Successful dual-proof linking rotates the current local session and binds it to the issuer session immediately. Native profile form association avoids nested forms; dynamic account/connector surfaces send private no-store headers.
- Enforced cookie issuance is limited to validated SSO/host recovery; core/Woo local registration and forged checkout signup fail closed while guest purchasing and explicit Application Password API policy remain available.
- Use WooCommerce's public HPOS compatibility API; CI explicitly separates classic CPT and HPOS order storage before creating orders. Order access remains through WooCommerce CRUD.
- Real fixture coverage includes enforced mode/readiness, privileged linking, host recovery/replay, concurrent JIT/link/state operations, synthetic email verification, guest purchasing and data-preserving lifecycle. Exact passing revisions are reported separately.
- Exact qualification remains in the comparison evidence; no production/external activation.

## 0.1.0-alpha.1 — 2026-11-23

- Public Code/PKCE S256 client with pinned discovery, isolated maintained RS256/JWKS verifier, signed ID/access-token checks and first-party identity/application-entry APIs.
- Unique durable local mapping, explicit fresh dual-proof linking, safe opt-in JIT, retained unlink state and no claim-to-role elevation.
- Hybrid and readiness-gated enforced SSO; core/WooCommerce hooks, shortcode/block/helper API and generic modal form adapter.
- Logout choice, signed replay-protected sid-scoped backchannel session invalidation, bounded encrypted session/flow state and private auth responses.
- Host-enabled, exact-IP-restricted one-use emergency ticket; deliberate data-preserving deactivation/uninstall; standalone packaging, CI and qualification guides.

Alpha limitations and exact test evidence are recorded separately. No production, proprietary-theme or external-publisher certification is implied by this release.
