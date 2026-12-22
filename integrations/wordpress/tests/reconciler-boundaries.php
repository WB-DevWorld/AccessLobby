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
	function wp_doing_ajax() { return 'following_heartbeat' === $GLOBALS['alwp_case']; }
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
		$GLOBALS['alwp_activity'] = $args['headers']['x-accesslobby-session-activity'] ?? '';
		$body = array( 'contract' => 'accesslobby.peer-session.v0.1', 'active' => true,
			'expiresAt' => $GLOBALS['alwp_status_expiry'], 'checkAfterSeconds' => 30 );
		if ( str_starts_with( $case, 'following_' ) ) {
			$body['contract'] = 'accesslobby.peer-session.v0.2';
			$body['idleExpiresAt'] = $GLOBALS['alwp_clock'] + 7200;
			if ( 'following_idle_missing' === $case ) { unset( $body['idleExpiresAt'] ); }
			if ( 'following_idle_too_long' === $case ) { $body['idleExpiresAt'] += 3600; }
			if ( 'following_other_contract' === $case ) { $body['contract'] = 'accesslobby.peer-session.v0.1'; }
		}
		if ( 'status_missing_expiry' === $case || 'status_invalid_within_grace' === $case ) { unset( $body['expiresAt'] ); }
		if ( 'status_string_expiry' === $case ) { $body['expiresAt'] = (string) $body['expiresAt']; }
		if ( 'status_extends_expiry' === $case ) { ++$body['expiresAt']; }
		if ( 'status_expired' === $case ) { $body['expiresAt'] = $GLOBALS['alwp_clock']; }
		if ( 'status_missing_interval' === $case ) { unset( $body['checkAfterSeconds'] ); }
		if ( 'status_invalid_interval' === $case ) { $body['checkAfterSeconds'] = 31; }
		if ( 'status_boolean_interval' === $case ) { $body['checkAfterSeconds'] = true; }
		if ( 'status_shortens_expiry' === $case ) { $body['expiresAt'] = $GLOBALS['alwp_clock'] + 2; }
		if ( 'status_shortens_interval' === $case ) {
			$body['checkAfterSeconds'] = 1;
			if ( $GLOBALS['alwp_requests'] > 1 ) { throw new \RuntimeException( 'owned fixture service unavailable' ); }
		}
		return array( 'status' => 200, 'body' => json_encode( $body, JSON_THROW_ON_ERROR ) );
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
		case 'status_missing_expiry':
		case 'status_string_expiry':
		case 'status_extends_expiry':
		case 'status_expired':
		case 'status_missing_interval':
		case 'status_invalid_interval':
		case 'status_boolean_interval':
			$data['last_checked'] = $now - 90; $requests = 1; break;
		case 'status_invalid_within_grace':
			$data['last_checked'] = $now - 89; $expected = 7; $requests = 1; break;
		case 'status_shortens_expiry':
		case 'status_shortens_interval':
			$expected = 7; $requests = 1; break;
		case 'following_renews':
		case 'following_heartbeat':
			$expected = 7; $requests = 1; break;
		case 'following_idle_passed':
			$data['last_checked'] = $now - 5; $data['last_attempt'] = $now - 5; break;
		case 'following_idle_missing':
		case 'following_idle_too_long':
		case 'following_other_contract':
			$data['last_checked'] = $now - 90; $requests = 1; break;
		default: throw new \RuntimeException( 'Unknown owned fixture case' );
	}
	if ( str_starts_with( $GLOBALS['alwp_case'], 'following_' ) ) {
		$data['peer_session'] = array( 'contract' => 'accesslobby.peer-session.v0.2', 'receipt' => str_repeat( 'a', 43 ),
			'expiresAt' => $now + 40000, 'idleExpiresAt' => $now + ( 'following_idle_passed' === $GLOBALS['alwp_case'] ? 0 : 60 ) );
		if ( 'following_heartbeat' === $GLOBALS['alwp_case'] ) { $_REQUEST['action'] = 'heartbeat'; }
	}
	$GLOBALS['alwp_status_expiry'] = $data['peer_session']['expiresAt'] ?? $now + 600;
	$db = new wpdb();
	$db->row = array( 'token_key' => Security::fingerprint( wp_get_session_token() ),
		'user_id' => '7', 'expires' => $now + 600, 'sealed_token' => Security::seal( $data ) );
	$result = ( new Reconciler( new Store( $db ), new Http() ) )->current_user( 7 );
	$initial_requests = $GLOBALS['alwp_requests'];
	$passed = $expected === $result && $requests === $initial_requests;
	$followup = null;
	if ( 'status_invalid_within_grace' === $GLOBALS['alwp_case'] ) {
		$after = Security::open( $db->row['sealed_token'] );
		$preserved = $after['last_checked'] === $now - 89;
		$GLOBALS['alwp_clock'] += 2;
		$next = ( new Reconciler( new Store( $db ), new Http() ) )->current_user( 7 );
		$followup = array( 'user' => $next, 'requests' => $GLOBALS['alwp_requests'], 'lastCheckPreserved' => $preserved );
		$passed = $passed && $preserved && 0 === $next;
	}
	if ( in_array( $GLOBALS['alwp_case'], array( 'status_shortens_expiry', 'status_shortens_interval' ), true ) ) {
		$GLOBALS['alwp_clock'] += 2;
		$next = ( new Reconciler( new Store( $db ), new Http() ) )->current_user( 7 );
		$followup = array( 'user' => $next, 'requests' => $GLOBALS['alwp_requests'] );
		$passed = $passed && ( 'status_shortens_expiry' === $GLOBALS['alwp_case']
			? 0 === $next && 1 === $GLOBALS['alwp_requests']
			: 7 === $next && 2 === $GLOBALS['alwp_requests'] );
	}
	if ( in_array( $GLOBALS['alwp_case'], array( 'following_renews', 'following_heartbeat' ), true ) ) {
		$after = Security::open( $db->row['sealed_token'] )['peer_session'];
		$passed = $passed && $now + 7200 === $after['idleExpiresAt'] && $now + 40000 === $after['expiresAt'] &&
			( 'following_heartbeat' === $GLOBALS['alwp_case'] ? 'background' : '' ) === $GLOBALS['alwp_activity'];
	}
	echo json_encode( array( 'case' => $GLOBALS['alwp_case'], 'expectedUser' => $expected,
		'actualUser' => $result, 'expectedRequests' => $requests, 'actualRequests' => $initial_requests, 'followup' => $followup,
		'passed' => $passed ), JSON_THROW_ON_ERROR ) . "\n";
	exit( $passed ? 0 : 1 );
}
