<?php
namespace AccessLobby\WordPress;

/** Authenticated server-to-server receipt checks supplement, never replace, signed backchannel logout. */
final class Reconciler {
	private static bool $checking = false;
	public function __construct( private readonly Store $store, private readonly Http $http ) {}

	public function guard_current(): void {
		$user = get_current_user_id();
		if ( $user > 0 && $this->current_user( $user ) !== $user ) {
			wp_set_current_user( 0 );
		}
	}

	private function request( array $c, string $receipt, string $action ): array {
		return $this->http->json_response(
			rtrim( $c['api'], '/' ) . '/v1/peer-sessions/' . $action,
			array(
				'method'              => 'POST',
				'timeout'             => 3,
				'limit_response_size' => 4096,
				'headers'             => array(
					'Authorization'           => 'PeerSession ' . $receipt,
					'x-accesslobby-client-id' => $c['client_id'],
				) + ( self::background() ? array( 'x-accesslobby-session-activity' => 'background' ) : array() ),
			)
		);
	}

	/** An open admin tab polls Heartbeat by itself. That must not keep an unattended session alive. */
	private static function background(): bool {
		return wp_doing_ajax() && isset( $_REQUEST['action'] ) && 'heartbeat' === $_REQUEST['action'];
	}

	/**
	 * Reads a volatile clock; post-I/O calls can produce a different result.
	 *
	 * @phpstan-impure
	 */
	private function receipt_current( array $peer, int $started, ?int $observed = null ): bool {
		$now = $observed ?? time();
		return $now >= $started && PeerSession::current( $peer, $now );
	}

	private function within_grace( array $data, array $peer, int $started ): bool {
		$now     = time();
		$checked = $data['last_checked'] ?? null;
		$attempt = $data['last_attempt'] ?? null;
		return $this->receipt_current( $peer, $started, $now ) && is_int( $checked ) && is_int( $attempt ) &&
			$checked <= $now && $attempt <= $now && $now - $checked < 90;
	}

	public function current_user( mixed $user ): mixed {
		if ( ! is_int( $user ) || $user <= 0 || self::$checking || ( defined( 'WP_CLI' ) && WP_CLI ) ||
			wp_doing_cron() || did_action( 'application_password_did_authenticate' ) ) {
			return $user;
		}
		$token = wp_get_session_token();
		if ( '' === $token ) {
			return $user;
		}
		self::$checking = true;
		try {
			$key = Security::fingerprint( $token );
			$row = $this->store->session_for_token( $key );
			if ( ! $row ) {
				$meta = \WP_Session_Tokens::get_instance( $user )->get( $token );
				return ! empty( $meta['accesslobby_sso'] ) ? $this->retire( $user, $token ) : $user;
			}
			if ( (int) $row['user_id'] !== $user ) {
				return 0;
			}
			$data = Security::open( $row['sealed_token'] );
			$peer = $data['peer_session'] ?? null;
			// Previous connector/API versions retain their original bounded session life during rollout.
			if ( null === $peer ) {
				return $user;
			}
			$c = Config::get();
			if ( ! is_string( $data['configuration'] ?? null ) || ! Config::recognizes( $c, $data['configuration'] ) ||
				! is_string( $peer['receipt'] ?? null ) || ! preg_match( '/^[A-Za-z0-9_-]{43}$/D', $peer['receipt'] ) ) {
				return $this->retire( $user, $token );
			}
			$now     = time();
			$checked = $data['last_checked'] ?? null;
			$attempt = $data['last_attempt'] ?? null;
			if ( ! is_int( $checked ) || ! is_int( $attempt ) || $checked > $now || $attempt > $now ||
				! $this->receipt_current( $peer, $now ) ) {
				return 0;
			}
			$age         = $now - $checked;
			$check_after = array_key_exists( 'checkAfterSeconds', $peer ) ? $peer['checkAfterSeconds'] : 30;
			if ( ! is_int( $check_after ) || $check_after < 1 || $check_after > 30 ) {
				return 0;
			}
			if ( $age < $check_after || $now - $attempt < min( 15, $check_after ) ) {
				return $this->within_grace( $data, $peer, $now ) ? $user : 0;
			}
			$data['last_attempt'] = $now;
			if ( ! $this->store->update_session_private( $key, $data ) || ! $this->receipt_current( $peer, $now ) ) {
				return 0;
			}
			try {
				$result = $this->request( $c, $peer['receipt'], 'status' );
			} catch ( \Throwable $error ) {
				// A short explicit grace never extends the cookie/token expiry; then protected access fails closed.
				return $this->within_grace( $data, $peer, $now ) ? $user : 0;
			}
			if ( ! $this->receipt_current( $peer, $now ) ) {
				return 0;
			}
			if ( 401 === $result['status'] && 'invalid_peer_session' === ( $result['data']['error'] ?? '' ) ) {
				return $this->retire( $user, $token );
			}
			$body = $result['data'];
			if ( 200 !== $result['status'] || ( $peer['contract'] ?? PeerSession::V1 ) !== ( $body['contract'] ?? null ) ||
				! is_bool( $body['active'] ?? null ) ) {
				return $this->within_grace( $data, $peer, $now ) ? $user : 0;
			}
			if ( ! $body['active'] ) {
				return $this->retire( $user, $token );
			}
			// Only a complete positive status can renew grace. A status may
			// shorten the existing receipt end/check interval, never extend it.
			$renewed = PeerSession::renewed( $peer, $body );
			if ( null === $renewed ) {
				return $this->within_grace( $data, $peer, $now ) ? $user : 0;
			}
			$peer                      = $renewed;
			$peer['checkAfterSeconds'] = min( $check_after, $body['checkAfterSeconds'] );
			$data['peer_session']      = $peer;
			$data['last_checked']      = $now;
			return $this->store->update_session_private( $key, $data ) && $this->receipt_current( $peer, $now ) ? $user : 0;
		} catch ( \Throwable $error ) {
			return 0;
		} finally {
			self::$checking = false;
		}
	}

	private function retire( int $user, string $token ): int {
		\WP_Session_Tokens::get_instance( $user )->destroy( $token );
		$this->store->remove_session( Security::fingerprint( $token ) );
		// Retire only the captured token. An older automatic check may finish
		// after a fresh login response, so deleting cookies could erase it.
		$this->store->audit( 'session_reconciled_ended', $user );
		return 0;
	}

	public function end_current( array $c ): bool {
		$row  = $this->store->session_for_token( Security::fingerprint( wp_get_session_token() ) );
		$data = $row ? Security::open( $row['sealed_token'] ) : array();
		$peer = $data['peer_session'] ?? null;
		if ( ! $peer ) {
			return false;
		}
		if ( ! is_string( $data['configuration'] ?? null ) || ! Config::recognizes( $c, $data['configuration'] ) ) {
			throw new Failure( 'session_configuration_changed' );
		}
		$result = $this->request( $c, $peer['receipt'], 'end' );
		if ( 200 !== $result['status'] || ( $peer['contract'] ?? PeerSession::V1 ) !== ( $result['data']['contract'] ?? null ) ||
			true !== ( $result['data']['ended'] ?? null ) ) {
			throw new Failure( 'shared_logout_marker_unavailable' );
		}
		$this->store->audit( 'shared_logout_recorded', get_current_user_id() );
		return true;
	}
}
