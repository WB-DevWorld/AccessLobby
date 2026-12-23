<?php
/** Owned process fixture: real Controller/OIDC/store entry, simulated WordPress transport and local-session state. */
namespace AccessLobby\WordPress {

	function time(): int {
		return $GLOBALS['alwp_clock'];
	}
}

namespace {
	use AccessLobby\WordPress\Config;
	use AccessLobby\WordPress\Controller;
	use AccessLobby\WordPress\Failure;
	use AccessLobby\WordPress\Http;
	use AccessLobby\WordPress\Oidc;
	use AccessLobby\WordPress\Security;
	use AccessLobby\WordPress\Sessions;
	use AccessLobby\WordPress\Store;
	use AccessLobby\WordPress\TokenValidator;
	use AccessLobby\WordPress\Vendor\JWT\JWT;

	require __DIR__ . '/bootstrap.php';
	// An optional independently staged original Controller enables a real before/fixed comparison.
	// It is never used by the plugin or the default mandatory test path.
	if ( isset( $argv[2] ) ) { require $argv[2]; }
	define( 'ARRAY_A', 'ARRAY_A' );
	define( 'DB_NAME', 'owned-local-proof' );
	$GLOBALS['alwp_case'] = $argv[1] ?? '';
	$GLOBALS['alwp_clock'] = time();
	$GLOBALS['alwp_started'] = $GLOBALS['alwp_clock'];
	$GLOBALS['alwp_transients'] = array();
	$GLOBALS['alwp_local_token'] = 'owned-existing-wordpress-token';
	$GLOBALS['alwp_local_valid_until'] = $GLOBALS['alwp_clock'] + 60;
	$GLOBALS['alwp_local_revoked'] = false;
	$GLOBALS['alwp_local_verifications'] = 0;
	$GLOBALS['alwp_identity_requests'] = 0;
	$GLOBALS['alwp_entry_requests'] = 0;
	$GLOBALS['alwp_mapping_entries'] = 0;

	function get_option( $name, $fallback = false ) {
		return 'accesslobby_sso' === $name ? array(
			'issuer' => 'https://iam.example.test/realms/owned', 'api' => 'https://api.example.test',
			'client_id' => 'wordpress-fixture',
		) : $fallback;
	}
	function is_multisite() { return false; }
	function is_ssl() { return true; }
	function get_role( $name ) { return (object) array( 'capabilities' => array( 'read' => true ) ); }
	function get_transient( $key ) { return $GLOBALS['alwp_transients'][ $key ] ?? false; }
	function set_transient( $key, $value, $seconds ) { $GLOBALS['alwp_transients'][ $key ] = $value; }
	function wp_generate_uuid4() { return '00000000-0000-4000-8000-000000000001'; }
	function add_query_arg( $name, $value, $url ) { return $url . '?' . http_build_query( array( $name => $value ) ); }
	function is_wp_error( $response ) { return false; }
	function wp_remote_retrieve_response_code( $response ) { return $response['status']; }
	function wp_remote_retrieve_body( $response ) { return $response['body']; }
	function wp_get_session_token() { return $GLOBALS['alwp_local_token']; }
	function get_current_user_id() { return 7; }
	function is_user_logged_in() { return true; }
	// Disconnecting is an administrator control; the demoted case loses the role during upstream I/O.
	function current_user_can( $capability ) { return 'manage_options' === $capability && 'unlink_demoted' !== $GLOBALS['alwp_case']; }
	function wp_unslash( $value ) { return $value; }
	function wp_safe_remote_request( $url, $args ) {
		$c = Config::get();
		$case = $GLOBALS['alwp_case'];
		if ( str_ends_with( $url, '/.well-known/openid-configuration' ) ) {
			$data = array( 'issuer' => $c['issuer'], 'code_challenge_methods_supported' => array( 'S256' ),
				'id_token_signing_alg_values_supported' => array( 'RS256' ),
				'authorization_endpoint' => $c['issuer'] . '/auth', 'token_endpoint' => $c['issuer'] . '/token',
				'jwks_uri' => $c['issuer'] . '/jwks', 'end_session_endpoint' => $c['issuer'] . '/logout' );
		} elseif ( str_ends_with( $url, '/jwks' ) ) {
			$data = $GLOBALS['alwp_jwks'];
		} elseif ( str_ends_with( $url, '/token' ) ) {
			$data = $GLOBALS['alwp_tokens'];
		} elseif ( str_ends_with( $url, '/v1/consumer-capabilities' ) ) {
			$data = array( 'peerSessions' => 'accesslobby.peer-session.v0.1' );
		} elseif ( str_ends_with( $url, '/v1/me' ) ) {
			++$GLOBALS['alwp_identity_requests'];
			if ( str_ends_with( $case, '_expires' ) ) { $GLOBALS['alwp_clock'] += 3; }
			$data = array( 'contract' => 'accesslobby.identity.v0.1',
				'person' => array( 'id' => '00000000-0000-4000-8000-000000000001', 'status' => 'active' ) );
		} elseif ( str_ends_with( $url, '/v1/application-entry' ) ) {
			++$GLOBALS['alwp_entry_requests'];
			if ( str_ends_with( $case, '_revoked' ) ) { $GLOBALS['alwp_local_revoked'] = true; }
			$data = array( 'contract' => 'accesslobby.app-entry.v0.1', 'admitted' => true,
				'clientId' => $c['client_id'], 'applicationId' => 'owned-application' );
		} else {
			throw new \RuntimeException( 'Unexpected owned fixture request' );
		}
		return array( 'status' => 200, 'body' => json_encode( $data, JSON_THROW_ON_ERROR ) );
	}

	final class WP_Session_Tokens {
		public static function get_instance( $user ): self { return new self(); }
		public function verify( $token ): bool {
			++$GLOBALS['alwp_local_verifications'];
			return $token === $GLOBALS['alwp_local_token'] && ! $GLOBALS['alwp_local_revoked'] &&
				$GLOBALS['alwp_local_valid_until'] > $GLOBALS['alwp_clock'];
		}
	}
	final class OwnedMappingBoundary extends \RuntimeException {}
	final class wpdb {
		public string $prefix = 'owned_';
		public string $last_error = '';
		public array $flow = array();
		public function prepare( $query, ...$args ) { return $query; }
		public function get_row( $query, $format ) { return $this->flow; }
		public function delete( $table, $where ) { return 1; }
		public function get_var( $query ) {
			++$GLOBALS['alwp_mapping_entries'];
			throw new OwnedMappingBoundary( 'owned local mapping entry reached' );
		}
	}

	$case = $GLOBALS['alwp_case'];
	if ( ! in_array( $case, array( 'link_valid', 'unlink_valid', 'link_expires', 'unlink_expires', 'link_revoked', 'unlink_revoked', 'unlink_demoted' ), true ) ) {
		throw new \RuntimeException( 'Unknown owned fixture case' );
	}
	$c = Config::get();
	$started = $GLOBALS['alwp_started'];
	if ( str_ends_with( $case, '_expires' ) ) { $GLOBALS['alwp_local_valid_until'] = $started + 2; }
	$state = str_repeat( 'a', 43 );
	$bind = str_repeat( 'b', 43 );
	$flow = array( 'configuration' => Config::fingerprint( $c ), 'binding' => hash( 'sha256', $bind ),
		'local_user' => 7, 'local_session' => Security::fingerprint( wp_get_session_token() ),
		'nonce' => 'owned-nonce', 'verifier' => 'owned-verifier', 'started' => $started,
		'intent' => str_starts_with( $case, 'unlink_' ) ? 'unlink' : 'link' );
	$db = new wpdb();
	$db->flow = array( 'state_key' => hash( 'sha256', $state ), 'payload' => Security::seal( $flow ) );
	$_SERVER['REQUEST_METHOD'] = 'GET';
	$_REQUEST = array( 'state' => $state, 'code' => 'owned-code' );
	$_COOKIE = array( 'alwp_' . substr( hash( 'sha256', site_url() . $state ), 0, 24 ) => $bind );
	$key = openssl_pkey_new( array( 'private_key_bits' => 2048 ) );
	openssl_pkey_export( $key, $private );
	$rsa = openssl_pkey_get_details( $key )['rsa'];
	$b64 = static fn( $value ) => rtrim( strtr( base64_encode( $value ), '+/', '-_' ), '=' );
	$GLOBALS['alwp_jwks'] = array( 'keys' => array( array( 'kid' => 'owned-local-proof', 'kty' => 'RSA', 'alg' => 'RS256',
		'use' => 'sig', 'n' => $b64( $rsa['n'] ), 'e' => $b64( $rsa['e'] ) ) ) );
	$id = array( 'iss' => $c['issuer'], 'aud' => $c['client_id'], 'iat' => $started - 1, 'exp' => $started + 60,
		'sub' => 'owned-human', 'sid' => 'owned-browser', 'nonce' => 'owned-nonce', 'auth_time' => $started );
	$access = $id; $access['aud'] = 'accesslobby-api'; $access['azp'] = $c['client_id'];
	$GLOBALS['alwp_tokens'] = array( 'token_type' => 'Bearer',
		'id_token' => JWT::encode( $id, $private, 'RS256', 'owned-local-proof' ),
		'access_token' => JWT::encode( $access, $private, 'RS256', 'owned-local-proof' ) );
	JWT::$timestamp = $started;
	$store = new Store( $db );
	$controller = new Controller( $store, new Oidc( new Http(), new TokenValidator() ), new Sessions( $store ) );
	$error_code = null;
	try {
		( new \ReflectionMethod( Controller::class, 'callback' ) )->invoke( $controller );
	} catch ( OwnedMappingBoundary $error ) {
		$error_code = 'owned_mapping_boundary';
	} catch ( Failure $error ) {
		$error_code = $error->getMessage();
	}
	$positive = str_ends_with( $case, '_valid' );
	$expected = 'unlink_demoted' === $case ? 'administrator_required' : 'invalid_local_proof';
	$passed = 1 === $GLOBALS['alwp_identity_requests'] && 1 === $GLOBALS['alwp_entry_requests'] &&
		2 === $GLOBALS['alwp_local_verifications'] && ( $positive
		? 'owned_mapping_boundary' === $error_code && 1 === $GLOBALS['alwp_mapping_entries']
		: $expected === $error_code && 0 === $GLOBALS['alwp_mapping_entries'] );
	echo json_encode( array( 'case' => $case, 'passed' => $passed, 'error' => $error_code,
		'localVerifications' => $GLOBALS['alwp_local_verifications'], 'mappingEntries' => $GLOBALS['alwp_mapping_entries'],
		'identityRequests' => $GLOBALS['alwp_identity_requests'], 'entryRequests' => $GLOBALS['alwp_entry_requests'] ), JSON_THROW_ON_ERROR ) . "\n";
	exit( $passed ? 0 : 1 );
}
