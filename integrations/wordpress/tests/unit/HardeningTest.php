<?php
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/** Each case runs in its own PHP process so request constants (XMLRPC_REQUEST, REST_REQUEST, WP_CLI) differ per case. */
final class HardeningTest extends TestCase {
	public static function cases(): array {
		return array_map( static fn( $name ) => array( $name ), array(
			'xmlrpc_account_password', 'xmlrpc_application_password', 'xmlrpc_multicall_reuse', 'xmlrpc_other_user',
			'rest_account_password', 'rest_application_password', 'failed_passthrough', 'machine_auth_off',
			'cli_password', 'hybrid_xmlrpc_password', 'interactive_password',
			'revoked_marker', 'migrate_failure_enforced', 'migrate_failure_hybrid', 'registration_audit_failure',
			'owner_password_removes', 'owner_wrong_password_limited', 'owner_fresh_local_session', 'owner_sso_session_denied',
			'owner_stale_local_session_denied', 'owner_bad_nonce', 'admin_removes_other', 'admin_self_enforced_refused',
			'admin_requires_capability', 'cli_revoke_identity', 'cli_revoke_login', 'cli_list',
			'deleted_user_frees_identity', 'password_reset_hybrid_removes', 'password_reset_enforced_keeps',
			'password_reset_storage_failure', 'remove_audit_failure_keeps_link', 'link_notice',
			'notice_mail_failure', 'notice_audit_failure', 'unlinked_row_removable',
		) );
	}

	#[DataProvider( 'cases' )]
	public function testHardeningBoundary( string $case ): void {
		$process = proc_open( array( PHP_BINARY, dirname( __DIR__ ) . '/hardening.php', $case ),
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

	public function testUnknownCaseIsRefused(): void {
		$process = proc_open( array( PHP_BINARY, dirname( __DIR__ ) . '/hardening.php', 'not-a-case' ),
			array( 0 => array( 'pipe', 'r' ), 1 => array( 'pipe', 'w' ), 2 => array( 'pipe', 'w' ) ), $pipes );
		fclose( $pipes[0] ); stream_get_contents( $pipes[1] ); fclose( $pipes[1] ); stream_get_contents( $pipes[2] ); fclose( $pipes[2] );
		$this->assertSame( 2, proc_close( $process ) );
	}
}
