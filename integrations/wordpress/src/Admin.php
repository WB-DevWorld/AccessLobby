<?php
namespace AccessLobby\WordPress;

final class Admin {
	private const PAGE     = 'accesslobby-sso';
	private string $screen = '';

	public function __construct( private readonly Store $store, private readonly SiteCheck $check, private readonly ?Links $links = null ) {}

	public function register(): void {
		add_action(
			'admin_menu',
			function () {
				$this->screen = (string) add_options_page( 'AccessLobby', 'AccessLobby', 'manage_options', self::PAGE, array( $this, 'page' ) );
			}
		);
		add_action( 'admin_enqueue_scripts', array( $this, 'assets' ) );
		add_filter( 'plugin_action_links_' . plugin_basename( ACCESSLOBBY_WP_FILE ), array( $this, 'action_links' ) );
		add_action( 'admin_init', fn() => register_setting( 'accesslobby_sso', 'accesslobby_sso', array( 'sanitize_callback' => array( $this, 'sanitize' ) ) ) );
		add_action( 'admin_post_alwp_test', array( $this, 'test' ) );
		add_action( 'update_option_accesslobby_sso', array( $this, 'after_save' ), 10, 2 );
	}

	public function sanitize( mixed $input ): array {
		$old = Config::get();
		if ( ! current_user_can( 'manage_options' ) || ! is_array( $input ) ) {
			return $old;
		}
		$c = $old;
		foreach ( array( 'issuer', 'api', 'client_id', 'mode', 'default_role', 'migration_reference', 'recovery_reference' ) as $key ) {
			$c[ $key ] = isset( $input[ $key ] ) && is_string( $input[ $key ] ) ? sanitize_text_field( $input[ $key ] ) : '';
		}
		// A named service fills both addresses here, so they can never be a mix of two services.
		$service = isset( $input['service'] ) && is_string( $input['service'] ) ? Config::service( $input['service'] ) : null;
		if ( null !== $service ) {
			$c['issuer'] = $service['issuer'];
			$c['api']    = $service['api'];
		}
		foreach ( array( 'jit', 'machine_auth', 'ack_unlinked', 'ack_privileged', 'ack_invalidate' ) as $key ) {
			$c[ $key ] = ! empty( $input[ $key ] );
		}
		try {
			$pages = $input['login_pages'] ?? array();
			if ( ! is_array( $pages ) || count( $pages ) > 51 ) {
				throw new Failure( 'invalid_login_pages' );
			}
			$c['login_pages'] = array();
			foreach ( $pages as $id ) {
				if ( '' === $id ) {
					continue;
				}
				if ( ( ! is_string( $id ) && ! is_int( $id ) ) || ! ctype_digit( (string) $id ) ||
					'page' !== get_post_type( (int) $id ) || 'publish' !== get_post_status( (int) $id ) ) {
					throw new Failure( 'invalid_login_pages' );
				}
				$c['login_pages'][] = (int) $id;
			}
			$c['login_pages'] = array_values( array_unique( $c['login_pages'] ) );
			Config::validate_settings( $c );
			if ( Config::fingerprint( $c ) !== Config::fingerprint( $old ) ) {
				global $wpdb;
				if ( $wpdb->get_var( $wpdb->prepare( 'SELECT COUNT(*) FROM %i', $this->store->table( 'links' ) ) ) ) {
					throw new Failure( 'linked_configuration_requires_host_migration' );
				}
			}
			if ( 'enforced' === $c['mode'] && 'enforced' !== $old['mode'] ) {
				$health = get_option( 'accesslobby_connection_test', array() );
				$link   = $this->store->link_for_user( get_current_user_id() );
				$counts = $this->store->readiness_counts();
				if ( ! $link || 'active' !== $link['link_state'] || ! Emergency::configured() ||
					( $health['fingerprint'] ?? '' ) !== Config::fingerprint( $c ) || ( $health['time'] ?? 0 ) < time() - 600 ||
					strlen( $c['migration_reference'] ) < 8 || strlen( $c['recovery_reference'] ) < 8 || ! $c['ack_invalidate'] ||
					( $counts['unlinked'] && ! $c['ack_unlinked'] ) || ( $counts['unlinked_privileged'] && ! $c['ack_privileged'] ) ) {
					throw new Failure( 'migration_readiness_gate_not_met' );
				}
			}
			return $c;
		} catch ( Failure $e ) {
			add_settings_error( 'accesslobby_sso', 'invalid', __( 'Settings were not changed. ', 'accesslobby-sso' ) . Messages::settings( $e->getMessage() ) );
			return $old;
		}
	}

	public function after_save( array $old, array $updated ): void {
		$this->store->audit( 'configuration_changed', get_current_user_id() );
		if ( 'enforced' === $updated['mode'] && 'enforced' !== ( $old['mode'] ?? 'hybrid' ) ) {
			foreach ( get_users( array( 'fields' => 'ID' ) ) as $id ) {
				\WP_Session_Tokens::get_instance( (int) $id )->destroy_all();
			}
			$this->store->audit( 'migration_sessions_invalidated', get_current_user_id() );
		}
		PageCache::clear();
	}

	public function test(): void {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( esc_html__( 'Forbidden', 'accesslobby-sso' ), '', array( 'response' => 403 ) );
		}
		check_admin_referer( 'alwp_test' );
		Security::private_headers();
		$result = 'failed';
		try {
			Security::post();
			$c        = Config::get();
			$statuses = array_column( $this->check->store( $c )['rows'], 'status', 'id' );
			// The gate for AccessLobby only: the service answered and it knows this site.
			if ( 'pass' !== ( $statuses['service'] ?? '' ) || 'fail' === ( $statuses['client'] ?? 'fail' ) ) {
				throw new Failure( 'upstream_not_ready' );
			}
			update_option(
				'accesslobby_connection_test',
				array(
					'fingerprint'   => Config::fingerprint( $c ),
					'time'          => time(),
					'peer_sessions' => 'pass' === ( $statuses['sessions'] ?? '' ),
				),
				false
			);
			$result = 'metadata_validated';
		} catch ( \Throwable $e ) {
			delete_option( 'accesslobby_connection_test' );
		}
		$this->store->audit( 'connection_test_' . $result, get_current_user_id() );
		wp_safe_redirect( add_query_arg( 'connection', $result, admin_url( 'options-general.php?page=' . self::PAGE ) ) . '#accesslobby-check', 303 );
		exit;
	}

	public function assets( string $screen ): void {
		if ( '' === $this->screen || $screen !== $this->screen ) {
			return;
		}
		wp_enqueue_style( 'accesslobby-admin', plugins_url( 'assets/admin.css', ACCESSLOBBY_WP_FILE ), array(), ACCESSLOBBY_WP_VERSION );
		wp_enqueue_script( 'accesslobby-admin', plugins_url( 'assets/admin.js', ACCESSLOBBY_WP_FILE ), array(), ACCESSLOBBY_WP_VERSION, true );
	}

	public function action_links( array $links ): array {
		array_unshift( $links, '<a href="' . esc_url( admin_url( 'options-general.php?page=' . self::PAGE ) ) . '">' . esc_html__( 'Settings', 'accesslobby-sso' ) . '</a>' );
		return $links;
	}

	/** Addresses to register, in the order AccessLobby's form asks for them. */
	private static function addresses(): array {
		return array(
			'callback'    => array( __( 'Sign-in return address', 'accesslobby-sso' ), Config::route( 'callback' ) ),
			'logout'      => array( __( 'Sign-out return address', 'accesslobby-sso' ), Config::route( 'signed_out' ) ),
			'backchannel' => array( __( 'Sign-out notice address', 'accesslobby-sso' ), rest_url( 'accesslobby/v1/backchannel-logout' ) ),
		);
	}

	/** AccessLobby's request form with this site's addresses filled in. They are public addresses, not secrets. */
	private static function request_link( array $c ): string {
		$web = Config::web( $c );
		if ( '' === $web ) {
			return '';
		}
		$host  = preg_replace( '/^www\./', '', (string) wp_parse_url( home_url(), PHP_URL_HOST ) );
		$query = array(
			'platform' => 'wordpress',
			'name'     => mb_substr( wp_specialchars_decode( (string) get_bloginfo( 'name' ), ENT_QUOTES ), 0, 120 ),
			'client'   => substr( trim( (string) preg_replace( '/[^a-z0-9]+/', '-', strtolower( $host ) ), '-' ), 0, 80 ),
		);
		foreach ( self::addresses() as $key => $address ) {
			$query[ $key ] = $address[1];
		}
		return $web . '/apps/manage?' . http_build_query( $query, '', '&', PHP_QUERY_RFC3986 ) . '#connect';
	}

	private static function row( string $id, string $label, string $control, string $help = '' ): void {
		// Callers pass escaped controls; labels and help are plain text.
		echo '<tr><th scope="row"><label for="' . esc_attr( $id ) . '">' . esc_html( $label ) . '</label></th><td>' .
			$control . ( '' === $help ? '' : '<p class="description" id="' . esc_attr( $id ) . '_help">' . esc_html( $help ) . '</p>' ) . '</td></tr>'; // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- escaped by the callers below.
	}

	private static function text( string $key, string $value ): string {
		return '<input class="regular-text" type="text" id="alwp_' . esc_attr( $key ) . '" name="accesslobby_sso[' . esc_attr( $key ) . ']" value="' . esc_attr( $value ) . '" aria-describedby="alwp_' . esc_attr( $key ) . '_help" autocapitalize="none" autocomplete="off" spellcheck="false">';
	}

	private static function select( string $key, array $options, string $current ): string {
		$html = '<select id="alwp_' . esc_attr( $key ) . '" name="accesslobby_sso[' . esc_attr( $key ) . ']" aria-describedby="alwp_' . esc_attr( $key ) . '_help">';
		foreach ( $options as $value => $label ) {
			$html .= '<option value="' . esc_attr( $value ) . '" ' . selected( $current, $value, false ) . '>' . esc_html( $label ) . '</option>';
		}
		return $html . '</select>';
	}

	private static function checkbox( string $key, string $label, array $c ): string {
		return '<p><label><input type="checkbox" id="alwp_' . esc_attr( $key ) . '" name="accesslobby_sso[' . esc_attr( $key ) . ']" value="1" ' . checked( ! empty( $c[ $key ] ), true, false ) . '> ' . esc_html( $label ) . '</label></p>';
	}

	public function page(): void {
		if ( ! current_user_can( 'manage_options' ) ) {
			return;
		}
		Security::private_headers();
		$c = Config::get();
		echo '<div class="wrap accesslobby-settings"><h1>' . esc_html__( 'AccessLobby', 'accesslobby-sso' ) . '</h1>';
		settings_errors( 'accesslobby_sso' );
		$this->state( $c );
		$this->step_register( $c );
		echo '<form method="post" action="options.php">';
		settings_fields( 'accesslobby_sso' );
		$this->step_connect( $c );
		$this->step_choose( $c );
		$this->step_enforce( $c );
		submit_button( __( 'Save Changes', 'accesslobby-sso' ) );
		echo '</form>';
		$this->step_check( $c );
		if ( $this->links ) {
			$this->links->admin_list();
		}
		echo '<h2>' . esc_html__( 'About this plugin', 'accesslobby-sso' ) . '</h2><p>' .
			/* translators: %s: version number. */
			esc_html( sprintf( __( 'Version %s. No password or client secret is stored or shown here. Roles, orders and guest checkout stay under this site’s control.', 'accesslobby-sso' ), ACCESSLOBBY_WP_VERSION ) ) .
			' <a href="' . esc_url( Updates::GUIDE ) . '">' . esc_html__( 'Setup guide', 'accesslobby-sso' ) . '</a></p></div>';
	}

	/** One sentence on where this site stands and what to do next. */
	private function state( array $c ): void {
		$summary = SiteCheck::summary( get_option( SiteCheck::OPTION ), $c );
		if ( '' === $c['client_id'] ) {
			$class = 'info';
			$text  = __( 'AccessLobby is not connected yet. Follow the steps below; nothing changes for visitors until you save step 2.', 'accesslobby-sso' );
		} elseif ( 'none' === $summary ) {
			$class = 'warning';
			$text  = __( 'These settings have not been checked. Use “Check this site” in step 4.', 'accesslobby-sso' );
		} elseif ( 'fail' === $summary ) {
			$class = 'error';
			$text  = __( 'The last check found a problem that stops sign-in or sign-out. See step 4.', 'accesslobby-sso' );
		} else {
			$class = 'success';
			$text  = 'enforced' === $c['mode'] ? __( 'Connected. Everyone signs in with AccessLobby.', 'accesslobby-sso' ) : __( 'Connected. People can sign in with AccessLobby or their site password.', 'accesslobby-sso' );
		}
		echo '<div class="notice inline notice-' . esc_attr( $class ) . '"><p>' . esc_html( $text ) . '</p></div>';
	}

	private function step_register( array $c ): void {
		echo '<h2>' . esc_html__( '1. Register this site at AccessLobby', 'accesslobby-sso' ) . '</h2><p>' .
			esc_html__( 'AccessLobby needs these three addresses exactly as shown. A person at AccessLobby approves each site before sign-in works.', 'accesslobby-sso' ) . '</p>';
		$link = self::request_link( $c );
		if ( '' !== $link ) {
			echo '<p><a class="button" href="' . esc_url( $link ) . '" target="_blank" rel="noopener">' . esc_html__( 'Open the request form with these filled in', 'accesslobby-sso' ) .
				'<span class="screen-reader-text"> ' . esc_html__( '(opens in a new tab)', 'accesslobby-sso' ) . '</span></a></p>';
		}
		echo '<table class="form-table" role="presentation">';
		foreach ( self::addresses() as $key => $address ) {
			$id = 'alwp_address_' . $key;
			self::row(
				$id,
				$address[0],
				'<span class="accesslobby-copy"><input class="large-text code" type="text" readonly id="' . esc_attr( $id ) . '" value="' . esc_attr( $address[1] ) . '">' .
				'<button type="button" class="button" hidden data-accesslobby-copy="' . esc_attr( $id ) . '" data-done="' . esc_attr__( 'Copied', 'accesslobby-sso' ) . '" data-failed="' . esc_attr__( 'Press Ctrl+C or ⌘C to copy', 'accesslobby-sso' ) . '">' .
				esc_html__( 'Copy', 'accesslobby-sso' ) . '<span class="screen-reader-text"> ' . esc_html( $address[0] ) . '</span></button></span>'
			);
		}
		echo '</table><p class="screen-reader-text" role="status" id="accesslobby-copy-status"></p>';
	}

	private function step_connect( array $c ): void {
		$service = Config::service_name( $c );
		echo '<h2>' . esc_html__( '2. Enter what AccessLobby gave you', 'accesslobby-sso' ) . '</h2><table class="form-table" role="presentation">';
		self::row( 'alwp_client_id', __( 'Client ID', 'accesslobby-sso' ), self::text( 'client_id', $c['client_id'] ), __( 'Shown on your app’s page at AccessLobby. It is not a secret.', 'accesslobby-sso' ) );
		self::row(
			'alwp_service',
			__( 'AccessLobby service', 'accesslobby-sso' ),
			self::select(
				'service',
				array(
					'accesslobby' => __( 'AccessLobby', 'accesslobby-sso' ),
					'staging'     => __( 'AccessLobby staging (testing only)', 'accesslobby-sso' ),
					'custom'      => __( 'Other addresses', 'accesslobby-sso' ),
				),
				$service
			),
			__( 'Choose staging only for a test site. Accounts on staging are separate.', 'accesslobby-sso' )
		);
		echo '</table><details class="accesslobby-custom"' . ( 'custom' === $service ? ' open' : '' ) . '><summary>' . esc_html__( 'Other addresses', 'accesslobby-sso' ) . '</summary><p>' .
			esc_html__( 'Used only when “Other addresses” is chosen above.', 'accesslobby-sso' ) . '</p><table class="form-table" role="presentation">';
		self::row( 'alwp_issuer', __( 'Sign-in service (issuer)', 'accesslobby-sso' ), self::text( 'issuer', $c['issuer'] ), __( 'Starts with https:// and ends with /realms/ and a name.', 'accesslobby-sso' ) );
		self::row( 'alwp_api', __( 'API address', 'accesslobby-sso' ), self::text( 'api', $c['api'] ), __( 'Starts with https://, with nothing after the host name.', 'accesslobby-sso' ) );
		echo '</table></details>';
	}

	private function step_choose( array $c ): void {
		echo '<h2>' . esc_html__( '3. Choose how people sign in', 'accesslobby-sso' ) . '</h2><table class="form-table" role="presentation">';
		self::row(
			'alwp_mode',
			__( 'Ways to sign in', 'accesslobby-sso' ),
			self::select(
				'mode',
				array(
					'hybrid'   => __( 'WordPress + AccessLobby', 'accesslobby-sso' ),
					'enforced' => __( 'AccessLobby only', 'accesslobby-sso' ),
				),
				$c['mode']
			),
			__( 'Start with WordPress + AccessLobby. Site passwords keep working while people connect their accounts.', 'accesslobby-sso' )
		);
		$roles = array();
		foreach ( array(
			'subscriber' => __( 'Subscriber', 'accesslobby-sso' ),
			'customer'   => __( 'Customer', 'accesslobby-sso' ),
		) as $role => $label ) {
			if ( get_role( $role ) ) {
				$roles[ $role ] = $label;
			}
		}
		echo '<tr><th scope="row">' . esc_html__( 'New people', 'accesslobby-sso' ) . '</th><td>' .
			self::checkbox( 'jit', __( 'Create an account here when someone new signs in with AccessLobby', 'accesslobby-sso' ), $c ) . // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- escaped in checkbox().
			'<p class="description">' . esc_html__( 'Their AccessLobby email must be verified. An existing account with the same email is never taken over; its owner connects it.', 'accesslobby-sso' ) . '</p></td></tr>';
		self::row(
			'alwp_default_role',
			__( 'Role for new accounts', 'accesslobby-sso' ),
			self::select( 'default_role', $roles, $c['default_role'] ),
			Config::jit_role_unsafe( $c ) ? __( 'A plugin gave this role extra permissions, so new accounts are refused. People already connected still sign in.', 'accesslobby-sso' ) : __( 'You decide every other role on the Users screen.', 'accesslobby-sso' )
		);
		$pages = '<input type="hidden" name="accesslobby_sso[login_pages][]" value=""><select multiple size="5" id="alwp_login_pages" name="accesslobby_sso[login_pages][]" aria-describedby="alwp_login_pages_help">';
		foreach ( get_pages( array( 'post_status' => 'publish' ) ) as $page ) {
			$pages .= '<option value="' . esc_attr( (string) $page->ID ) . '" ' . selected( in_array( $page->ID, $c['login_pages'], true ), true, false ) . '>' . esc_html( $page->post_title ) . '</option>';
		}
		self::row( 'alwp_login_pages', __( 'Your own sign-in pages', 'accesslobby-sso' ), $pages . '</select>', __( 'Select pages made only for signing in. With AccessLobby only, they go straight to AccessLobby. Hold Ctrl or ⌘ to select more than one.', 'accesslobby-sso' ) );
		echo '<tr><th scope="row">' . esc_html__( 'Apps and scripts', 'accesslobby-sso' ) . '</th><td>' .
			self::checkbox( 'machine_auth', __( 'Keep Application Passwords, the REST API, XML-RPC, WP-CLI and scheduled jobs working', 'accesslobby-sso' ), $c ) . '</td></tr></table>'; // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- escaped in checkbox().
	}

	private function step_enforce( array $c ): void {
		$counts = $this->store->readiness_counts();
		$health = (array) get_option( 'accesslobby_connection_test', array() );
		$link   = $this->store->link_for_user( get_current_user_id() );
		$recent = ( $health['fingerprint'] ?? '' ) === Config::fingerprint( $c ) && ( $health['time'] ?? 0 ) >= time() - 600;
		$items  = array(
			array( $link && 'active' === $link['link_state'], __( 'Your own account is connected to AccessLobby', 'accesslobby-sso' ) ),
			array( $recent, __( '“Check this site” passed in the last 10 minutes', 'accesslobby-sso' ) ),
			array( Emergency::configured(), __( 'The host set up emergency access for an administrator', 'accesslobby-sso' ) ),
			/* translators: 1: connected accounts, 2: all accounts. */
			array( 0 === $counts['unlinked'], sprintf( __( 'Accounts connected: %1$d of %2$d', 'accesslobby-sso' ), $counts['linked'], $counts['total'] ) ),
			/* translators: %d: number of accounts. */
			array( 0 === $counts['unlinked_privileged'], sprintf( __( 'Administrators, editors and other staff not connected: %d', 'accesslobby-sso' ), $counts['unlinked_privileged'] ) ),
		);
		echo '<h2>' . esc_html__( 'Before you choose AccessLobby only', 'accesslobby-sso' ) . '</h2><p>' .
			esc_html__( 'Site passwords stop working in that mode, so the plugin asks for proof that nobody is locked out by surprise. Skip this part while you use WordPress + AccessLobby.', 'accesslobby-sso' ) . '</p><ul class="accesslobby-readiness">';
		foreach ( $items as $item ) {
			echo '<li><strong>' . ( $item[0] ? esc_html__( 'Done:', 'accesslobby-sso' ) : esc_html__( 'Open:', 'accesslobby-sso' ) ) . '</strong> ' . esc_html( $item[1] ) . '</li>';
		}
		echo '</ul><table class="form-table" role="presentation">';
		self::row( 'alwp_migration_reference', __( 'Backup you can return to', 'accesslobby-sso' ), self::text( 'migration_reference', (string) $c['migration_reference'] ), __( 'Its name or date, at least 8 characters.', 'accesslobby-sso' ) );
		self::row( 'alwp_recovery_reference', __( 'Emergency access test', 'accesslobby-sso' ), self::text( 'recovery_reference', (string) ( $c['recovery_reference'] ?? '' ) ), __( 'When and by whom it was tried, at least 8 characters.', 'accesslobby-sso' ) );
		echo '<tr><th scope="row">' . esc_html__( 'Confirm', 'accesslobby-sso' ) . '</th><td>';
		foreach ( array(
			'ack_unlinked'   => __( 'I have a plan for the accounts that are not connected yet', 'accesslobby-sso' ),
			'ack_privileged' => __( 'I accept that staff accounts that are not connected cannot sign in', 'accesslobby-sso' ),
			'ack_invalidate' => __( 'I accept that everyone is signed out once and signs in again with AccessLobby', 'accesslobby-sso' ),
		) as $key => $label ) {
			echo self::checkbox( $key, $label, $c ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- escaped in checkbox().
		}
		echo '</td></tr></table>';
	}

	private function step_check( array $c ): void {
		$stored  = get_option( SiteCheck::OPTION );
		$summary = SiteCheck::summary( $stored, $c );
		$labels  = array(
			'pass' => __( 'Good:', 'accesslobby-sso' ),
			'warn' => __( 'Note:', 'accesslobby-sso' ),
			'fail' => __( 'Fix:', 'accesslobby-sso' ),
		);
		echo '<h2 id="accesslobby-check">' . esc_html__( '4. Check this site', 'accesslobby-sso' ) . '</h2><p>' .
			esc_html__( 'Looks for the usual causes of failed sign-ins: HTTPS, the server clock, caching, security plugins and the registration. It signs nobody in and changes nothing. Save your changes first.', 'accesslobby-sso' ) . '</p>';
		if ( 'none' !== $summary ) {
			/* translators: %s: how long ago, for example "5 minutes". */
			echo '<p>' . esc_html( sprintf( __( 'Last checked %s ago.', 'accesslobby-sso' ), human_time_diff( (int) $stored['time'] ) ) ) . '</p><ul class="accesslobby-results">';
			foreach ( $stored['rows'] as $row ) {
				echo '<li class="accesslobby-' . esc_attr( $row['status'] ) . '"><strong>' . esc_html( $labels[ $row['status'] ] ?? '' ) . '</strong> ' . esc_html( $row['label'] ) .
					( '' === $row['detail'] ? '' : '<br><span>' . esc_html( $row['detail'] ) . '</span>' ) . '</li>';
			}
			echo '</ul><p>' . esc_html__( 'Then do one real sign-in and sign-out in a private window.', 'accesslobby-sso' ) . '</p>';
		}
		echo '<form method="post" action="' . esc_url( admin_url( 'admin-post.php' ) ) . '"><input type="hidden" name="action" value="alwp_test">';
		wp_nonce_field( 'alwp_test' );
		submit_button( __( 'Check this site', 'accesslobby-sso' ), 'secondary' );
		echo '</form>';
	}
}
