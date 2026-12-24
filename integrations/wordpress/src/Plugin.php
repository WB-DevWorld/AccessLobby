<?php
namespace AccessLobby\WordPress;

final class Plugin {
	public static function activate( bool $network_wide = false ): void {
		if ( $network_wide || is_multisite() || ! extension_loaded( 'sodium' ) || ! extension_loaded( 'openssl' ) ) {
			wp_die( esc_html__( 'AccessLobby requires a standalone WordPress installation, PHP 8.3+, OpenSSL and Sodium. Network/multisite activation is not supported yet.', 'accesslobby-sso' ) );
		}
		global $wpdb;
		$store = new Store( $wpdb );
		$store->migrate();
		$store->audit( 'plugin_activated', get_current_user_id() );
		if ( 'enforced' === Config::get()['mode'] ) {
			// Local sessions created during an authorized rollback cannot bypass re-enabled SSO.
			\WP_Session_Tokens::destroy_all_for_all_users();
			$store->audit( 'reactivation_sessions_invalidated', get_current_user_id() );
		}
		if ( ! wp_next_scheduled( 'accesslobby_cleanup' ) ) {
			wp_schedule_event( time() + 3600, 'hourly', 'accesslobby_cleanup' );
		}
		PageCache::clear();
	}

	public static function deactivate(): void {
		global $wpdb;
		( new Store( $wpdb ) )->audit( 'plugin_deactivated', get_current_user_id() );
		wp_clear_scheduled_hook( 'accesslobby_cleanup' );
		PageCache::clear();
	}

	public static function boot(): void {
		add_filter( 'send_auth_cookies', array( Sessions::class, 'allow_cookie' ), PHP_INT_MAX, 4 );
		if ( is_multisite() || ! extension_loaded( 'sodium' ) || ! extension_loaded( 'openssl' ) ) {
			self::unavailable( __( 'AccessLobby is inactive on this unsupported environment. Review its PHP extension and standalone-site requirements.', 'accesslobby-sso' ) );
			return;
		}
		global $wpdb;
		$store = new Store( $wpdb );
		try {
			$store->migrate();
		} catch ( \Throwable $error ) {
			// A missing or unverifiable schema must not take the whole site down on every request.
			// AccessLobby sign-in stops; the rest of the site keeps working.
			self::unavailable( __( 'AccessLobby sign-in is disabled because its database tables could not be created or verified. Check the database, then reload this page or reactivate the plugin.', 'accesslobby-sso' ) );
			return;
		}
		add_action(
			'before_woocommerce_init',
			static function () {
				if ( class_exists( \Automattic\WooCommerce\Utilities\FeaturesUtil::class ) ) {
					\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility( 'custom_order_tables', ACCESSLOBBY_WP_FILE, true );
				}
			}
		);
		$oidc       = new Oidc( new Http(), new TokenValidator() );
		$sessions   = new Sessions( $store );
		$reconciler = new Reconciler( $store, new Http() );
		add_filter( 'determine_current_user', array( $reconciler, 'current_user' ), 50 );
		add_action( 'init', array( $reconciler, 'guard_current' ), 0 );
		$links      = new Links( $store, $sessions );
		$controller = new Controller( $store, $oidc, $sessions, $links );
		add_action( 'login_init', array( $controller, 'dispatch' ), 0 );
		add_action( 'accesslobby_cleanup', array( $store, 'purge' ) );
		add_action(
			'rest_api_init',
			static function () use ( $controller ) {
				register_rest_route(
					'accesslobby/v1',
					'/backchannel-logout',
					array(
						'methods'             => 'POST',
						'callback'            => array(
							$controller,
							'backchannel',
						),
						'permission_callback' => '__return_true',
					)
				);
			}
		);
		add_filter(
			'wp_is_application_passwords_available',
			static function ( $available ) {
				$c = Config::get();
				return 'enforced' === $c['mode'] && ! $c['machine_auth'] ? false : $available;
			}
		);
		$links->register();
		( new Privacy( $store, $links ) )->register();
		Updates::register();
		SiteCheck::register_site_health();
		( new Surfaces( $store ) )->register();
		( new Admin( $store, new SiteCheck( $oidc, new Http() ), $links ) )->register();
		if ( defined( 'WP_CLI' ) && WP_CLI ) {
			Cli::register( $store, $links );
		}
	}

	/**
	 * The connector cannot run here. Fail closed for AccessLobby without breaking the site:
	 * no SSO routes are registered, sessions that AccessLobby created are no longer accepted
	 * (they cannot be reconciled), and in AccessLobby-only mode local passwords stay refused.
	 */
	public static function unavailable( string $message ): void {
		add_action(
			'admin_notices',
			static function () use ( $message ) {
				if ( current_user_can( 'manage_options' ) ) {
					echo '<div class="notice notice-error"><p>' . esc_html( $message ) . '</p></div>';
				}
			}
		);
		add_filter( 'determine_current_user', array( self::class, 'refuse_sso_session' ), 50 );
		if ( 'enforced' !== Config::get()['mode'] ) {
			return;
		}
		// Missing runtime prerequisites must never reopen interactive local passwords.
		global $wpdb;
		Surfaces::register_password_policy( new Surfaces( new Store( $wpdb ) ) );
		if ( ! Config::get()['machine_auth'] ) {
			add_filter( 'wp_is_application_passwords_available', '__return_false' );
		}
		add_action(
			'login_init',
			static function () {
				Security::private_headers();
				wp_die( esc_html__( 'Authentication is unavailable on this environment. Contact the host operator for recovery.', 'accesslobby-sso' ), '', array( 'response' => 503 ) );
			},
			0
		);
	}

	/** Without the connector's tables and checks, an AccessLobby-created session cannot be trusted. */
	public static function refuse_sso_session( mixed $user ): mixed {
		if ( ! is_int( $user ) || $user <= 0 ) {
			return $user;
		}
		$token = wp_get_session_token();
		if ( '' === $token ) {
			return $user;
		}
		$meta = \WP_Session_Tokens::get_instance( $user )->get( $token );
		return is_array( $meta ) && ! empty( $meta['accesslobby_sso'] ) ? 0 : $user;
	}
}
