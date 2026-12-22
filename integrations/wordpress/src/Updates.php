<?php
namespace AccessLobby\WordPress;

/**
 * New versions come from AccessLobby's own website, never from WordPress.org: the plugin's
 * Update URI stops a stranger's plugin of the same name from replacing this one. WordPress shows
 * the update as usual and an administrator installs it. The file must match its published checksum.
 */
final class Updates {
	public const HOST     = 'app.accesslobby.com';
	public const MANIFEST = 'https://app.accesslobby.com/downloads/wordpress/latest.json';
	public const GUIDE    = 'https://app.accesslobby.com/developers/wordpress';
	private const PACKAGE = '~^https://app\.accesslobby\.com/downloads/wordpress/accesslobby-sso-([0-9A-Za-z.\-]{1,40})\.zip$~D';

	public static function register(): void {
		add_filter( 'update_plugins_' . self::HOST, array( self::class, 'check' ), 10, 3 );
		add_filter( 'plugins_api', array( self::class, 'details' ), 10, 3 );
		add_filter( 'upgrader_pre_download', array( self::class, 'download' ), 10, 2 );
	}

	/** @return array{version: string, package: string, sha256: string, requires: string, requires_php: string, tested: string, notes: string}|null */
	public static function manifest( mixed $data ): ?array {
		if ( ! is_array( $data ) || 'accesslobby.wordpress-plugin.v1' !== ( $data['contract'] ?? null ) ) {
			return null;
		}
		foreach ( array( 'version', 'package', 'sha256', 'requires', 'requires_php', 'tested', 'notes' ) as $key ) {
			if ( ! is_string( $data[ $key ] ?? null ) || strlen( $data[ $key ] ) > 2000 ) {
				return null;
			}
		}
		if ( ! preg_match( '/^\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?$/D', $data['version'] ) || ! preg_match( '/^[0-9a-f]{64}$/D', $data['sha256'] ) ||
			! preg_match( self::PACKAGE, $data['package'], $match ) || $match[1] !== $data['version'] ) {
			return null;
		}
		return array_intersect_key( $data, array_flip( array( 'version', 'package', 'sha256', 'requires', 'requires_php', 'tested', 'notes' ) ) );
	}

	private static function latest(): ?array {
		try {
			return self::manifest( ( new Http() )->json( self::MANIFEST ) );
		} catch ( \Throwable $error ) {
			return null;
		}
	}

	/** WordPress compares the version itself, also with an automatic-update choice made by the administrator. */
	public static function check( mixed $update, array $plugin_data, string $plugin_file ): mixed {
		if ( plugin_basename( ACCESSLOBBY_WP_FILE ) !== $plugin_file ) {
			return $update;
		}
		$latest = self::latest();
		return null === $latest ? $update : array(
			'id'           => self::MANIFEST,
			'slug'         => 'accesslobby-sso',
			'version'      => $latest['version'],
			'url'          => self::GUIDE,
			'package'      => $latest['package'],
			'tested'       => $latest['tested'],
			'requires'     => $latest['requires'],
			'requires_php' => $latest['requires_php'],
		);
	}

	public static function details( mixed $result, string $action, mixed $args ): mixed {
		if ( 'plugin_information' !== $action || ! is_object( $args ) || 'accesslobby-sso' !== ( $args->slug ?? '' ) ) {
			return $result;
		}
		$latest = self::latest();
		return (object) array(
			'name'          => 'AccessLobby SSO for WordPress',
			'slug'          => 'accesslobby-sso',
			'version'       => $latest['version'] ?? ACCESSLOBBY_WP_VERSION,
			'author'        => 'AccessLobby',
			'homepage'      => self::GUIDE,
			'requires'      => $latest['requires'] ?? '',
			'requires_php'  => $latest['requires_php'] ?? '',
			'tested'        => $latest['tested'] ?? '',
			'download_link' => $latest['package'] ?? '',
			'sections'      => array(
				'changelog' => '<p>' . esc_html( $latest['notes'] ?? __( 'The release notes could not be loaded. Try again later.', 'accesslobby-sso' ) ) . '</p>',
			),
		);
	}

	/** Refuse a package that is not the published file. Other plugins' downloads are not touched. */
	public static function download( mixed $reply, mixed $package ): mixed {
		if ( false !== $reply || ! is_string( $package ) || ! preg_match( self::PACKAGE, $package ) ) {
			return $reply;
		}
		$latest = self::latest();
		if ( null === $latest || $latest['package'] !== $package ) {
			return new \WP_Error( 'accesslobby_update_unavailable', __( 'The AccessLobby plugin update could not be confirmed. Nothing was installed. Try again later.', 'accesslobby-sso' ) );
		}
		$file = download_url( $package, 120 );
		if ( is_wp_error( $file ) ) {
			return $file;
		}
		if ( ! hash_equals( $latest['sha256'], (string) hash_file( 'sha256', $file ) ) ) {
			wp_delete_file( $file );
			return new \WP_Error( 'accesslobby_update_mismatch', __( 'The AccessLobby plugin update did not match its published checksum. Nothing was installed. Try again later.', 'accesslobby-sso' ) );
		}
		return $file;
	}
}
