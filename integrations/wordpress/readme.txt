=== AccessLobby SSO for WordPress ===
Contributors: wbdevworld
Tags: sso, openid-connect, accesslobby, authentication, woocommerce
Requires at least: 6.9
Tested up to: 7.1
Requires PHP: 8.3
Stable tag: 0.1.0-alpha.10
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Controlled first-party AccessLobby SSO with local WordPress data ownership, explicit linking and two authentication modes.

== Description ==
AccessLobby authenticates people. WordPress retains its user IDs, roles and capabilities. WooCommerce retains customers, orders, addresses, downloads, subscriptions and guest-checkout policy. No password synchronization or email-based account linking.

This alpha requires reviewed first-party client registration. Arbitrary third-party publisher activation and WordPress Multisite are not supported. See the bundled documentation for exact qualification status, privacy boundaries and operational requirements.

== Installation ==
Back up a non-production site. Upload the release ZIP through Plugins > Add New > Upload Plugin. Activate, open Settings > AccessLobby and follow docs/setup.md. Remain in WordPress + AccessLobby until users are linked and the migration gate is satisfied.

== Frequently Asked Questions ==
= What if someone connects an AccessLobby identity to my account? =
You receive an email. Remove the connection from your profile or account page with your site password, change your password and tell the site administrator.
= Will this replace my customers, roles or orders? =
No. The connector creates an explicit identity mapping to the existing WordPress user after proof of both accounts. JIT, if enabled, creates only a safe local role for a validated new identity.
= Does the plugin enable guest checkout? =
The plugin does not change WooCommerce guest-checkout settings.
= Can any external WordPress operator activate it? =
Not yet. The current AccessLobby identity contract is first-party only; external publisher privacy/onboarding is a separate gate.

== Changelog ==
= 0.1.0-alpha.10 =
* Enforced mode accepts only Application Passwords on XML-RPC and REST; account passwords are refused there.
* Email the account holder when an AccessLobby connection is added or removed.
* Let the account holder remove a connection with their site password, administrators remove connections in Settings, and hosts list and revoke them with WP-CLI.
* Remove a deleted user's connection, and remove the connection on a lost-password reset in WordPress + AccessLobby mode.
* A changed JIT role blocks only new-account creation, not all AccessLobby sign-in.
* Keep backchannel logout markers for 13 hours; keep the site running if the connector tables cannot be verified.

= 0.1.0-alpha.9 =
* Ignore a trailing-slash-only change to the site address when checking an AccessLobby session.

= 0.1.0-alpha.8 =
* Treat Wordfence Login Security's own-account capabilities as safe for the JIT role.

= 0.1.0-alpha.7 =
* Reject blank usernames introduced after core validation; roll back new users and mappings.
* Preserve valid local username customization and safe existing account ownership.

= 0.1.0-alpha.6 =
* Consolidate first-party SSO, isolated tests and the hostname/nginx/PHP-FPM HTTPS fixture.
* Preserve both modes, explicit account links, local data and bounded logout reconciliation.
* Keep external publisher activation closed and the consent preview outside this release.

= 0.1.0-alpha.5 =
* Add selected dedicated frontend login pages with automatic SSO even without JavaScript.

= 0.1.0-alpha.4 =
* Add optional negotiated server session receipts and missed-logout reconciliation.

= 0.1.0-alpha.3 =
* Restrict frontend submit interception to actual supported credential forms.
* Expand real editor, modal and account disconnect/reconnect qualification.

= 0.1.0-alpha.2 =
Initial first-party pilot connector. See CHANGELOG.md and bundled compatibility/qualification records.
