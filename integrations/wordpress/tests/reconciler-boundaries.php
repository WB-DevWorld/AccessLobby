<?php
/** Owned process fixture: real reconciler/store/crypto, simulated WP/database/HTTP boundaries. */
namespace AccessLobby\WordPress {

	function time(): int {
		return $GLOBALS['alwp_clock'];
	}
}

namespace {
	use AccessLobby\WordPress\Config;
	use AccessLobby\WordPress\Http;
	use AccessLobby\WordPress\Reconciler;
	use AccessLobby\WordPress\Security;
	use AccessLobby\WordPress\Store;

	require __DIR__ . '/bootstrap.php';
	define( 'ARRAY_A', 'ARRAY_A' );
	$GLOBALS['alwp_clock'] = 2000000000;
	$GLOBALS['alwp_requests'] = 0;
	$GLOBALS['alwp_retired'] = array();
	$GLOBALS['alwp_case'] = $argv[1] ?? '';

	function get_option( $name, $fallback = false ) {
		return 'accesslobby_sso' === $name ? array(
			'issuer' => 'https://iam.example.test/realms/test',
			'api' => 'https://api.example.test',
			'client_id' => 'wordpress-fixture',
		) : $fallback;
	}
	function wp_get_session_token() { return 'owned-wordpress-token'; }
	function wp_doing_cron() { return false; }
	function did_action( $name ) { return 0; }
	function wp_generate_uuid4() { return '00000000-0000-4000-8000-000000000001'; }
	function wp_clear_auth_cookie() {}
	function is_wp_error( $response ) { return false; }
	function wp_remote_retrieve_response_code( $response ) { return $response['status']; }
	function wp_remote_retrieve_body( $response ) { return $response['body']; }
	function wp_safe_remote_request( $url, $args ) {
		++$GLOBALS['alwp_requests'];
		$case = $GLOBALS['alwp_case'];
		if ( in_array( $case, array( 'expires_during_status', 'expires_during_failed_status' ), true ) ) {
			$GLOBALS['alwp_clock'] += 5;
		}
		if ( 'clock_rewinds_during_status' === $case ) {
			$GLOBALS['alwp_clock'] -= 5;
		}
		if ( in_array( $case, array( 'grace_89', 'grace_90', 'grace_91', 'expires_during_failed_status' ), true ) ) {
			throw new \RuntimeException( 'owned fixture service unavailable' );
		}
		return array( 'status' => 200, 'body' => json_encode( array(
			'contract' => 'accesslobby.peer-session.v0.1', 'active' => true,
		), JSON_THROW_ON_ERROR ) );
	}

	final class wpdb {
		public string $prefix = 'owned_';
		public string $last_error = '';
		public array $row = array();
		public array $audit = array();
		public function prepare( $query, ...$args ) { return $query; }
		public function get_row( $query, $format ) { return $this->row; }
		public function update( $table, $data, $where ) {
			$this->row = array_merge( $this->row, $data );
			if ( 'expires_during_final_write' === $GLOBALS['alwp_case'] && $GLOBALS['alwp_requests'] > 0 ) {
				$GLOBALS['alwp_clock'] += 5;
			}
			return 1;
		}
		public function delete( $table, $where ) { $this->row = array(); return 1; }
		public function insert( $table, $data ) { $this->audit[] = $data; return 1; }
	}
	final class WP_Session_Tokens {
		public static function get_instance( $user ): self { return new self(); }
		public function destroy( $token ): void { $GLOBALS['alwp_retired'][] = $token; }
	}

	$now = $GLOBALS['alwp_clock'];
	$peer = array( 'receipt' => str_repeat( 'a', 43 ), 'expiresAt' => $now + 600 );
	$data = array( 'configuration' => Config::fingerprint( Config::get() ), 'peer_session' => $peer,
		'last_checked' => $now - 31, 'last_attempt' => $now - 31 );
	$expected = 0;
	$requests = 0;
	switch ( $GLOBALS['alwp_case'] ) {
		case 'recent':
			$data['last_checked'] = $now - 5; $data['last_attempt'] = $now - 5; $expected = 7; break;
		case 'valid_status':
			$expected = 7; $requests = 1; break;
		case 'legacy':
			$data['peer_session'] = null; $expected = 7; break;
		case 'expired_recent':
			$data['peer_session']['expiresAt'] = $now;
			$data['last_checked'] = $now - 5; $data['last_attempt'] = $now - 5; break;
		case 'expired_throttled':
			$data['peer_session']['expiresAt'] = $now - 1;
			$data['last_checked'] = $now - 60; $data['last_attempt'] = $now - 2; break;
		case 'clock_rewound':
			$data['last_checked'] = $now + 5; $data['last_attempt'] = $now + 5; break;
		case 'attempt_in_future':
			$data['last_attempt'] = $now + 5; break;
		case 'grace_89':
			$data['last_checked'] = $now - 89; $expected = 7; $requests = 1; break;
		case 'grace_90':
			$data['last_checked'] = $now - 90; $requests = 1; break;
		case 'grace_91':
			$data['last_checked'] = $now - 91; $requests = 1; break;
		case 'expires_during_status':
		case 'expires_during_failed_status':
		case 'expires_during_final_write':
			$data['peer_session']['expiresAt'] = $now + 4; $requests = 1; break;
		case 'clock_rewinds_during_status':
			$requests = 1; break;
		default: throw new \RuntimeException( 'Unknown owned fixture case' );
	}
	$db = new wpdb();
	$db->row = array( 'token_key' => Security::fingerprint( wp_get_session_token() ),
		'user_id' => '7', 'expires' => $now + 600, 'sealed_token' => Security::seal( $data ) );
	$result = ( new Reconciler( new Store( $db ), new Http() ) )->current_user( 7 );
	$passed = $expected === $result && $requests === $GLOBALS['alwp_requests'];
	echo json_encode( array( 'case' => $GLOBALS['alwp_case'], 'expectedUser' => $expected,
		'actualUser' => $result, 'expectedRequests' => $requests, 'actualRequests' => $GLOBALS['alwp_requests'],
		'passed' => $passed ), JSON_THROW_ON_ERROR ) . "\n";
	exit( $passed ? 0 : 1 );
}
