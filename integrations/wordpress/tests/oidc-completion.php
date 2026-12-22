<?php
/** Owned process fixture: real JWT/OIDC/HTTP code, simulated WordPress transport and clock. */
namespace AccessLobby\WordPress {

	function time(): int {
		return $GLOBALS['alwp_clock'];
	}
}

namespace {
	use AccessLobby\WordPress\Config;
	use AccessLobby\WordPress\Failure;
	use AccessLobby\WordPress\Http;
	use AccessLobby\WordPress\Oidc;
	use AccessLobby\WordPress\TokenValidator;
	use AccessLobby\WordPress\Vendor\JWT\JWT;

	require __DIR__ . '/bootstrap.php';
	$GLOBALS['alwp_clock'] = time();
	$GLOBALS['alwp_started'] = $GLOBALS['alwp_clock'];
	$GLOBALS['alwp_case'] = $argv[1] ?? '';
	$GLOBALS['alwp_transients'] = array();
	$GLOBALS['alwp_identity_requests'] = 0;
	$GLOBALS['alwp_entry_requests'] = 0;

	function get_option( $name, $fallback = false ) {
		return 'accesslobby_sso' === $name ? array(
			'issuer' => 'https://iam.example.test/realms/owned',
			'api' => 'https://api.example.test',
			'client_id' => 'wordpress-fixture',
		) : $fallback;
	}
	function is_multisite() { return false; }
	function get_role( $name ) { return (object) array( 'capabilities' => array( 'read' => true ) ); }
	function get_transient( $key ) { return $GLOBALS['alwp_transients'][ $key ] ?? false; }
	function set_transient( $key, $value, $seconds ) { $GLOBALS['alwp_transients'][ $key ] = $value; }
	function wp_generate_uuid4() { return '00000000-0000-4000-8000-000000000001'; }
	function add_query_arg( $name, $value, $url ) { return $url . '?' . http_build_query( array( $name => $value ) ); }
	function is_wp_error( $response ) { return false; }
	function wp_remote_retrieve_response_code( $response ) { return $response['status']; }
	function wp_remote_retrieve_body( $response ) { return $response['body']; }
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
			if ( str_starts_with( $case, 'following_' ) ) {
				$data['peerSessionVersions'] = array( 'accesslobby.peer-session.v0.1', 'accesslobby.peer-session.v0.2' );
			}
		} elseif ( str_ends_with( $url, '/v1/me' ) ) {
			$wanted = str_starts_with( $case, 'following_' ) ? '2' : '1';
			if ( $wanted !== $args['headers']['x-accesslobby-session-receipt'] ) {
				throw new \RuntimeException( 'Wrong receipt version requested' );
			}
			++$GLOBALS['alwp_identity_requests'];
			if ( 'id_expires_during_identity' === $case ) { $GLOBALS['alwp_clock'] += 3; }
			$data = array( 'contract' => 'accesslobby.identity.v0.1',
				'person' => array( 'id' => '00000000-0000-4000-8000-000000000001', 'status' => 'active' ) );
			if ( in_array( $case, array( 'valid_receipt', 'receipt_expires_during_entry' ), true ) ) {
				$data['peerSession'] = array( 'contract' => 'accesslobby.peer-session.v0.1',
					'receipt' => str_repeat( 'a', 43 ), 'expiresAt' => $GLOBALS['alwp_started'] +
					( 'valid_receipt' === $case ? 45 : 2 ), 'checkAfterSeconds' => 30, 'offlineGraceSeconds' => 90 );
			}
			if ( str_starts_with( $case, 'following_' ) ) {
				$data['peerSession'] = array( 'contract' => 'accesslobby.peer-session.v0.2',
					'receipt' => str_repeat( 'a', 43 ), 'expiresAt' => $GLOBALS['alwp_started'] + 43200,
					'idleExpiresAt' => $GLOBALS['alwp_started'] + 7200, 'idleTimeoutSeconds' => 7200,
					'checkAfterSeconds' => 30, 'offlineGraceSeconds' => 90 );
				if ( 'following_too_long' === $case ) { $data['peerSession']['expiresAt'] += 86400; }
				if ( 'following_without_idle' === $case ) { unset( $data['peerSession']['idleExpiresAt'] ); }
				if ( 'following_idle_too_long' === $case ) { $data['peerSession']['idleExpiresAt'] += 3600; }
			}
		} elseif ( str_ends_with( $url, '/v1/application-entry' ) ) {
			if ( 'entry_denied' === $case || 'entry_unknown_refusal' === $case ) {
				++$GLOBALS['alwp_entry_requests'];
				return array( 'status' => 403, 'body' => json_encode( array(
					'error' => 'entry_denied' === $case ? 'application_entry_denied' : '<b>new_code</b>' ) ) );
			}
			++$GLOBALS['alwp_entry_requests'];
			if ( in_array( $case, array( 'access_expires_during_entry', 'receipt_expires_during_entry' ), true ) ) {
				$GLOBALS['alwp_clock'] += 3;
			}
			if ( 'clock_rewinds_during_entry' === $case ) { --$GLOBALS['alwp_clock']; }
			$data = array( 'contract' => 'accesslobby.app-entry.v0.1', 'admitted' => true,
				'clientId' => $c['client_id'], 'applicationId' => 'owned-application' );
		} else {
			throw new \RuntimeException( 'Unexpected owned fixture request' );
		}
		return array( 'status' => 200, 'body' => json_encode( $data, JSON_THROW_ON_ERROR ) );
	}

	$key = openssl_pkey_new( array( 'private_key_bits' => 2048 ) );
	openssl_pkey_export( $key, $private );
	$rsa = openssl_pkey_get_details( $key )['rsa'];
	$b64 = static fn( $value ) => rtrim( strtr( base64_encode( $value ), '+/', '-_' ), '=' );
	$GLOBALS['alwp_jwks'] = array( 'keys' => array( array( 'kid' => 'owned-oidc-completion', 'kty' => 'RSA',
		'alg' => 'RS256', 'use' => 'sig', 'n' => $b64( $rsa['n'] ), 'e' => $b64( $rsa['e'] ) ) ) );
	$c = Config::get();
	$started = $GLOBALS['alwp_started'];
	$id = array( 'iss' => $c['issuer'], 'aud' => $c['client_id'], 'iat' => $started - 10,
		'exp' => $started + 60, 'sub' => 'owned-human', 'sid' => 'owned-browser', 'nonce' => 'owned-nonce' );
	$access = $id;
	$access['aud'] = 'accesslobby-api'; $access['azp'] = $c['client_id'];
	$case = $GLOBALS['alwp_case'];
	if ( 'id_just_expired' === $case ) { $id['exp'] = $started - 1; }
	if ( 'access_just_expired' === $case ) { $access['exp'] = $started - 1; }
	if ( 'id_expires_during_identity' === $case ) { $id['exp'] = $started + 2; }
	if ( 'access_expires_during_entry' === $case ) { $access['exp'] = $started + 2; }
	$GLOBALS['alwp_tokens'] = array( 'token_type' => 'Bearer',
		'id_token' => JWT::encode( $id, $private, 'RS256', 'owned-oidc-completion' ),
		'access_token' => JWT::encode( $access, $private, 'RS256', 'owned-oidc-completion' ) );
	JWT::$timestamp = $started;
	$accepted = false;
	$failure_code = null;
	try {
		$identity = ( new Oidc( new Http(), new TokenValidator() ) )->callback( $c,
			array( 'verifier' => 'owned-verifier', 'nonce' => 'owned-nonce', 'intent' => 'login', 'started' => $started ), 'owned-code' );
		$accepted = true;
	} catch ( Failure $error ) {
		$failure_code = $error->getMessage();
		if ( ! in_array( $failure_code, array( 'invalid_authentication_claims', 'authentication_expired', 'invalid_session_receipt', 'application_entry_denied', 'upstream_unavailable_or_denied' ), true ) ) {
			throw $error;
		}
	}
	$expected = in_array( $case, array( 'valid_legacy', 'valid_receipt', 'following_valid' ), true );
	if ( $accepted !== $expected ) {
		throw new \RuntimeException( 'OIDC completion boundary failed: ' . $case );
	}
	$initial_expiry = in_array( $case, array( 'id_just_expired', 'access_just_expired' ), true );
	$expected_failure = $expected ? null : ( $initial_expiry ? 'invalid_authentication_claims' : 'authentication_expired' );
	$bad_receipt = in_array( $case, array( 'following_too_long', 'following_without_idle', 'following_idle_too_long' ), true );
	if ( $bad_receipt ) { $expected_failure = 'invalid_session_receipt'; }
	if ( 'entry_denied' === $case ) { $expected_failure = 'application_entry_denied'; }
	if ( 'entry_unknown_refusal' === $case ) { $expected_failure = 'upstream_unavailable_or_denied'; }
	if ( $failure_code !== $expected_failure ) {
		throw new \RuntimeException( 'OIDC refusal occurred at the wrong boundary: ' . $case );
	}
	if ( $accepted && ( $identity['expires'] <= $GLOBALS['alwp_clock'] || $identity['identity'] !== '00000000-0000-4000-8000-000000000001' ) ) {
		throw new \RuntimeException( 'Positive owned identity changed' );
	}
	if ( 'following_valid' === $case && $identity['expires'] !== $GLOBALS['alwp_started'] + 43200 ) {
		throw new \RuntimeException( 'The site session does not follow the longer receipt' );
	}
	// Completion failures must reach both real adapter calls; an early failure
	// cannot stand in for exercising the final expiry/clock fence.
	$expected_requests = $initial_expiry ? 0 : 1;
	if ( $GLOBALS['alwp_identity_requests'] !== $expected_requests || $GLOBALS['alwp_entry_requests'] !== ( $bad_receipt ? 0 : $expected_requests ) ) {
		throw new \RuntimeException( 'OIDC fixture did not exercise the intended identity/admission boundary: ' . $case );
	}
	echo json_encode( array( 'passed' => true, 'accepted' => $accepted, 'case' => $case ), JSON_THROW_ON_ERROR ) . "\n";
}
