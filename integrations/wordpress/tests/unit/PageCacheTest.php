<?php
use AccessLobby\WordPress\PageCache;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;
use PHPUnit\Framework\TestCase;

#[RunTestsInSeparateProcesses]
final class PageCacheTest extends TestCase {
	public function test_one_failing_cache_plugin_does_not_stop_the_others(): void {
		$GLOBALS['alwp_cleared'] = array();
		eval( // Only this process sees these stand-ins for other plugins' functions.
			'function wp_cache_clear_cache() { throw new Error( "broken cache plugin" ); }
			function rocket_clean_domain() { $GLOBALS["alwp_cleared"][] = "rocket"; }
			if ( ! function_exists( "do_action" ) ) { function do_action( $hook ) { $GLOBALS["alwp_cleared"][] = $hook; } }'
		);
		PageCache::clear();
		self::assertSame( array( 'rocket', 'litespeed_purge_all' ), $GLOBALS['alwp_cleared'] );
	}
}
