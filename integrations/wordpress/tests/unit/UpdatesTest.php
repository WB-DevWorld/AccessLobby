<?php
use AccessLobby\WordPress\Updates;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class UpdatesTest extends TestCase {
	private static function valid(): array {
		return array(
			'contract'     => 'accesslobby.wordpress-plugin.v1',
			'version'      => '0.3.0',
			'package'      => 'https://app.accesslobby.com/downloads/wordpress/accesslobby-sso-0.3.0.zip',
			'sha256'       => str_repeat( 'a', 64 ),
			'requires'     => '6.9',
			'requires_php' => '8.3',
			'tested'       => '7.1',
			'notes'        => 'Fixture notes.',
		);
	}

	public function testPublishedManifestIsRead(): void {
		$this->assertSame( '0.3.0', Updates::manifest( self::valid() )['version'] ?? null );
	}

	public static function refused(): array {
		return array(
			'another contract'  => array( array( 'contract' => 'other' ) ),
			'another host'      => array( array( 'package' => 'https://example.test/downloads/wordpress/accesslobby-sso-0.3.0.zip' ) ),
			'plain http'        => array( array( 'package' => 'http://app.accesslobby.com/downloads/wordpress/accesslobby-sso-0.3.0.zip' ) ),
			'another version'   => array( array( 'package' => 'https://app.accesslobby.com/downloads/wordpress/accesslobby-sso-0.2.0.zip' ) ),
			'path climbing'     => array( array( 'version' => '0.3.0', 'package' => 'https://app.accesslobby.com/downloads/wordpress/../x/accesslobby-sso-0.3.0.zip' ) ),
			'no checksum'       => array( array( 'sha256' => '' ) ),
			'unreadable number' => array( array( 'version' => 'latest' ) ),
			'missing notes'     => array( array( 'notes' => null ) ),
		);
	}

	#[DataProvider( 'refused' )]
	public function testAnythingElseOffersNoUpdate( array $change ): void {
		$this->assertNull( Updates::manifest( array_merge( self::valid(), $change ) ) );
	}

	public function testNonArrayOffersNoUpdate(): void {
		$this->assertNull( Updates::manifest( 'latest' ) );
	}
}
