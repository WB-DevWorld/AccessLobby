<?php
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class OidcCompletionTest extends TestCase {
	public static function boundaries(): array {
		return array_map( static fn( $name ) => array( $name ), array(
			'valid_legacy', 'valid_receipt', 'id_just_expired', 'access_just_expired',
			'id_expires_during_identity', 'access_expires_during_entry',
			'receipt_expires_during_entry', 'clock_rewinds_during_entry',
			'following_valid', 'following_too_long', 'following_without_idle', 'following_idle_too_long',
			'entry_denied', 'entry_unknown_refusal',
		) );
	}

	#[DataProvider( 'boundaries' )]
	public function testOidcCompletionRefusesExpiredProofBeforeLocalMapping( string $case ): void {
		$process = proc_open( array( PHP_BINARY, dirname( __DIR__ ) . '/oidc-completion.php', $case ),
			array( 0 => array( 'pipe', 'r' ), 1 => array( 'pipe', 'w' ), 2 => array( 'pipe', 'w' ) ), $pipes );
		$this->assertIsResource( $process );
		fclose( $pipes[0] );
		$output = stream_get_contents( $pipes[1] ); fclose( $pipes[1] );
		$errors = stream_get_contents( $pipes[2] ); fclose( $pipes[2] );
		$status = proc_close( $process );
		$this->assertSame( 0, $status, $output . $errors );
		$result = json_decode( $output, true, 16, JSON_THROW_ON_ERROR );
		$this->assertTrue( $result['passed'] );
	}
}
