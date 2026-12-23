<?php
/**
 * Plugin Name: AccessLobby SSO for WordPress
 * Description: AccessLobby authentication with explicit local account linking and site-owned authorization.
 * Plugin URI: https://app.accesslobby.com/developers/wordpress
 * Version: 0.2.0-beta.1
 * Requires at least: 6.9
 * Requires PHP: 8.3
 * Author: AccessLobby
 * License: GPL-2.0-or-later
 * Text Domain: accesslobby-sso
 * Domain Path: /languages
 * Update URI: https://app.accesslobby.com/downloads/wordpress
 */

defined( 'ABSPATH' ) || exit;

define( 'ACCESSLOBBY_WP_VERSION', '0.2.0-beta.1' );
define( 'ACCESSLOBBY_WP_FILE', __FILE__ );

require_once __DIR__ . '/autoload.php';
require_once __DIR__ . '/functions.php';

register_activation_hook( __FILE__, array( AccessLobby\WordPress\Plugin::class, 'activate' ) );
register_deactivation_hook( __FILE__, array( AccessLobby\WordPress\Plugin::class, 'deactivate' ) );
add_action(
	'plugins_loaded',
	static function () {
		AccessLobby\WordPress\Plugin::boot();
	}
);
