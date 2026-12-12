<?php
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class ControllerLocalProofTest extends TestCase {
	public static function boundaries(): array {
		return array_map( static fn( $name ) => array( $name ), array(
			'link_valid', 'unlink_valid', 'link_expires', 'unlink_expires', 'link_revoked', 'unlink_revoked', 'unlink_demoted',
		) );
	}

	#[DataProvider( 'boundaries' )]
	public function testControllerRechecksLocalProofAfterOidcBeforeMapping( string $case ): void {
		$process = proc_open( array( PHP_BINARY, dirname( __DIR__ ) . '/controller-local-proof.php', $case ),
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
