<?php
namespace AccessLobby\WordPress;

final class Http {
	/** Refusals the AccessLobby API explains. Anything else stays one closed "unavailable or denied" class. */
	private const EXPLAINED = array(
		'application_entry_denied',
		'application_signup_closed',
		'application_unavailable',
		'identity_suspended',
		'invalid_peer_session',
		'request_budget_exceeded',
		'session_ended',
		'session_receipt_limit',
	);

	public function json( string $url, array $args = array() ): array {
		$response = $this->request( $url, $args );
		if ( 200 !== wp_remote_retrieve_response_code( $response ) ) {
			$body = json_decode( wp_remote_retrieve_body( $response ), true, 8 );
			$code = is_array( $body ) ? ( $body['error'] ?? '' ) : '';
			if ( in_array( $code, self::EXPLAINED, true ) ) {
				throw new Failure( $code ); // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- one of the fixed words above.
			}
			throw new Failure( 'upstream_unavailable_or_denied' );
		}
		return $this->decode( wp_remote_retrieve_body( $response ) );
	}

	/** Seconds this server is ahead of the service, from its Date header. Null when it sends none. */
	public function clock_difference( string $url ): ?int {
		try {
			$date = wp_remote_retrieve_header( $this->request( $url, array() ), 'date' );
		} catch ( Failure $error ) {
			return null;
		}
		$there = is_string( $date ) ? strtotime( $date ) : false;
		return false === $there ? null : time() - $there;
	}

	/** Status and Location of one GET, without following it. */
	public function redirect( string $url ): array {
		$response = $this->request( $url, array( 'headers' => array( 'Accept' => 'text/html' ) ) );
		$location = wp_remote_retrieve_header( $response, 'location' );
		return array(
			'status'   => (int) wp_remote_retrieve_response_code( $response ),
			'location' => is_string( $location ) ? $location : '',
		);
	}

	/** Anonymous request to one of this site's own addresses. Null when the host blocks it. */
	public function own_site( string $url, string $method = 'GET' ): ?array {
		// Not wp_safe_remote_request(): a site may resolve to a private address from its own server.
		$response = wp_remote_request(
			$url,
			array(
				'method'              => $method,
				'timeout'             => 5,
				'redirection'         => 0,
				'limit_response_size' => 65536,
			)
		);
		return is_wp_error( $response ) ? null : $response;
	}

	public function json_response( string $url, array $args = array() ): array {
		$response = $this->request( $url, $args );
		return array(
			'status' => wp_remote_retrieve_response_code( $response ),
			'data'   => $this->decode( wp_remote_retrieve_body( $response ) ),
		);
	}

	private function request( string $url, array $args ): array {
		Security::endpoint( strtok( $url, '?' ) );
		$defaults = array(
			'timeout'             => 12,
			'redirection'         => 0,
			'sslverify'           => true,
			'limit_response_size' => 262144,
			'headers'             => array( 'Accept' => 'application/json' ),
		);
		$args     = array_replace( $defaults, $args );
		// Local HTTP exists only for explicit local fixtures, never staging/production.
		$response = Security::local_fixture( $url ) ? wp_remote_request( $url, $args ) : wp_safe_remote_request( $url, $args );
		if ( is_wp_error( $response ) ) {
			throw new Failure( 'upstream_unavailable_or_denied' );
		}
		return $response;
	}

	private function decode( string $body ): array {
		try {
			$data = json_decode( $body, true, 32, JSON_THROW_ON_ERROR );
		} catch ( \JsonException $e ) {
			throw new Failure( 'upstream_invalid_response' );
		}
		if ( ! is_array( $data ) ) {
			throw new Failure( 'upstream_invalid_response' );
		}
		return $data;
	}
}
