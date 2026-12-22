<?php
namespace AccessLobby\WordPress;

final class Surfaces {
	private static int $application_password_user = 0;

	public function __construct( private readonly Store $store ) {}

	public function register(): void {
		add_action( 'login_form', array( $this, 'button' ) );
		add_action( 'register_form', array( $this, 'join_button' ) );
		add_filter( 'login_form_top', fn( $content ) => $content . $this->button_html() );
		add_action( 'woocommerce_login_form_start', array( $this, 'button' ) );
		add_action( 'woocommerce_register_form_start', array( $this, 'join_button' ) );
		add_action( 'woocommerce_account_dashboard', array( $this, 'account_actions' ) );
		add_action( 'woocommerce_before_checkout_form', array( $this, 'checkout_entry' ) );
		add_filter( 'woocommerce_checkout_registration_enabled', fn( $enabled ) => 'enforced' === Config::get()['mode'] ? false : $enabled );
		add_filter( 'registration_errors', array( $this, 'registration_errors' ) );
		add_filter( 'woocommerce_registration_errors', array( $this, 'registration_errors' ) );
		add_action( 'woocommerce_after_checkout_validation', array( $this, 'checkout_validation' ), 10, 2 );
		add_action( 'show_user_profile', array( $this, 'own_profile' ) );
		add_action( 'admin_footer-profile.php', array( $this, 'profile_form' ) );
		add_action( 'accesslobby_login', array( $this, 'button' ) );
		add_action( 'accesslobby_account_actions', array( $this, 'account_actions' ) );
		add_shortcode( 'accesslobby_login', fn( $atts ) => $this->button_html( 'join' === ( $atts['intent'] ?? '' ) ? 'join' : 'login' ) );
		add_shortcode(
			'accesslobby_account',
			function () {
				ob_start();
				$this->account_actions();
				return ob_get_clean();
			}
		);
		add_filter( 'logout_url', static fn() => Config::route( 'logout' ) );
		add_filter( 'login_url', array( $this, 'login_url' ), 20, 3 );
		add_filter( 'register_url', fn( $url ) => 'enforced' === Config::get()['mode'] ? add_query_arg( 'intent', 'join', Config::route( 'start' ) ) : $url );
		add_filter( 'lostpassword_url', fn( $url ) => 'enforced' === Config::get()['mode'] ? Config::route( 'start' ) : $url );
		add_action( 'template_redirect', array( $this, 'frontend_redirect' ), 1 );
		add_action( 'template_redirect', array( $this, 'private_surfaces' ), 0 );
		add_filter( 'wp_auth_check_same_domain', array( $this, 'expired_dialog_in_page' ) );
		self::register_password_policy( $this );
		add_action( 'wp_enqueue_scripts', array( $this, 'assets' ) );
		add_action( 'login_enqueue_scripts', array( $this, 'assets' ) );
		add_action(
			'init',
			function () {
				wp_register_script( 'accesslobby-block', plugins_url( 'blocks/login/editor.js', ACCESSLOBBY_WP_FILE ), array( 'wp-blocks', 'wp-element', 'wp-block-editor', 'wp-components', 'wp-i18n' ), ACCESSLOBBY_WP_VERSION, true );
				register_block_type( dirname( ACCESSLOBBY_WP_FILE ) . '/blocks/login', array( 'render_callback' => fn( $atts ) => $this->button_html( 'join' === ( $atts['intent'] ?? '' ) ? 'join' : 'login' ) ) );
			}
		);
	}

	public function button_html( string $intent = 'login' ): string {
		if ( is_user_logged_in() ) {
			return '';
		}
		$destination = home_url( '/' );
		if ( ! empty( $_SERVER['REQUEST_URI'] ) && is_string( $_SERVER['REQUEST_URI'] ) ) {
			$destination = Security::destination( Security::origin( home_url() ) . wp_unslash( $_SERVER['REQUEST_URI'] ), home_url( '/' ), site_url( '/' ) );
		}
		if ( isset( $_REQUEST['redirect_to'] ) && is_string( $_REQUEST['redirect_to'] ) ) {
			$destination = Security::destination( wp_unslash( $_REQUEST['redirect_to'] ), home_url( '/' ), site_url( '/' ) );
		}
		$url = add_query_arg(
			array(
				'intent'      => $intent,
				'redirect_to' => $destination,
			),
			Config::route( 'start' )
		);
		return '<p class="accesslobby-login"><a class="button accesslobby-button" data-accesslobby-start href="' . esc_url( $url ) . '">' . esc_html__( 'Continue with AccessLobby', 'accesslobby-sso' ) . '</a></p>';
	}

	public function button(): void {
		echo wp_kses_post( $this->button_html() ); }
	public function join_button(): void {
		echo wp_kses_post( $this->button_html( 'join' ) ); }

	public function checkout_entry(): void {
		if ( 'enforced' === Config::get()['mode'] && ! is_user_logged_in() ) {
			$this->join_button();
		}
	}

	public function registration_errors( \WP_Error $errors ): \WP_Error {
		$background = ( defined( 'WP_CLI' ) && WP_CLI ) || wp_doing_cron();
		if ( 'enforced' === Config::get()['mode'] && ! is_user_logged_in() && ! $background ) {
			// Refuse first. Unavailable audit storage must not turn the refusal into a fatal error page.
			$errors->add( 'accesslobby_sso_required', __( 'Create your account through AccessLobby, then return to this journey.', 'accesslobby-sso' ) );
			try {
				$this->store->audit( 'local_registration_rejected' );
			} catch ( \Throwable $error ) {
				// The registration stays refused; only the audit row is missing.
				unset( $error );
			}
		}
		return $errors;
	}

	public function checkout_validation( array $data, \WP_Error $errors ): void {
		if ( 'enforced' === Config::get()['mode'] && ! is_user_logged_in() &&
			( ! empty( $data['createaccount'] ) || ! empty( $_POST['createaccount'] ) ) ) {
			$errors->add( 'accesslobby_sso_required', __( 'Create your account through AccessLobby, or continue as a guest where available.', 'accesslobby-sso' ) );
		}
	}

	public function own_profile( \WP_User $user ): void {
		if ( get_current_user_id() === $user->ID ) {
			$this->render_account( true );
		}
	}

	public function account_actions(): void {
		$this->render_account( false );
	}

	private function render_account( bool $profile ): void {
		if ( ! is_user_logged_in() ) {
			return;
		}
		$link   = $this->store->link_for_user( get_current_user_id() );
		$active = $link && 'active' === $link['link_state'];
		echo '<section class="accesslobby-account"><h2>' . esc_html__( 'AccessLobby', 'accesslobby-sso' ) . '</h2><p>' . esc_html( $active ? __( 'Connected. Your site account and permissions stay here.', 'accesslobby-sso' ) : __( 'Connect your existing account to use AccessLobby next time.', 'accesslobby-sso' ) ) . '</p>';
		$action = $this->account_action( $active );
		if ( 'link' === $action || 'unlink' === $action ) {
			if ( $profile ) {
				// Native form association avoids nesting a second form inside WordPress's profile form.
				echo '<button type="submit" class="button" form="alwp-profile-link">' . esc_html( $active ? __( 'Disconnect AccessLobby', 'accesslobby-sso' ) : __( 'Connect AccessLobby', 'accesslobby-sso' ) ) . '</button>';
			} else {
				$destination = Security::origin( home_url() ) . ( $_SERVER['REQUEST_URI'] ?? '/' );
				$this->link_form( $action, '', Security::destination( $destination, home_url( '/' ), site_url( '/' ) ) );
			}
		} elseif ( $active ) {
			echo '<p>' . esc_html__( 'Only a site administrator can remove this connection. Contact them if you did not expect it.', 'accesslobby-sso' ) . '</p>';
		}
		echo '</section>';
	}

	/**
	 * Which self-service control the current person may see. Anyone signed in locally may
	 * connect with fresh dual proof. Disconnecting is a site control: only administrators
	 * (manage_options), and only in WordPress + AccessLobby mode.
	 */
	private function account_action( bool $active ): string {
		if ( ! $active ) {
			return 'link';
		}
		return 'hybrid' === Config::get()['mode'] && current_user_can( 'manage_options' ) ? 'unlink' : '';
	}

	public function profile_form(): void {
		if ( ! is_user_logged_in() ) {
			return; }
		$link   = $this->store->link_for_user( get_current_user_id() );
		$active = $link && 'active' === $link['link_state'];
		$action = $this->account_action( $active );
		if ( '' !== $action ) {
			$this->link_form( $action, 'alwp-profile-link', get_edit_profile_url() );
		}
	}

	private function link_form( string $intent, string $id, string $destination ): void {
		$external = '' !== $id;
		echo '<form method="post" action="' . esc_url( Config::route( 'start' ) ) . '"' . ( $external ? ' id="' . esc_attr( $id ) . '" hidden' : '' ) . '>';
		echo '<input type="hidden" name="intent" value="' . esc_attr( $intent ) . '"><input type="hidden" name="redirect_to" value="' . esc_url( $destination ) . '">';
		wp_nonce_field( 'alwp_' . $intent );
		if ( ! $external ) {
			echo '<button class="button">' . esc_html( 'unlink' === $intent ? __( 'Disconnect AccessLobby', 'accesslobby-sso' ) : __( 'Connect AccessLobby', 'accesslobby-sso' ) ) . '</button>';
		}
		echo '</form>';
	}

	public function login_url( string $url, string $redirect = '', bool $reauth = false ): string {
		if ( 'enforced' !== Config::get()['mode'] ) {
			return $url;
		}
		return add_query_arg( 'redirect_to', Security::destination( $redirect, home_url( '/' ), site_url( '/' ) ), Config::route( 'start' ) );
	}

	/**
	 * The dashboard's "session expired" dialog loads sign-in in a frame, which AccessLobby refuses.
	 * WordPress then offers its built-in alternative: sign in on a new tab and come back.
	 */
	public function expired_dialog_in_page( mixed $same_domain ): bool {
		if ( 'enforced' === Config::get()['mode'] ) {
			return false;
		}
		$meta = \WP_Session_Tokens::get_instance( get_current_user_id() )->get( wp_get_session_token() );
		return is_array( $meta ) && ! empty( $meta['accesslobby_sso'] ) ? false : (bool) $same_domain;
	}

	private function dedicated_login_page(): bool {
		$pages = Config::get()['login_pages'];
		$known = is_array( $pages ) && count( $pages ) > 0 && is_page( $pages );
		return (bool) apply_filters( 'accesslobby_is_login_page', $known );
	}

	public function frontend_redirect(): void {
		if ( function_exists( 'is_wc_endpoint_url' ) && is_wc_endpoint_url( 'customer-logout' ) ) {
			wp_safe_redirect( Config::route( 'logout' ), 303 );
			exit;
		}
		if ( is_user_logged_in() || 'enforced' !== Config::get()['mode'] || wp_doing_ajax() ) {
			return;
		}
		// Required-account checkout follows local commerce policy; optional guest purchasing stays anonymous.
		$account           = function_exists( 'is_account_page' ) && is_account_page();
		$required_checkout = function_exists( 'is_checkout' ) && is_checkout() && ! is_wc_endpoint_url() &&
			\WC_Checkout::instance()->is_registration_required();
		$dedicated         = $this->dedicated_login_page();
		if ( $account || $required_checkout || $dedicated ) {
			Security::private_headers();
			$destination = Security::origin( home_url() ) . ( $_SERVER['REQUEST_URI'] ?? '/' );
			if ( $dedicated && ! $account && ! $required_checkout ) {
				$destination = isset( $_GET['redirect_to'] ) && is_string( $_GET['redirect_to'] ) ? wp_unslash( $_GET['redirect_to'] ) : home_url( '/' );
			}
			wp_safe_redirect( add_query_arg( 'redirect_to', Security::destination( $destination, home_url( '/' ), site_url( '/' ) ), Config::route( 'start' ) ), 303 );
			exit;
		}
	}

	public function private_surfaces(): void {
		$post    = get_queried_object();
		$account = function_exists( 'is_account_page' ) && is_account_page();
		$content = $post instanceof \WP_Post ? $post->post_content : '';
		$known   = $account || $this->dedicated_login_page() || has_shortcode( $content, 'accesslobby_account' ) ||
			has_shortcode( $content, 'accesslobby_login' ) || has_block( 'accesslobby/login', $content );
		if ( apply_filters( 'accesslobby_is_auth_surface', $known ) ) {
			Security::private_headers();
		}
	}

	/** Install the final authentication gate. Also used when the connector cannot run normally. */
	public static function register_password_policy( self $policy ): void {
		add_filter( 'authenticate', array( self::class, 'begin_authentication' ), PHP_INT_MIN, 1 );
		add_action( 'application_password_did_authenticate', array( self::class, 'application_password_authenticated' ), 0, 1 );
		add_filter( 'authenticate', array( $policy, 'password_policy' ), PHP_INT_MAX, 3 );
	}

	/** Each wp_authenticate() call starts without Application Password evidence, including XML-RPC multicall. */
	public static function begin_authentication( mixed $user ): mixed {
		self::$application_password_user = 0;
		return $user;
	}

	/** Core fires this only after a valid Application Password, never after the account password. */
	public static function application_password_authenticated( mixed $user ): void {
		self::$application_password_user = $user instanceof \WP_User ? (int) $user->ID : 0;
	}

	public function password_policy( mixed $user, string $username = '', string $password = '' ): mixed {
		$c = Config::get();
		if ( 'enforced' !== $c['mode'] ) {
			return $user;
		}
		$refusal = new \WP_Error( 'accesslobby_sso_required', __( 'Use AccessLobby to sign in to this site.', 'accesslobby-sso' ) );
		if ( ! $c['machine_auth'] ) {
			return $refusal;
		}
		// Host-level CLI and cron keep their separate machine policy.
		if ( ( defined( 'WP_CLI' ) && WP_CLI ) || wp_doing_cron() ) {
			return $user;
		}
		$api = ( defined( 'REST_REQUEST' ) && REST_REQUEST ) || ( defined( 'XMLRPC_REQUEST' ) && XMLRPC_REQUEST );
		if ( ! $api ) {
			return $refusal;
		}
		// XML-RPC and REST accept only Application Passwords. A real account password is an
		// interactive credential, even when a script sends it, and enforced mode refuses it.
		if ( $user instanceof \WP_User ) {
			$application = self::$application_password_user;
			return $application > 0 && (int) $user->ID === $application ? $user : new \WP_Error(
				'accesslobby_application_password_required',
				__( 'This site accepts only Application Passwords for API access. Use AccessLobby to sign in interactively.', 'accesslobby-sso' )
			);
		}
		return $user;
	}

	public function assets(): void {
		wp_enqueue_style( 'accesslobby-sso', plugins_url( 'assets/login.css', ACCESSLOBBY_WP_FILE ), array(), ACCESSLOBBY_WP_VERSION );
		if ( ! is_user_logged_in() ) {
			wp_enqueue_script( 'accesslobby-sso', plugins_url( 'assets/login.js', ACCESSLOBBY_WP_FILE ), array(), ACCESSLOBBY_WP_VERSION, true );
			wp_add_inline_script(
				'accesslobby-sso',
				'window.accessLobbyWordPress=' . wp_json_encode(
					array(
						'mode'  => Config::get()['mode'],
						'start' => Config::route( 'start' ),
						'label' => __( 'Continue with AccessLobby', 'accesslobby-sso' ),
					)
				) . ';',
				'before'
			);
		}
	}
}
