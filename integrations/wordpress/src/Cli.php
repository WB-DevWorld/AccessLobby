<?php
namespace AccessLobby\WordPress;

final class Cli {
	public static function register( Store $store, ?Links $links = null ): void {
		\WP_CLI::add_command(
			'accesslobby status',
			static function () use ( $store ) {
				$c = Config::get();
				\WP_CLI::line(
					wp_json_encode(
						array(
							'version'              => ACCESSLOBBY_WP_VERSION,
							'mode'                 => $c['mode'],
							'site'                 => site_url(),
							'callback'             => Config::route( 'callback' ),
							'logout'               => Config::route( 'signed_out' ),
							'backchannel'          => rest_url( 'accesslobby/v1/backchannel-logout' ),
							'migration'            => $store->readiness_counts(),
							'emergency_configured' => Emergency::configured(),
						),
						JSON_PRETTY_PRINT
					)
				);
			}
		);
		if ( $links ) {
			\WP_CLI::add_command(
				'accesslobby link list',
				static function ( $args, $assoc ) use ( $store ) {
					self::link_list( $store, (array) $assoc );
				},
				array(
					'shortdesc' => 'List account links. Prints WordPress user IDs, link state and the durable AccessLobby person ID; no tokens or subjects.',
					'synopsis'  => array(
						array(
							'type'     => 'assoc',
							'name'     => 'format',
							'optional' => true,
							'default'  => 'table',
							'options'  => array( 'table', 'json', 'csv' ),
						),
					),
				)
			);
			\WP_CLI::add_command(
				'accesslobby link revoke',
				static function ( $args, $assoc ) use ( $store, $links ) {
					self::link_revoke( $store, $links, (array) $args, (array) $assoc );
				},
				array(
					'shortdesc' => 'Remove the account link for a WordPress user (ID or login) or an AccessLobby person ID.',
					'synopsis'  => array(
						array(
							'type' => 'positional',
							'name' => 'target',
						),
						array(
							'type'     => 'flag',
							'name'     => 'yes',
							'optional' => true,
						),
					),
				)
			);
		}
		\WP_CLI::add_command(
			'accesslobby emergency-ticket',
			static function ( $args, $assoc ) use ( $store ) {
				try {
					$ticket = Emergency::issue( $store, (int) $assoc['admin'], $assoc['ip'], $assoc['reason'] );
					// Intentional secret output to the authenticated host operator only. Never audit its value.
					\WP_CLI::line( $ticket );
				} catch ( Failure $e ) {
					\WP_CLI::error( $e->getMessage() );
				}
			},
			array(
				'shortdesc' => 'Print a one-use ticket that lets an administrator in when AccessLobby does not answer.',
				// Not --user: WP-CLI keeps that name for itself and never passes it on.
				'synopsis'  => array(
					array(
						'type'        => 'assoc',
						'name'        => 'admin',
						'description' => 'WordPress user ID of an administrator.',
					),
					array(
						'type'        => 'assoc',
						'name'        => 'ip',
						'description' => 'An address listed in ACCESSLOBBY_EMERGENCY_IPS.',
					),
					array(
						'type'        => 'assoc',
						'name'        => 'reason',
						'description' => 'Why, for the audit record (8 characters or more).',
					),
				),
			)
		);
	}

	/** @param array<string, mixed> $assoc */
	public static function link_list( Store $store, array $assoc ): void {
		$items  = array();
		$offset = 0;
		do {
			$rows = $store->links( 500, $offset );
			foreach ( $rows as $row ) {
				$user    = get_userdata( (int) $row['user_id'] );
				$items[] = array(
					'user_id'    => (int) $row['user_id'],
					'user_login' => $user ? $user->user_login : '(deleted)',
					'state'      => $row['link_state'],
					'provenance' => $row['provenance'],
					'identity'   => $row['identity'],
					'created'    => gmdate( 'Y-m-d\\TH:i:s\\Z', (int) $row['created_at'] ),
					'updated'    => gmdate( 'Y-m-d\\TH:i:s\\Z', (int) $row['updated_at'] ),
				);
			}
			$offset += 500;
		} while ( 500 === count( $rows ) );
		$format = in_array( $assoc['format'] ?? 'table', array( 'table', 'json', 'csv' ), true ) ? $assoc['format'] ?? 'table' : 'table';
		\WP_CLI\Utils\format_items( $format, $items, array( 'user_id', 'user_login', 'state', 'provenance', 'identity', 'created', 'updated' ) );
	}

	/**
	 * Resolve a person ID (UUID), a numeric WordPress user ID or a login to exactly one user ID.
	 *
	 * @return int 0 when nothing or more than one row matches.
	 */
	public static function link_target( Store $store, string $target ): int {
		if ( preg_match( '/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/Di', $target ) ) {
			$rows = $store->links_for_identity( $target );
			return 1 === count( $rows ) ? (int) $rows[0]['user_id'] : 0;
		}
		if ( ctype_digit( $target ) ) {
			return (int) $target;
		}
		$user = get_user_by( 'login', $target );
		return $user ? (int) $user->ID : 0;
	}

	/**
	 * @param array<int, string>   $args
	 * @param array<string, mixed> $assoc
	 */
	public static function link_revoke( Store $store, Links $links, array $args, array $assoc ): void {
		$user = self::link_target( $store, (string) ( $args[0] ?? '' ) );
		if ( $user < 1 || ! $store->link_for_user( $user ) ) {
			\WP_CLI::error( 'account_link_missing' );
			return;
		}
		\WP_CLI::confirm( 'Remove the AccessLobby link for WordPress user ' . $user . '? Their AccessLobby sessions on this site end and they are emailed.', $assoc );
		try {
			if ( ! $links->remove( $user, 'host' ) ) {
				\WP_CLI::error( 'account_link_missing' );
				return;
			}
		} catch ( Failure $e ) {
			\WP_CLI::error( $e->getMessage() );
			return;
		}
		\WP_CLI::success( 'Removed the AccessLobby link for WordPress user ' . $user . '.' );
	}
}
