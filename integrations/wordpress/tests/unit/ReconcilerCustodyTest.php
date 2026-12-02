<?php
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class ReconcilerCustodyTest extends TestCase {
	public static function boundaries(): array {
		return array_map( static fn( $name ) => array( $name ),
			array( 'inactive_reply', 'invalid_capability', 'missing_association', 'explicit_logout' ) );
	}

	#[DataProvider( 'boundaries' )]
	public function testAutomaticRetirementPreservesFreshCookiesWhileExplicitLogoutStillClears( string $case ): void {
		$process = proc_open( array( PHP_BINARY, dirname( __DIR__ ) . '/reconciler-custody.php', $case ),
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
