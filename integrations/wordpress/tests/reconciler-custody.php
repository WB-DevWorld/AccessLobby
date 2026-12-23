<?php
/** Real PHP reconciler/store/crypto; owned simulated WP, database and transport boundaries. */
namespace AccessLobby\WordPress {
	function time(): int { return $GLOBALS['alwp_clock']; }
}

namespace {
	use AccessLobby\WordPress\Config;
	use AccessLobby\WordPress\Http;
	use AccessLobby\WordPress\Reconciler;
	use AccessLobby\WordPress\Security;
	use AccessLobby\WordPress\Sessions;
	use AccessLobby\WordPress\Store;

	require __DIR__ . '/bootstrap.php';
	define( 'ARRAY_A', 'ARRAY_A' );
	define( 'ACCESSLOBBY_WP_VERSION', '0.2.0-beta.1' );
	$GLOBALS['alwp_clock'] = 2000000000;
	$GLOBALS['alwp_case'] = $argv[1] ?? '';
	$GLOBALS['alwp_cookie'] = 'owned-old-browser-cookie';
	$GLOBALS['alwp_current_token'] = 'owned-old-token';
	$GLOBALS['alwp_cookie_clears'] = 0;
	$GLOBALS['alwp_retired'] = array();
	$GLOBALS['alwp_active_tokens'] = array( 'owned-old-token' => true );
	$GLOBALS['alwp_requests'] = 0;

	function get_option( $name, $fallback = false ) {
		return 'accesslobby_sso' === $name ? array(
			'issuer' => 'https://iam.example.test/realms/test',
			'api' => 'https://api.example.test',
			'client_id' => 'wordpress-custody-fixture',
		) : $fallback;
	}
	function wp_get_session_token() { return $GLOBALS['alwp_current_token']; }
	function get_current_user_id() { return 7; }
	function wp_doing_cron() { return false; }
	function wp_doing_ajax() { return false; }
	function did_action( $name ) { return 0; }
	function do_action( $name, ...$args ) {}
	function wp_generate_uuid4() { return '00000000-0000-4000-8000-000000000002'; }
	function wp_clear_auth_cookie() {
		++$GLOBALS['alwp_cookie_clears'];
		// Applying this older HTTP response last would erase a fresh browser cookie.
		$GLOBALS['alwp_cookie'] = '';
	}
	function wp_logout() {
		WP_Session_Tokens::get_instance( 7 )->destroy( wp_get_session_token() );
		wp_clear_auth_cookie();
	}
	function is_wp_error( $response ) { return false; }
	function wp_remote_retrieve_response_code( $response ) { return $response['status']; }
	function wp_remote_retrieve_body( $response ) { return $response['body']; }
	function fresh_browser_sign_in(): void {
		$GLOBALS['alwp_cookie'] = 'owned-fresh-browser-cookie';
		$GLOBALS['alwp_active_tokens']['owned-fresh-token'] = true;
		$GLOBALS['alwp_db']->rows[ Security::fingerprint( 'owned-fresh-token' ) ] = $GLOBALS['alwp_fresh_row'];
	}
	function wp_safe_remote_request( $url, $args ) {
		++$GLOBALS['alwp_requests'];
		fresh_browser_sign_in();
		return 'invalid_capability' === $GLOBALS['alwp_case']
			? array( 'status' => 401, 'body' => '{"error":"invalid_peer_session"}' )
			: array( 'status' => 200, 'body' => '{"contract":"accesslobby.peer-session.v0.1","active":false}' );
	}

	final class wpdb {
		public string $prefix = 'owned_';
		public string $last_error = '';
		public array $rows = array();
		public array $args = array();
		public array $audit = array();
		public function prepare( $query, ...$args ) { $this->args = $args; return $query; }
		public function get_row( $query, $format ) { return $this->rows[ $this->args[1] ] ?? null; }
		public function update( $table, $data, $where ) {
			$key = $where['token_key'];
			if ( ! isset( $this->rows[ $key ] ) ) { return 0; }
			$this->rows[ $key ] = array_merge( $this->rows[ $key ], $data );
			return 1;
		}
		public function delete( $table, $where ) { unset( $this->rows[ $where['token_key'] ] ); return 1; }
		public function insert( $table, $data ) { $this->audit[] = $data; return 1; }
	}
	final class WP_Session_Tokens {
		public static function get_instance( $user ): self { return new self(); }
		public function get( $token ): array { return isset( $GLOBALS['alwp_active_tokens'][ $token ] ) ? array( 'accesslobby_sso' => true ) : array(); }
		public function verify( $token ): bool { return isset( $GLOBALS['alwp_active_tokens'][ $token ] ); }
		public function destroy( $token ): void {
			$GLOBALS['alwp_retired'][] = $token;
			unset( $GLOBALS['alwp_active_tokens'][ $token ] );
		}
	}

	if ( ! in_array( $GLOBALS['alwp_case'], array( 'inactive_reply', 'invalid_capability', 'missing_association', 'explicit_logout' ), true ) ) {
		throw new RuntimeException( 'Unknown owned fixture case' );
	}
	$now = $GLOBALS['alwp_clock'];
	$data = array( 'configuration' => Config::fingerprint( Config::get() ),
		'peer_session' => array( 'receipt' => str_repeat( 'a', 43 ), 'expiresAt' => $now + 600 ),
		'last_checked' => $now - 31, 'last_attempt' => $now - 31 );
	$old_key = Security::fingerprint( 'owned-old-token' );
	$fresh_key = Security::fingerprint( 'owned-fresh-token' );
	$db = new wpdb();
	$db->rows[ $old_key ] = array( 'token_key' => $old_key, 'user_id' => '7',
		'expires' => $now + 600, 'sealed_token' => Security::seal( $data ) );
	$fresh = $data;
	$fresh['last_checked'] = $now; $fresh['last_attempt'] = $now;
	$fresh['peer_session']['receipt'] = str_repeat( 'b', 43 );
	$GLOBALS['alwp_fresh_row'] = array( 'token_key' => $fresh_key, 'user_id' => '7',
		'expires' => $now + 600, 'sealed_token' => Security::seal( $fresh ) );
	$GLOBALS['alwp_db'] = $db;
	$store = new Store( $db );
	$reconciler = new Reconciler( $store, new Http() );

	if ( 'explicit_logout' === $GLOBALS['alwp_case'] ) {
		( new Sessions( $store ) )->local_logout();
		$result = 0;
		$passed = '' === $GLOBALS['alwp_cookie'] && 1 === $GLOBALS['alwp_cookie_clears'] &&
			array( 'owned-old-token' ) === $GLOBALS['alwp_retired'] && empty( $db->rows );
	} else {
		if ( 'missing_association' === $GLOBALS['alwp_case'] ) {
			unset( $db->rows[ $old_key ] );
			fresh_browser_sign_in();
		}
		$result = $reconciler->current_user( 7 );
		$old_denied = ! WP_Session_Tokens::get_instance( 7 )->verify( 'owned-old-token' );
		$GLOBALS['alwp_current_token'] = 'owned-fresh-token';
		$fresh_user = $reconciler->current_user( 7 );
		$passed = 0 === $result && $old_denied && array( 'owned-old-token' ) === $GLOBALS['alwp_retired'] &&
			! isset( $db->rows[ $old_key ] ) && isset( $db->rows[ $fresh_key ] ) &&
			$GLOBALS['alwp_fresh_row'] === $db->rows[ $fresh_key ] &&
			0 === $GLOBALS['alwp_cookie_clears'] && 'owned-fresh-browser-cookie' === $GLOBALS['alwp_cookie'] &&
			7 === $fresh_user && WP_Session_Tokens::get_instance( 7 )->verify( 'owned-fresh-token' );
	}
	echo json_encode( array( 'case' => $GLOBALS['alwp_case'], 'oldUser' => $result,
		'cookieClears' => $GLOBALS['alwp_cookie_clears'], 'requests' => $GLOBALS['alwp_requests'],
		'passed' => $passed ), JSON_THROW_ON_ERROR ) . "\n";
	exit( $passed ? 0 : 1 );
}
