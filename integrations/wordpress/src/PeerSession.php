<?php
namespace AccessLobby\WordPress;

/**
 * Session receipts. v0.1 ends with the access token (about 15 minutes). v0.2 follows the
 * AccessLobby sign-in: `expiresAt` is the fixed latest end (12 hours) and `idleExpiresAt` is when
 * it ends without a visit (2 hours). A status check may move the idle limit forward, never the end.
 */
final class PeerSession {
	public const V1 = 'accesslobby.peer-session.v0.1';
	public const V2 = 'accesslobby.peer-session.v0.2';

	/** Upper bounds this connector accepts, whatever the API answers. */
	private const MAXIMUM_SECONDS = 12 * 3600;
	private const IDLE_SECONDS    = 2 * 3600;
	private const CLOCK_MARGIN    = 60;

	/** Validate a newly issued receipt. `$access_expiry` bounds v0.1 only. */
	public static function issued( mixed $peer, int $access_expiry ): void {
		if ( ! is_array( $peer ) || ! is_string( $peer['receipt'] ?? null ) || ! preg_match( '/^[A-Za-z0-9_-]{43}$/D', $peer['receipt'] ) ||
			! is_int( $peer['expiresAt'] ?? null ) || $peer['expiresAt'] <= time() ) {
			throw new Failure( 'invalid_session_receipt' );
		}
		$valid = false;
		if ( self::V1 === ( $peer['contract'] ?? null ) ) {
			$valid = $peer['expiresAt'] <= $access_expiry && $peer['expiresAt'] <= time() + 3600;
		} elseif ( self::V2 === ( $peer['contract'] ?? null ) ) {
			$valid = $peer['expiresAt'] <= time() + self::MAXIMUM_SECONDS + self::CLOCK_MARGIN &&
				self::idle_valid( $peer['idleExpiresAt'] ?? null, $peer['expiresAt'] );
		}
		if ( ! $valid ) {
			throw new Failure( 'invalid_session_receipt' );
		}
	}

	public static function follows( array $peer ): bool {
		return self::V2 === ( $peer['contract'] ?? self::V1 );
	}

	private static function idle_valid( mixed $idle, int $end ): bool {
		return is_int( $idle ) && $idle > time() && $idle <= $end && $idle <= time() + self::IDLE_SECONDS + self::CLOCK_MARGIN;
	}

	/**
	 * Read a positive status answer into the stored receipt. Null when the answer is incomplete,
	 * for another contract, expired or longer than allowed.
	 */
	public static function renewed( array $peer, array $body ): ?array {
		if ( ! is_int( $body['expiresAt'] ?? null ) || $body['expiresAt'] <= time() || $body['expiresAt'] > $peer['expiresAt'] ||
			! is_int( $body['checkAfterSeconds'] ?? null ) || $body['checkAfterSeconds'] < 1 || $body['checkAfterSeconds'] > 30 ) {
			return null;
		}
		if ( self::follows( $peer ) ) {
			if ( ! self::idle_valid( $body['idleExpiresAt'] ?? null, $body['expiresAt'] ) ) {
				return null;
			}
			$peer['idleExpiresAt'] = $body['idleExpiresAt'];
		}
		$peer['expiresAt'] = $body['expiresAt'];
		return $peer;
	}

	/** Whether the stored receipt still stands at `$now`. */
	public static function current( array $peer, int $now ): bool {
		return is_int( $peer['expiresAt'] ?? null ) && $peer['expiresAt'] > $now &&
			( ! self::follows( $peer ) || ( is_int( $peer['idleExpiresAt'] ?? null ) && $peer['idleExpiresAt'] > $now ) );
	}
}
