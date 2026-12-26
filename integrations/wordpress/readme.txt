=== AccessLobby SSO for WordPress ===
Contributors: wbdevworld
Tags: sso, openid-connect, accesslobby, authentication, woocommerce
Requires at least: 6.9
Tested up to: 7.2
Requires PHP: 8.3
Stable tag: 0.2.0-beta.2
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Controlled first-party AccessLobby SSO with local WordPress data ownership, explicit linking and two authentication modes.

== Description ==
AccessLobby authenticates people. WordPress retains its user IDs, roles and capabilities. WooCommerce retains customers, orders, addresses, downloads, subscriptions and guest-checkout policy. No password synchronization or email-based account linking.

This beta has been tested on sites set up for testing, not on a live site. AccessLobby approves each site before sign-in works. Sites of outside companies and WordPress Multisite are not supported. See the bundled documentation for exact qualification status, privacy boundaries and operational requirements.

== Installation ==
1. Back up your site. Start on a copy.
2. Upload the ZIP under Plugins > Add Plugin > Upload Plugin, and activate it.
3. Open Settings > AccessLobby and follow the four steps. "Check this site" says what to fix.
4. Keep WordPress + AccessLobby until your team has connected its accounts.

Guide: https://app.accesslobby.com/developers/wordpress

== Frequently Asked Questions ==
= What if someone connects an AccessLobby identity to my account? =
You receive an email. Contact the site administrator, who can remove the connection. Account holders cannot remove a connection themselves.
= Will this replace my customers, roles or orders? =
No. The connector creates an explicit identity mapping to the existing WordPress user after proof of both accounts. JIT, if enabled, creates only a safe local role for a validated new identity.
= Does the plugin enable guest checkout? =
The plugin does not change WooCommerce guest-checkout settings.
= Can any site use it? =
Not yet. AccessLobby approves each site, and sites of outside companies are not open.
= What does AccessLobby receive? =
That a person signed in to this site and that the sign-in is still in use. It does not receive orders, messages or pages visited.
= Where do updates come from? =
From AccessLobby's website. They appear on the Plugins page, and are installed only if they match the published checksum.

== Changelog ==
= 0.2.0-beta.2 =
* In AccessLobby-only mode, error pages no longer tell people to use a site password.
* Tested with WordPress 7.2 and WooCommerce 11.4.

= 0.2.0-beta.1 =
* People stay signed in for up to 12 hours, or 2 hours without a visit, instead of about 15 minutes.
* New settings page in four steps, with addresses to copy and a request form filled in for you.
* "Check this site" finds HTTPS, clock, caching, security-plugin and registration problems. Also in Tools > Site Health.
* Error pages say what happened and what to do, and offer another account.
* An expired dashboard session opens sign-in in a new tab instead of an empty box.
* Personal data export and erasure, and a suggested privacy policy text.
* Updates from AccessLobby's website with a checksum. A translation template is included.

= 0.1.0-alpha.10 =
* Enforced mode accepts only Application Passwords on XML-RPC and REST; account passwords are refused there.
* Email the account holder when an AccessLobby connection is added or removed.
* Removing a connection is a site control: administrators remove connections in Settings and hosts list and revoke them with WP-CLI. Account holders can no longer Disconnect.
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
