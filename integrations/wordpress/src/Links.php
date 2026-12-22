<?php
namespace AccessLobby\WordPress;

/**
 * Account-link notices and link removal. Removing a link is a site control: administrators
 * (manage_options), the host CLI, deleting the WordPress account and, in WordPress +
 * AccessLobby mode, the lost-password reset. The account holder cannot remove their own link
 * (project owner decision, 12 December 2026). Creating a link still requires the fresh dual proof in
 * Controller; nothing here can create or repoint a link.
 */
final class Links {
	public const ADMIN_PAGE_SIZE = 50;
	/** Result codes the settings screen may display. */
	public const RESULTS = array( 'removed', 'post_required', 'account_link_missing', 'host_recovery_required', 'storage_unavailable', 'retry_concurrent_operation' );

	public function __construct( private readonly Store $store, private readonly Sessions $sessions ) {}

	public function register(): void {
		add_action( 'admin_post_alwp_revoke_link', array( $this, 'administrator_remove' ) );
		add_action( 'deleted_user', array( $this, 'user_deleted' ), 10, 1 );
		add_action( 'password_reset', array( $this, 'password_reset' ), 10, 1 );
	}

	private function input( string $key ): string {
		return isset( $_POST[ $key ] ) && is_string( $_POST[ $key ] ) ? wp_unslash( $_POST[ $key ] ) : '';
	}

	/**
	 * Tell the WordPress account holder that a link was created or removed. Best effort: the
	 * change itself is already committed and audited, so a mail failure is audited, not raised.
	 * The message carries no identifiers, tokens or sign-in links.
	 */
	public function notify( int $user_id, string $change, string $actor = '' ): bool {
		$sent = false;
		try {
			$user = get_userdata( $user_id );
			if ( ! $user || ! is_email( $user->user_email ) ) {
				$event = 'account_link_notice_skipped';
			} else {
				$switched = switch_to_user_locale( $user_id );
				try {
					$mail = $this->message( $user, $change, $actor );
				} finally {
					if ( $switched ) {
						restore_previous_locale();
					}
				}
				$sent  = (bool) wp_mail( $user->user_email, $mail['subject'], $mail['body'] );
				$event = $sent ? 'account_link_notice_sent' : 'account_link_notice_failed';
			}
		} catch ( \Throwable $error ) {
			$event = 'account_link_notice_failed';
		}
		try {
			$this->store->audit( $event, $user_id );
		} catch ( \Throwable $ignored ) {
			unset( $ignored );
		}
		return $sent;
	}

	/** @return array{subject: string, body: string} */
	public function message( \WP_User $user, string $change, string $actor ): array {
		$site  = wp_specialchars_decode( (string) get_bloginfo( 'name' ), ENT_QUOTES );
		$url   = home_url( '/' );
		$when  = gmdate( 'Y-m-d H:i', time() ) . ' UTC';
		$admin = (string) get_option( 'admin_email' );
		$lines = array(
			/* translators: %s: the person's display name on this site. */
			sprintf( __( 'Hello %s,', 'accesslobby-sso' ), $user->display_name ),
			'',
		);
		if ( 'linked' === $change ) {
			/* translators: %s: site name. */
			$subject = sprintf( __( '[%s] AccessLobby sign-in was connected to your account', 'accesslobby-sso' ), $site );
			/* translators: 1: site name, 2: site address, 3: date and time in UTC. */
			$lines[] = sprintf( __( 'An AccessLobby identity was connected to your account on %1$s (%2$s) at %3$s.', 'accesslobby-sso' ), $site, $url, $when );
			$lines[] = __( 'You can now sign in to this site with AccessLobby. Your site account, orders and permissions are unchanged.', 'accesslobby-sso' );
			$lines[] = '';
			$lines[] = __( 'If you made this change, you do not need to do anything.', 'accesslobby-sso' );
			$lines[] = __( 'If you did not expect this change, contact the site administrator straight away. Only the site administrator can remove the connection.', 'accesslobby-sso' );
		} else {
			$reasons = array(
				'oidc'           => __( 'A site administrator disconnected it after signing in to AccessLobby.', 'accesslobby-sso' ),
				'administrator'  => __( 'A site administrator removed it.', 'accesslobby-sso' ),
				'host'           => __( 'The site host removed it.', 'accesslobby-sso' ),
				'password_reset' => __( 'Your site password was reset, which removes the connection.', 'accesslobby-sso' ),
				'privacy'        => __( 'A site administrator removed it to complete a personal data request.', 'accesslobby-sso' ),
			);
			/* translators: %s: site name. */
			$subject = sprintf( __( '[%s] AccessLobby sign-in was removed from your account', 'accesslobby-sso' ), $site );
			/* translators: 1: site name, 2: site address, 3: date and time in UTC. */
			$lines[] = sprintf( __( 'The AccessLobby connection was removed from your account on %1$s (%2$s) at %3$s.', 'accesslobby-sso' ), $site, $url, $when );
			$lines[] = $reasons[ $actor ] ?? __( 'The connection was removed.', 'accesslobby-sso' );
			$lines[] = __( 'Your site account, orders and permissions are unchanged.', 'accesslobby-sso' );
			$lines[] = '';
			$lines[] = __( 'If you did not expect this change, contact the site administrator.', 'accesslobby-sso' );
		}
		if ( is_email( $admin ) ) {
			/* translators: %s: site administrator email address. */
			$lines[] = sprintf( __( 'The site administrator can be reached at %s.', 'accesslobby-sso' ), $admin );
		}
		$lines[] = '';
		$lines[] = __( 'This message was sent automatically. It contains no sign-in link, and this site never asks for your password by email.', 'accesslobby-sso' );
		return array(
			'subject' => $subject,
			'body'    => implode( "\n", $lines ),
		);
	}

	/** Remove the link, end its AccessLobby-created sessions and tell the account holder. */
	public function remove( int $user_id, string $actor ): bool {
		$removed = $this->store->remove_link( $user_id, $actor );
		if ( 'user_deleted' === $actor ) {
			// The account's session tokens went with its user meta; drop their associations too.
			$this->store->remove_user_sessions( $user_id );
			return $removed;
		}
		if ( ! $removed ) {
			return false;
		}
		$this->sessions->invalidate_user_links( $user_id );
		$this->notify( $user_id, 'removed', $actor );
		return true;
	}

	/** POST admin-post.php?action=alwp_revoke_link from Settings → AccessLobby. */
	public function administrator_remove(): void {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( esc_html__( 'Forbidden', 'accesslobby-sso' ), '', array( 'response' => 403 ) );
		}
		Security::private_headers();
		$target = ctype_digit( $this->input( 'user' ) ) ? (int) $this->input( 'user' ) : 0;
		check_admin_referer( 'alwp_revoke_link_' . $target );
		try {
			Security::post();
			// Removing your own link in AccessLobby-only mode would end your session with no way back in.
			if ( get_current_user_id() === $target && 'enforced' === Config::get()['mode'] ) {
				throw new Failure( 'host_recovery_required' );
			}
			if ( $target < 1 || ! $this->remove( $target, 'administrator' ) ) {
				throw new Failure( 'account_link_missing' );
			}
			$result = 'removed';
		} catch ( Failure $error ) {
			$result = $this->result( $error, get_current_user_id() );
		}
		wp_safe_redirect( add_query_arg( 'accesslobby_link', $result, admin_url( 'options-general.php?page=accesslobby-sso' ) ), 303 );
		exit;
	}

	private function result( Failure $error, int $user ): string {
		$code = in_array( $error->getMessage(), self::RESULTS, true ) ? $error->getMessage() : 'storage_unavailable';
		try {
			$this->store->audit( 'account_link_removal_denied', $user );
		} catch ( \Throwable $ignored ) {
			unset( $ignored );
		}
		return $code;
	}

	/**
	 * deleted_user: drop the link row so the person can link a new account. A row left behind
	 * would also follow the user ID if the database ever reused it.
	 */
	public function user_deleted( mixed $user_id ): void {
		$id = (int) $user_id;
		if ( $id < 1 ) {
			return;
		}
		try {
			$this->remove( $id, 'user_deleted' );
		} catch ( \Throwable $error ) {
			// resolve() already refuses a row whose WordPress user is gone; the host can clear
			// it with `wp accesslobby link revoke`. Do not turn an account deletion into a fatal page.
			try {
				$this->store->audit( 'account_link_cleanup_failed', $id );
			} catch ( \Throwable $ignored ) {
				unset( $ignored );
			}
		}
	}

	/**
	 * password_reset (core and WooCommerce lost-password flows, before the new password is
	 * stored). In WordPress + AccessLobby mode the reset is account recovery, so it also removes
	 * a link that whoever held the account may have added. In AccessLobby-only mode those flows
	 * start AccessLobby instead; a programmatic reset there keeps the link, because removing it
	 * would leave the person with no way to sign in.
	 */
	public function password_reset( mixed $user ): void {
		if ( ! $user instanceof \WP_User || 'hybrid' !== Config::get()['mode'] ) {
			return;
		}
		try {
			$this->remove( (int) $user->ID, 'password_reset' );
		} catch ( \Throwable $error ) {
			// Fail closed before the new password is stored: a reset must not leave a link behind silently.
			wp_die(
				esc_html__( 'Your password was not changed because the AccessLobby connection could not be removed safely. Try again later or contact the site administrator.', 'accesslobby-sso' ),
				esc_html__( 'AccessLobby', 'accesslobby-sso' ),
				array( 'response' => 503 )
			);
		}
	}

	/** Settings → AccessLobby: list links with a remove action for each. */
	public function admin_list(): void {
		$page   = isset( $_GET['links_page'] ) && is_string( $_GET['links_page'] ) && ctype_digit( $_GET['links_page'] ) ? max( 1, (int) $_GET['links_page'] ) : 1;
		$total  = $this->store->link_count();
		$rows   = $this->store->links( self::ADMIN_PAGE_SIZE, ( $page - 1 ) * self::ADMIN_PAGE_SIZE );
		$result = isset( $_GET['accesslobby_link'] ) && is_string( $_GET['accesslobby_link'] ) ? sanitize_key( $_GET['accesslobby_link'] ) : '';
		echo '<h2 id="accesslobby-links">' . esc_html__( 'Account links', 'accesslobby-sso' ) . '</h2>';
		if ( in_array( $result, self::RESULTS, true ) ) {
			$class = 'removed' === $result ? 'notice-success' : 'notice-error';
			$text  = 'removed' === $result ? __( 'The link was removed. A notice was sent to the account holder if this site can send email.', 'accesslobby-sso' ) : __( 'The link was not removed. ', 'accesslobby-sso' ) . Messages::link_removal( $result );
			echo '<div class="notice ' . esc_attr( $class ) . '"><p>' . esc_html( $text ) . '</p></div>';
		}
		echo '<p>' . esc_html__( 'Only site administrators and the host can remove links; account holders cannot. Removing a link ends the account\'s AccessLobby sessions on this site and emails the account holder. The WordPress account, its orders and roles are not changed. A new link still needs fresh proof of both accounts.', 'accesslobby-sso' ) . '</p>';
		if ( 'enforced' === Config::get()['mode'] ) {
			echo '<p><strong>' . esc_html__( 'This site accepts only AccessLobby sign-in, so a person whose link is removed cannot sign in until they are reconnected.', 'accesslobby-sso' ) . '</strong></p>';
		}
		if ( ! $rows ) {
			echo '<p>' . esc_html__( 'No account links.', 'accesslobby-sso' ) . '</p>';
			return;
		}
		$heads = array(
			__( 'User', 'accesslobby-sso' ),
			__( 'State', 'accesslobby-sso' ),
			__( 'How it was connected', 'accesslobby-sso' ),
			__( 'Last changed (UTC)', 'accesslobby-sso' ),
			__( 'Action', 'accesslobby-sso' ),
		);
		// Explicit roles keep this a table for screen readers when a phone stacks its cells.
		echo '<table class="widefat striped accesslobby-links" role="table" aria-labelledby="accesslobby-links"><thead role="rowgroup"><tr role="row">';
		foreach ( $heads as $head ) {
			echo '<th scope="col" role="columnheader">' . esc_html( $head ) . '</th>';
		}
		echo '</tr></thead><tbody role="rowgroup">';
		foreach ( $rows as $row ) {
			$id    = (int) $row['user_id'];
			$user  = get_userdata( $id );
			$label = $user ? $user->user_login . ' (#' . $id . ')' : '#' . $id . ' ' . __( '(deleted account)', 'accesslobby-sso' );
			$cells = array(
				$label,
				'active' === $row['link_state'] ? __( 'Connected', 'accesslobby-sso' ) : __( 'Removed', 'accesslobby-sso' ),
				'dual_proof' === $row['provenance'] ? __( 'By the account holder', 'accesslobby-sso' ) : __( 'New account at first sign-in', 'accesslobby-sso' ),
				gmdate( 'Y-m-d H:i', (int) $row['updated_at'] ),
			);
			echo '<tr role="row">';
			foreach ( $cells as $index => $cell ) {
				echo '<td role="cell" data-label="' . esc_attr( $heads[ $index ] ) . '">' . esc_html( $cell ) . '</td>';
			}
			echo '<td role="cell">';
			echo '<form method="post" action="' . esc_url( admin_url( 'admin-post.php' ) ) . '"><input type="hidden" name="action" value="alwp_revoke_link"><input type="hidden" name="user" value="' . esc_attr( (string) $id ) . '">';
			wp_nonce_field( 'alwp_revoke_link_' . $id );
			echo '<button type="submit" class="button">' . esc_html__( 'Remove link', 'accesslobby-sso' ) . '</button></form></td></tr>';
		}
		echo '</tbody></table>';
		$pages = (int) ceil( $total / self::ADMIN_PAGE_SIZE );
		if ( $pages > 1 ) {
			echo '<p>';
			for ( $n = 1; $n <= $pages; $n++ ) {
				$url = add_query_arg( 'links_page', $n, admin_url( 'options-general.php?page=accesslobby-sso' ) ) . '#accesslobby-links';
				echo $n === $page ? '<strong>' . esc_html( (string) $n ) . '</strong> ' : '<a href="' . esc_url( $url ) . '">' . esc_html( (string) $n ) . '</a> ';
			}
			echo '</p>';
		}
	}
}
