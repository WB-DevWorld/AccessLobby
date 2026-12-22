<?php
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class ReconcilerBoundaryTest extends TestCase {
	public static function boundaries(): array {
		return array_map( static fn( $name ) => array( $name ), array(
			'recent', 'valid_status', 'legacy', 'expired_recent', 'expired_throttled',
			'clock_rewound', 'attempt_in_future', 'grace_89', 'grace_90', 'grace_91',
			'expires_during_status', 'expires_during_failed_status', 'expires_during_final_write',
			'clock_rewinds_during_status',
			'status_missing_expiry', 'status_string_expiry', 'status_extends_expiry', 'status_expired',
			'status_missing_interval', 'status_invalid_interval', 'status_boolean_interval',
			'following_renews', 'following_heartbeat', 'following_idle_passed', 'following_idle_missing',
			'following_idle_too_long', 'following_other_contract',
			'status_invalid_within_grace', 'status_shortens_expiry', 'status_shortens_interval',
		) );
	}

	#[DataProvider( 'boundaries' )]
	public function testActualReconcilerHonorsReceiptAndClockBoundaries( string $case ): void {
		$process = proc_open( array( PHP_BINARY, dirname( __DIR__ ) . '/reconciler-boundaries.php', $case ),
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
