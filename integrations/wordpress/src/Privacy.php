<?php
namespace AccessLobby\WordPress;

/** WordPress's own personal-data tools: export, erase and the privacy policy guide. */
final class Privacy {
	public function __construct( private readonly Store $store, private readonly Links $links ) {}

	public function register(): void {
		add_filter(
			'wp_privacy_personal_data_exporters',
			function ( array $exporters ): array {
				$exporters['accesslobby-sso'] = array(
					'exporter_friendly_name' => __( 'AccessLobby connection', 'accesslobby-sso' ),
					'callback'               => array( $this, 'export' ),
				);
				return $exporters;
			}
		);
		add_filter(
			'wp_privacy_personal_data_erasers',
			function ( array $erasers ): array {
				$erasers['accesslobby-sso'] = array(
					'eraser_friendly_name' => __( 'AccessLobby connection', 'accesslobby-sso' ),
					'callback'             => array( $this, 'erase' ),
				);
				return $erasers;
			}
		);
		add_action( 'admin_init', array( $this, 'policy' ) );
	}

	public function export( string $email, int $page = 1 ): array {
		$user = get_user_by( 'email', $email );
		$link = $user && 1 === $page ? $this->store->link_for_user( (int) $user->ID ) : null;
		$data = array();
		if ( $link ) {
			$rows = array(
				__( 'AccessLobby person ID', 'accesslobby-sso' ) => (string) $link['identity'],
				__( 'AccessLobby service', 'accesslobby-sso' ) => (string) $link['issuer'],
				__( 'State', 'accesslobby-sso' )           => (string) $link['link_state'],
				__( 'Connected (UTC)', 'accesslobby-sso' ) => gmdate( 'Y-m-d H:i', (int) $link['created_at'] ),
			);
			$data = array(
				array(
					'group_id'    => 'accesslobby-sso',
					'group_label' => __( 'AccessLobby connection', 'accesslobby-sso' ),
					'item_id'     => 'accesslobby-link-' . (int) $user->ID,
					'data'        => array_map(
						static fn( $name, $value ) => array(
							'name'  => $name,
							'value' => $value,
						),
						array_keys( $rows ),
						$rows
					),
				),
			);
		}
		return array(
			'data' => $data,
			'done' => true,
		);
	}

	public function erase( string $email, int $page = 1 ): array {
		$user    = get_user_by( 'email', $email );
		$removed = false;
		$failed  = false;
		if ( $user && 1 === $page && $this->store->link_for_user( (int) $user->ID ) ) {
			try {
				// An administrator who can only sign in through this connection would lock themselves out.
				if ( 'enforced' === Config::get()['mode'] && user_can( $user, 'manage_options' ) ) {
					throw new Failure( 'host_recovery_required' );
				}
				$removed = $this->links->remove( (int) $user->ID, 'privacy' );
			} catch ( \Throwable $error ) {
				$failed = true;
			}
		}
		$messages = array();
		if ( $removed ) {
			$messages[] = __( 'The AccessLobby connection was removed. Sign-in events without name or email are deleted after 90 days. The person’s AccessLobby account is separate; they can delete it at AccessLobby.', 'accesslobby-sso' );
		} elseif ( $failed ) {
			$messages[] = __( 'The AccessLobby connection could not be removed. Settings → AccessLobby lists every connection. An administrator’s own connection cannot be removed while the site accepts only AccessLobby sign-in.', 'accesslobby-sso' );
		}
		return array(
			'items_removed'  => $removed,
			'items_retained' => $removed || $failed,
			'messages'       => $messages,
			'done'           => true,
		);
	}

	public function policy(): void {
		if ( function_exists( 'wp_add_privacy_policy_content' ) ) {
			wp_add_privacy_policy_content(
				'AccessLobby',
				'<p>' . esc_html__( 'When you sign in with AccessLobby, AccessLobby tells this site your AccessLobby ID, your email address and whether it is verified. This site stores the ID and the connection to your account here. If you are new, it creates an account with your email address.', 'accesslobby-sso' ) . '</p><p>' .
				esc_html__( 'While you are signed in, this site asks AccessLobby whether that sign-in is still valid. AccessLobby does not receive your orders, messages or pages you visit here. Cookies used for the sign-in itself last five minutes. Sign-in events are kept for 90 days without your name or email address.', 'accesslobby-sso' ) . '</p>'
			);
		}
	}
}
