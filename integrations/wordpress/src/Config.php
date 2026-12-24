<?php
namespace AccessLobby\WordPress;

final class Config {
	/** The AccessLobby services an administrator can choose by name instead of typing addresses. */
	private const SERVICES = array(
		'accesslobby' => array(
			'issuer' => 'https://accounts.accesslobby.com/realms/accesslobby-first-party',
			'api'    => 'https://api.accesslobby.com',
			'web'    => 'https://app.accesslobby.com',
		),
		'staging'     => array(
			'issuer' => 'https://stagingiam.accesslobby.com/realms/accesslobby-first-party',
			'api'    => 'https://stagingapi.accesslobby.com',
			'web'    => 'https://staging.accesslobby.com',
		),
	);

	/** Addresses of a named service, or null for "custom" and anything unknown. */
	public static function service( string $name ): ?array {
		return self::SERVICES[ $name ] ?? null;
	}

	/** Which named service these settings use. A new site starts with the live service. */
	public static function service_name( array $c ): string {
		if ( '' === $c['issuer'] && '' === $c['api'] ) {
			return 'accesslobby';
		}
		foreach ( self::SERVICES as $name => $service ) {
			if ( $c['issuer'] === $service['issuer'] && $c['api'] === $service['api'] ) {
				return $name;
			}
		}
		return 'custom';
	}

	/** AccessLobby's own website for these settings; empty when the service is not a named one. */
	public static function web( array $c ): string {
		return self::service( self::service_name( $c ) )['web'] ?? '';
	}

	public static function get(): array {
		return array_merge(
			array(
				'issuer'              => '',
				'api'                 => '',
				'client_id'           => '',
				'mode'                => 'hybrid',
				'jit'                 => false,
				'default_role'        => 'subscriber',
				'machine_auth'        => true,
				'migration_reference' => '',
				'ack_unlinked'        => false,
				'login_pages'         => array(),
			),
			(array) get_option( 'accesslobby_sso', array() )
		);
	}

	public static function fingerprint( array $c ): string {
		// Request-phase URL filters can add or remove only a trailing slash. That is not a configuration change.
		return self::digest( $c, untrailingslashit( site_url() ), untrailingslashit( home_url() ) );
	}

	/** Accept the canonical fingerprint and a session sealed before slash normalization. */
	public static function recognizes( array $c, string $stored ): bool {
		$site = site_url();
		$home = home_url();
		if ( hash_equals( self::digest( $c, $site, $home ), $stored ) ) {
			return true;
		}
		// Old sessions could independently spell either base URL with a slash.
		// Compare only spellings of these current URLs; real trust changes still fail.
		$site = untrailingslashit( $site );
		$home = untrailingslashit( $home );
		foreach ( array( $site, $site . '/' ) as $legacy_site ) {
			foreach ( array( $home, $home . '/' ) as $legacy_home ) {
				if ( hash_equals( self::digest( $c, $legacy_site, $legacy_home ), $stored ) ) {
					return true;
				}
			}
		}
		return false;
	}

	private static function digest( array $c, string $site, string $home ): string {
		return hash( 'sha256', wp_json_encode( array( $c['issuer'], $c['api'], $c['client_id'], $site, $home ) ) );
	}

	public static function validate( array $c ): void {
		Security::endpoint( $c['issuer'] );
		Security::endpoint( $c['api'] );
		Security::endpoint( site_url() );
		Security::endpoint( home_url() );
		if ( ! preg_match( '/^[a-z][a-z0-9_-]{2,79}$/D', $c['client_id'] ) || ! in_array( $c['mode'], array( 'hybrid', 'enforced' ), true ) ) {
			throw new Failure( 'invalid_configuration' );
		}
		if ( is_multisite() ) {
			throw new Failure( 'multisite_not_supported' );
		}
		$pages = $c['login_pages'] ?? array();
		if ( ! is_array( $pages ) || count( $pages ) > 50 ) {
			throw new Failure( 'invalid_login_pages' );
		}
		foreach ( $pages as $id ) {
			if ( ! is_int( $id ) || $id < 1 ) {
				throw new Failure( 'invalid_login_pages' );
			}
		}
		// The JIT role is not checked here. Every SSO start, callback and shared logout runs
		// this method, so another plugin adding a capability to subscriber/customer would
		// otherwise stop all sign-in, not only new-account creation. Store::resolve() checks
		// the role on the JIT path and validate_settings() checks it when an administrator saves.
	}

	/** Administrator-saved settings: the endpoint checks plus the JIT role when JIT is on. */
	public static function validate_settings( array $c ): void {
		self::validate( $c );
		if ( ! empty( $c['jit'] ) ) {
			self::safe_role( (string) $c['default_role'] );
		}
	}

	/** Whether JIT is on and its role currently fails the safety check. Never throws. */
	public static function jit_role_unsafe( array $c ): bool {
		if ( empty( $c['jit'] ) ) {
			return false;
		}
		try {
			self::safe_role( (string) $c['default_role'] );
			return false;
		} catch ( Failure $error ) {
			return true;
		}
	}

	public static function elevating_capability( string $capability ): bool {
		// Wordfence Login Security adds these to every role so a person can open their own
		// login-security screen and enroll their own second factor or passkey. They do not grant content,
		// user, shop, or settings management. This is not a firewall or cache allowlist.
		return ! in_array( $capability, array( 'read', 'level_0', 'wfls_show_login_security', 'wf2fa_activate_2fa_self', 'wfls_manage_passkey_self' ), true );
	}

	public static function safe_role( string $name ): void {
		$role = get_role( $name );
		if ( ! in_array( $name, array( 'subscriber', 'customer' ), true ) || ! $role ) {
			throw new Failure( 'unsafe_default_role' );
		}
		foreach ( $role->capabilities as $cap => $enabled ) {
			if ( $enabled && self::elevating_capability( $cap ) ) {
				throw new Failure( 'unsafe_default_role' );
			}
		}
	}

	public static function route( string $action ): string {
		return add_query_arg( 'action', 'al_' . $action, site_url( 'wp-login.php', 'login' ) );
	}
}
