<?php
namespace AccessLobby\WordPress;

/** Public pages carry the sign-in mode, so pages stored before a settings change would show visitors the old one. */
final class PageCache {
	/** Clears the common page-cache plugins that are active. A host cache or CDN is the site owner's to clear. */
	public static function clear(): void {
		$clear = array(
			'wp_cache_clear_cache', // WP Super Cache.
			'rocket_clean_domain', // WP Rocket.
			'w3tc_flush_all', // W3 Total Cache.
			'sg_cachepress_purge_cache', // SiteGround Speed Optimizer.
		);
		foreach ( $clear as $function ) {
			if ( function_exists( $function ) ) {
				self::attempt( $function );
			}
		}
		self::attempt( static fn() => do_action( 'litespeed_purge_all' ) ); // phpcs:ignore WordPress.NamingConventions.PrefixAllGlobals.NonPrefixedHooknameFound -- LiteSpeed Cache's documented hook.
	}

	/** Another plugin's failure must not undo or hide a saved AccessLobby setting. */
	private static function attempt( callable $clear ): void {
		try {
			$clear();
		} catch ( \Throwable $error ) {
			unset( $error );
		}
	}
}
