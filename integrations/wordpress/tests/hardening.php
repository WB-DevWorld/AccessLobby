<?php
/**
 * Owned process fixture for the December 2026 hardening: real connector classes, simulated
 * WordPress functions and an in-memory database. One case per process so request constants
 * such as XMLRPC_REQUEST and REST_REQUEST can differ per case.
 */
namespace AccessLobby\WordPress {
	function time(): int { return $GLOBALS['alwp_clock']; }
	function header( string $value ): void {}
}

namespace {
	use AccessLobby\WordPress\Cli;
	use AccessLobby\WordPress\Config;
	use AccessLobby\WordPress\Controller;
	use AccessLobby\WordPress\Failure;
	use AccessLobby\WordPress\Http;
	use AccessLobby\WordPress\Oidc;
	use AccessLobby\WordPress\TokenValidator;
	use AccessLobby\WordPress\Links;
	use AccessLobby\WordPress\Plugin;
	use AccessLobby\WordPress\Security;
	use AccessLobby\WordPress\Sessions;
	use AccessLobby\WordPress\Store;
	use AccessLobby\WordPress\Surfaces;

	$case = $argv[1] ?? '';
	$cases = array(
		'xmlrpc_account_password', 'xmlrpc_application_password', 'xmlrpc_multicall_reuse', 'xmlrpc_other_user',
		'rest_account_password', 'rest_application_password', 'failed_passthrough', 'machine_auth_off',
		'cli_password', 'hybrid_xmlrpc_password', 'interactive_password',
		'revoked_marker', 'migrate_failure_enforced', 'migrate_failure_hybrid', 'registration_audit_failure',
		'holder_has_no_removal_route', 'holder_start_unlink_refused', 'holder_account_surface',
		'admin_removes_other', 'admin_self_enforced_refused', 'admin_get_refused',
		'admin_requires_capability', 'cli_revoke_identity', 'cli_revoke_login', 'cli_list',
		'deleted_user_frees_identity', 'password_reset_hybrid_removes', 'password_reset_enforced_keeps',
		'password_reset_storage_failure', 'remove_audit_failure_keeps_link', 'link_notice',
		'notice_mail_failure', 'notice_audit_failure', 'unlinked_row_admin_removable',
	);
	if ( ! in_array( $case, $cases, true ) ) {
		fwrite( STDERR, "Unknown owned fixture case\n" );
		exit( 2 );
	}
	if ( str_starts_with( $case, 'xmlrpc_' ) || in_array( $case, array( 'failed_passthrough', 'machine_auth_off', 'hybrid_xmlrpc_password' ), true ) ) {
		define( 'XMLRPC_REQUEST', true );
	}
	if ( str_starts_with( $case, 'rest_' ) ) {
		define( 'REST_REQUEST', true );
	}
	if ( str_starts_with( $case, 'cli_' ) ) {
		define( 'WP_CLI', true );
	}
	require __DIR__ . '/bootstrap.php';
	define( 'ARRAY_A', 'ARRAY_A' );
	define( 'DB_NAME', 'owned-hardening' );
	define( 'ACCESSLOBBY_WP_VERSION', 'fixture' );
	define( 'ACCESSLOBBY_WP_FILE', __DIR__ . '/../accesslobby-sso.php' );
	define( 'ABSPATH', sys_get_temp_dir() . '/alwp-hardening-' . getmypid() . '/' );

	$GLOBALS['alwp_clock']    = 2000000000;
	$GLOBALS['alwp_options']  = array(
		'accesslobby_sso' => array(
			'issuer' => 'https://iam.example.test/realms/owned', 'api' => 'https://api.example.test',
			'client_id' => 'wordpress-hardening', 'mode' => 'enforced', 'machine_auth' => true,
		),
		'admin_email'     => 'site-admin@example.test',
		'accesslobby_schema' => '2',
	);
	$GLOBALS['alwp_hooks']      = array();
	$GLOBALS['alwp_mail']       = array();
	$GLOBALS['alwp_mail_result'] = true;
	$GLOBALS['alwp_transients'] = array();
	$GLOBALS['alwp_current']    = 7;
	$GLOBALS['alwp_caps']       = array();
	$GLOBALS['alwp_nonce_ok']   = true;
	$GLOBALS['alwp_token']      = 'owned-current-token';
	$GLOBALS['alwp_token_meta'] = array( 'owned-current-token' => array( 'login' => 2000000000 - 3600, 'accesslobby_sso' => true ) );
	$GLOBALS['alwp_destroyed']  = array();
	$GLOBALS['alwp_cli']        = array();
	$GLOBALS['alwp_users']      = array();

	final class WP_Error {
		public array $errors = array();
		public function __construct( string $code = '', string $message = '' ) { if ( '' !== $code ) { $this->errors[ $code ][] = $message; } }
		public function add( string $code, string $message ): void { $this->errors[ $code ][] = $message; }
		public function get_error_codes(): array { return array_keys( $this->errors ); }
	}
	final class WP_User {
		public array $roles = array( 'subscriber' );
		public array $allcaps = array( 'read' => true );
		public function __construct( public int $ID, public string $user_login = '', public string $user_email = '', public string $display_name = '', public string $user_pass = '' ) {}
	}
	final class WP_Session_Tokens {
		public function __construct( private int $user ) {}
		public static function get_instance( $user ): self { return new self( (int) $user ); }
		public function get( $token ) { return $GLOBALS['alwp_token_meta'][ $token ] ?? null; }
		public function destroy( $token ): void { $GLOBALS['alwp_destroyed'][] = $token; unset( $GLOBALS['alwp_token_meta'][ $token ] ); }
	}
	final class RedirectSignal extends RuntimeException {}
	final class ReachedOidc extends RuntimeException {}
	final class DieSignal extends RuntimeException {
		public function __construct( public int $status ) { parent::__construct( 'wp_die' ); }
	}
	final class WP_CLI {
		public static function add_command( $name, $callable, $args = array() ) {}
		public static function line( $line ) { $GLOBALS['alwp_cli'][] = array( 'line', $line ); }
		public static function success( $line ) { $GLOBALS['alwp_cli'][] = array( 'success', $line ); }
		public static function confirm( $question, $assoc = array() ) {
			if ( empty( $assoc['yes'] ) ) { throw new RuntimeException( 'confirmation required' ); }
		}
		public static function error( $line ) { $GLOBALS['alwp_cli'][] = array( 'error', $line ); throw new RuntimeException( 'cli error ' . $line ); }
	}

	/** In-memory subset of wpdb for the connector's own queries. */
	final class wpdb {
		public string $prefix = 'owned_';
		public string $users = 'owned_users';
		public string $usermeta = 'owned_usermeta';
		public string $last_error = '';
		public array $tables = array( 'links' => array(), 'state' => array(), 'sessions' => array(), 'audit' => array() );
		public bool $audit_fails = false;
		public string $engine = 'InnoDB';
		private array $args = array();
		private ?array $snapshot = null;
		private int $id = 0;
		private function suffix( string $table ): string { return str_replace( 'owned_accesslobby_', '', $table ); }
		public function prepare( $query, ...$args ) { $this->args = $args; return $query; }
		public function get_charset_collate() { return ''; }
		public function query( $query ) {
			if ( 'START TRANSACTION' === $query ) { $this->snapshot = $this->tables; return true; }
			if ( 'COMMIT' === $query ) { $this->snapshot = null; return true; }
			if ( 'ROLLBACK' === $query ) { $this->tables = $this->snapshot ?? $this->tables; $this->snapshot = null; return true; }
			return true;
		}
		public function get_var( $query ) {
			if ( str_contains( $query, 'GET_LOCK' ) || str_contains( $query, 'RELEASE_LOCK' ) ) { return '1'; }
			if ( str_contains( $query, 'ENGINE' ) ) { return $this->engine; }
			if ( str_contains( $query, 'COUNT(*)' ) ) { return (string) count( $this->tables[ $this->suffix( $this->args[0] ) ] ); }
			throw new RuntimeException( 'unexpected get_var ' . $query );
		}
		private function find( string $suffix, string $column, $value ): array {
			return array_values( array_filter( $this->tables[ $suffix ], static fn( $row ) => (string) $row[ $column ] === (string) $value ) );
		}
		public function get_row( $query, $format ) {
			if ( str_contains( $query, 'state_key=%s AND kind=%s' ) ) {
				foreach ( $this->tables['state'] as $row ) {
					if ( $row['state_key'] === $this->args[0] && $row['kind'] === $this->args[1] && $row['expires'] > $this->args[2] ) { return $row; }
				}
				return null;
			}
			foreach ( array( 'user_id', 'identity_key', 'subject_key', 'token_key' ) as $column ) {
				if ( str_contains( $query, 'WHERE ' . $column . '=' ) ) {
					$suffix = 'token_key' === $column ? 'sessions' : 'links';
					return $this->find( $suffix, $column, $this->args[1] )[0] ?? null;
				}
			}
			throw new RuntimeException( 'unexpected get_row ' . $query );
		}
		public function get_results( $query, $format ) {
			if ( str_contains( $query, 'WHERE identity=%s' ) ) { return $this->find( 'links', 'identity', $this->args[1] ); }
			if ( str_contains( $query, 'ORDER BY id LIMIT' ) ) { return array_slice( $this->tables['links'], $this->args[2], $this->args[1] ); }
			if ( str_contains( $query, 'sid_key=%s' ) ) { return $this->find( 'sessions', 'sid_key', $this->args[0] ); }
			if ( str_contains( $query, 'WHERE user_id=%d' ) ) { return $this->find( 'sessions', 'user_id', $this->args[1] ); }
			throw new RuntimeException( 'unexpected get_results ' . $query );
		}
		public function insert( $table, $data ) {
			$suffix = $this->suffix( $table );
			if ( 'audit' === $suffix && $this->audit_fails ) { return false; }
			if ( 'links' === $suffix ) {
				foreach ( array( 'identity_key', 'subject_key', 'user_id' ) as $unique ) {
					if ( $this->find( 'links', $unique, $data[ $unique ] ) ) { return false; }
				}
				$data['id'] = ++$this->id;
			}
			if ( 'state' === $suffix && $this->find( 'state', 'state_key', $data['state_key'] ) ) { return false; }
			$this->tables[ $suffix ][] = $data;
			return 1;
		}
		public function update( $table, $data, $where ) {
			$suffix = $this->suffix( $table );
			$count  = 0;
			foreach ( $this->tables[ $suffix ] as $i => $row ) {
				if ( (string) $row[ array_key_first( $where ) ] === (string) reset( $where ) ) { $this->tables[ $suffix ][ $i ] = array_merge( $row, $data ); ++$count; }
			}
			return $count;
		}
		public function delete( $table, $where ) {
			$suffix = $this->suffix( $table );
			$before = count( $this->tables[ $suffix ] );
			$this->tables[ $suffix ] = array_values( array_filter( $this->tables[ $suffix ], static function ( $row ) use ( $where ) {
				foreach ( $where as $column => $value ) { if ( (string) $row[ $column ] !== (string) $value ) { return true; } }
				return false;
			} ) );
			return $before - count( $this->tables[ $suffix ] );
		}
		public function events(): array { return array_column( $this->tables['audit'], 'event' ); }
	}

	function get_option( $name, $fallback = false ) { return $GLOBALS['alwp_options'][ $name ] ?? $fallback; }
	function update_option( $name, $value, $autoload = null ) { $GLOBALS['alwp_options'][ $name ] = $value; return true; }
	function add_filter( $hook, $callback, $priority = 10, $args = 1 ) { $GLOBALS['alwp_hooks'][ $hook ][] = array( $callback, $priority ); return true; }
	function add_action( $hook, $callback, $priority = 10, $args = 1 ) { return add_filter( $hook, $callback, $priority, $args ); }
	function do_action( $hook, ...$args ) {}
	function apply_filters( $hook, $value, ...$args ) { return $value; }
	function __( $text, $domain = '' ) { return $text; }
	function esc_html__( $text, $domain = '' ) { return $text; }
	function esc_html( $text ) { return htmlspecialchars( (string) $text ); }
	function esc_attr( $text ) { return htmlspecialchars( (string) $text ); }
	function esc_url( $url ) { return (string) $url; }
	function wp_doing_cron() { return false; }
	function is_multisite() { return false; }
	function is_user_logged_in() { return $GLOBALS['alwp_current'] > 0; }
	function get_current_user_id() { return $GLOBALS['alwp_current']; }
	function current_user_can( $cap ) { return in_array( $cap, $GLOBALS['alwp_caps'], true ); }
	function wp_generate_uuid4() { return '00000000-0000-4000-8000-00000000000a'; }
	function get_userdata( $id ) { return $GLOBALS['alwp_users'][ (int) $id ] ?? false; }
	function get_user_by( $field, $value ) {
		foreach ( $GLOBALS['alwp_users'] as $user ) { if ( 'login' === $field && $user->user_login === $value ) { return $user; } }
		return false;
	}
	function is_email( $email ) { return is_string( $email ) && false !== filter_var( $email, FILTER_VALIDATE_EMAIL ); }
	function switch_to_user_locale( $id ) { return false; }
	function restore_previous_locale() {}
	function get_bloginfo( $show ) { return 'Owned &amp; Fixture Shop'; }
	function wp_specialchars_decode( $text, $quotes ) { return htmlspecialchars_decode( $text, $quotes ); }
	function wp_mail( $to, $subject, $body ) {
		if ( 'throw' === $GLOBALS['alwp_mail_result'] ) { throw new RuntimeException( 'mail transport' ); }
		$GLOBALS['alwp_mail'][] = compact( 'to', 'subject', 'body' );
		return $GLOBALS['alwp_mail_result'];
	}
	function wp_check_password( $password, $hash, $id ) { return 'correct horse' === $password; }
	function get_transient( $key ) { return $GLOBALS['alwp_transients'][ $key ] ?? false; }
	function set_transient( $key, $value, $seconds ) { $GLOBALS['alwp_transients'][ $key ] = $value; return true; }
	function delete_transient( $key ) { unset( $GLOBALS['alwp_transients'][ $key ] ); return true; }
	function wp_get_session_token() { return $GLOBALS['alwp_token']; }
	function wp_unslash( $value ) { return $value; }
	function wp_verify_nonce( $nonce, $action ) { return $GLOBALS['alwp_nonce_ok'] && 'owned-nonce' === $nonce ? 1 : false; }
	function check_admin_referer( $action ) { if ( ! $GLOBALS['alwp_nonce_ok'] ) { throw new DieSignal( 403 ); } return 1; }
	function nocache_headers() {}
	function admin_url( $path = '' ) { return 'https://example.test/wp-admin/' . $path; }
	function add_query_arg( $name, $value, $url ) { return $url . ( str_contains( $url, '?' ) ? '&' : '?' ) . $name . '=' . rawurlencode( (string) $value ); }
	function wp_safe_redirect( $url, $status = 302 ) { $GLOBALS['alwp_redirect'] = $url; throw new RedirectSignal( $url ); }
	function wp_die( $message = '', $title = '', $args = array() ) { throw new DieSignal( (int) ( $args['response'] ?? 500 ) ); }
	function sanitize_key( $key ) { return preg_replace( '/[^a-z0-9_\-]/', '', strtolower( (string) $key ) ); }
	function clean_user_cache( $id ) {}
	function is_wp_error( $value ) { return $value instanceof WP_Error; }
	function wp_nonce_field( $action ) { echo '<input type="hidden" name="_wpnonce" data-action="' . htmlspecialchars( $action ) . '">'; }
	function get_edit_profile_url() { return 'https://example.test/wp-admin/profile.php'; }
	function wp_safe_remote_request( $url, $args ) { throw new ReachedOidc( 'upstream authorization reached' ); }

	$check = static function ( bool $condition, string $label ) use ( $case ): void {
		if ( ! $condition ) {
			echo json_encode( array( 'case' => $case, 'passed' => false, 'failed' => $label ) ) . "\n";
			exit( 1 );
		}
	};
	$db       = new wpdb();
	$GLOBALS['wpdb'] = $db;
	$store    = new Store( $db );
	$sessions = new Sessions( $store );
	$links    = new Links( $store, $sessions );
	$identity = '11111111-2222-4333-8444-555555555555';
	$link_row = static function ( int $user, string $person, string $state = 'active' ) use ( $db ): void {
		$db->insert( 'owned_accesslobby_links', array(
			'identity_key' => hash( 'sha256', 'https://iam.example.test/realms/owned' . "\0" . $person ),
			'subject_key'  => hash( 'sha256', 'https://iam.example.test/realms/owned' . "\0" . 'subject-' . $person ),
			'issuer' => 'https://iam.example.test/realms/owned', 'subject' => 'subject-' . $person, 'identity' => $person,
			'user_id' => $user, 'link_state' => $state, 'provenance' => 'dual_proof', 'created_at' => 1, 'updated_at' => 2,
		) );
	};
	$sso_session = static function ( int $user, string $token ) use ( $db ): void {
		$GLOBALS['alwp_token_meta'][ $token ] = array( 'login' => 2000000000 - 60, 'accesslobby_sso' => true );
		$db->insert( 'owned_accesslobby_sessions', array( 'token_key' => Security::fingerprint( $token ), 'sid_key' => 'sid', 'subject_key' => 's',
			'user_id' => $user, 'sealed_token' => Security::seal( array( 'token' => $token ) ), 'expires' => 2000000000 + 600 ) );
	};
	$GLOBALS['alwp_users'][7] = new WP_User( 7, 'owned_shopper', 'shopper@example.test', 'Owned Shopper', 'hash' );
	$GLOBALS['alwp_users'][8] = new WP_User( 8, 'owned_other', 'other@example.test', 'Owned Other', 'hash' );
	$GLOBALS['alwp_users'][9] = new WP_User( 9, 'owned_new', 'new@example.test', 'Owned New', 'hash' );
	$redirected = static function ( callable $operation ): string {
		try { $operation(); } catch ( RedirectSignal $signal ) { return $signal->getMessage(); }
		return '';
	};
	$set_mode = static function ( string $mode, bool $machine = true ): void {
		$GLOBALS['alwp_options']['accesslobby_sso']['mode'] = $mode;
		$GLOBALS['alwp_options']['accesslobby_sso']['machine_auth'] = $machine;
	};
	$codes = static fn( $value ) => $value instanceof WP_Error ? $value->get_error_codes() : array();

	switch ( $case ) {
		case 'xmlrpc_account_password':
		case 'rest_account_password':
			// Core's username/password callback returned the user; no Application Password was used.
			$user = $GLOBALS['alwp_users'][7];
			Surfaces::begin_authentication( null );
			$result = ( new Surfaces( $store ) )->password_policy( $user, 'owned_shopper', 'account-password' );
			$check( array( 'accesslobby_application_password_required' ) === $codes( $result ), 'account password refused on API surface' );
			break;
		case 'xmlrpc_application_password':
		case 'rest_application_password':
			$user = $GLOBALS['alwp_users'][7];
			Surfaces::begin_authentication( null );
			Surfaces::application_password_authenticated( $user );
			$check( $user === ( new Surfaces( $store ) )->password_policy( $user ), 'Application Password authentication preserved' );
			break;
		case 'xmlrpc_multicall_reuse':
			$user   = $GLOBALS['alwp_users'][7];
			$policy = new Surfaces( $store );
			Surfaces::begin_authentication( null );
			Surfaces::application_password_authenticated( $user );
			$check( $user === $policy->password_policy( $user ), 'first multicall entry used an Application Password' );
			Surfaces::begin_authentication( null );
			$check( array( 'accesslobby_application_password_required' ) === $codes( $policy->password_policy( $user ) ), 'later account-password entry cannot reuse earlier evidence' );
			break;
		case 'xmlrpc_other_user':
			Surfaces::begin_authentication( null );
			Surfaces::application_password_authenticated( $GLOBALS['alwp_users'][8] );
			$check( array( 'accesslobby_application_password_required' ) === $codes( ( new Surfaces( $store ) )->password_policy( $GLOBALS['alwp_users'][7] ) ), 'evidence for another user does not count' );
			break;
		case 'failed_passthrough':
			$error = new WP_Error( 'incorrect_password', 'no' );
			Surfaces::begin_authentication( null );
			$check( $error === ( new Surfaces( $store ) )->password_policy( $error ), 'failed authentication passes through unchanged' );
			break;
		case 'machine_auth_off':
			$set_mode( 'enforced', false );
			Surfaces::begin_authentication( null );
			Surfaces::application_password_authenticated( $GLOBALS['alwp_users'][7] );
			$check( array( 'accesslobby_sso_required' ) === $codes( ( new Surfaces( $store ) )->password_policy( $GLOBALS['alwp_users'][7] ) ), 'machine policy off refuses every password' );
			break;
		case 'cli_password':
			Surfaces::begin_authentication( null );
			$check( $GLOBALS['alwp_users'][7] === ( new Surfaces( $store ) )->password_policy( $GLOBALS['alwp_users'][7] ), 'host CLI keeps its machine policy' );
			break;
		case 'hybrid_xmlrpc_password':
			$set_mode( 'hybrid' );
			Surfaces::begin_authentication( null );
			$check( $GLOBALS['alwp_users'][7] === ( new Surfaces( $store ) )->password_policy( $GLOBALS['alwp_users'][7] ), 'hybrid mode keeps local authentication' );
			break;
		case 'interactive_password':
			Surfaces::begin_authentication( null );
			Surfaces::application_password_authenticated( $GLOBALS['alwp_users'][7] );
			$check( array( 'accesslobby_sso_required' ) === $codes( ( new Surfaces( $store ) )->password_policy( $GLOBALS['alwp_users'][7] ) ), 'interactive login refused in enforced mode' );
			break;
		case 'revoked_marker':
			$check( Sessions::REVOKED_SID_MARKER_SECONDS >= 12 * 3600 && 13 * 3600 === Sessions::REVOKED_SID_MARKER_SECONDS, 'marker outlives a 12-hour session' );
			$sessions->backchannel( array( 'sid' => 'owned-sid', 'jti' => 'owned-jti' ), Config::get() );
			$expiries = array_column( $db->tables['state'], 'expires', 'kind' );
			$check( 2000000000 + 13 * 3600 === $expiries['revoked_sid'] && 2000000000 + 600 === $expiries['logout_jti'], 'markers use the named lifetimes' );
			break;
		case 'migrate_failure_enforced':
		case 'migrate_failure_hybrid':
			$set_mode( 'migrate_failure_hybrid' === $case ? 'hybrid' : 'enforced' );
			$GLOBALS['alwp_options']['accesslobby_schema'] = '1';
			@mkdir( ABSPATH . 'wp-admin/includes', 0700, true );
			file_put_contents( ABSPATH . 'wp-admin/includes/upgrade.php', "<?php function dbDelta( \$sql ) { return array(); }\n" );
			$db->engine = 'MyISAM';
			$GLOBALS['wpdb'] = $db;
			try {
				Plugin::boot();
			} finally {
				unlink( ABSPATH . 'wp-admin/includes/upgrade.php' );
				rmdir( ABSPATH . 'wp-admin/includes' ); rmdir( ABSPATH . 'wp-admin' ); rmdir( ABSPATH );
			}
			$hooks = $GLOBALS['alwp_hooks'];
			$check( ! isset( $hooks['rest_api_init'] ) && ! isset( $hooks['accesslobby_cleanup'] ), 'no SSO routes are registered after a schema failure' );
			$check( '1' === $GLOBALS['alwp_options']['accesslobby_schema'], 'failed schema is not recorded as current' );
			$check( isset( $hooks['determine_current_user'] ) && isset( $hooks['admin_notices'] ), 'administrators are told and SSO sessions are refused' );
			$check( 0 === Plugin::refuse_sso_session( 7 ), 'AccessLobby-created session refused while unavailable' );
			$GLOBALS['alwp_token_meta']['owned-current-token'] = array( 'login' => 1 );
			$check( 7 === Plugin::refuse_sso_session( 7 ), 'local session continues' );
			if ( 'migrate_failure_enforced' === $case ) {
				$check( isset( $hooks['authenticate'] ) && isset( $hooks['login_init'] ), 'enforced mode keeps local passwords closed' );
			} else {
				$check( ! isset( $hooks['authenticate'] ) && ! isset( $hooks['login_init'] ), 'hybrid local login keeps working' );
			}
			break;
		case 'registration_audit_failure':
			$GLOBALS['alwp_current'] = 0;
			$db->audit_fails = true;
			$errors = ( new Surfaces( $store ) )->registration_errors( new WP_Error() );
			$check( array( 'accesslobby_sso_required' ) === $errors->get_error_codes(), 'registration stays refused without an audit row' );
			break;
		case 'holder_has_no_removal_route':
			$links->register();
			$hooks = array_keys( $GLOBALS['alwp_hooks'] );
			$check( ! in_array( 'admin_post_alwp_remove_link', $hooks, true ) && ! preg_grep( '/^admin_post_nopriv_/', $hooks ), 'no account-holder removal action is registered' );
			$check( in_array( 'admin_post_alwp_revoke_link', $hooks, true ) && ! method_exists( $links, 'owner_remove' ) && ! method_exists( $links, 'local_proof' ), 'only the administrator route exists' );
			try { $store->remove_link( 7, 'owner' ); $thrown = ''; } catch ( Failure $e ) { $thrown = $e->getMessage(); }
			$check( 'invalid_link_removal' === $thrown, 'storage refuses an account-holder actor' );
			break;
		case 'holder_start_unlink_refused':
			$link_row( 7, $identity );
			$controller = new Controller( $store, new Oidc( new Http(), new TokenValidator() ), $sessions, $links );
			$_SERVER['REQUEST_METHOD'] = 'POST';
			$_REQUEST = array( 'intent' => 'unlink', '_wpnonce' => 'owned-nonce' );
			$attempt = static function () use ( $controller ): string {
				try { $controller->start(); } catch ( Failure $e ) { return $e->getMessage(); } catch ( ReachedOidc $e ) { return 'reached_oidc'; }
				return '';
			};
			$set_mode( 'hybrid' );
			$check( 'administrator_required' === $attempt(), 'account holder with a valid nonce cannot start a disconnect' );
			$check( 'active' === $store->link_for_user( 7 )['link_state'] && array() === $db->tables['state'], 'no flow was stored and the link is unchanged' );
			$GLOBALS['alwp_caps'] = array( 'manage_options' );
			$check( 'reached_oidc' === $attempt(), 'an administrator may start the fresh-proof disconnect in hybrid mode' );
			$set_mode( 'enforced' );
			$check( 'host_recovery_required' === $attempt(), 'enforced mode keeps disconnect closed even for administrators' );
			break;
		case 'holder_account_surface':
			$set_mode( 'hybrid' );
			$_SERVER['REQUEST_URI'] = '/my-account/';
			$surfaces = new Surfaces( $store );
			$render   = static function () use ( $surfaces ): string { ob_start(); $surfaces->account_actions(); return (string) ob_get_clean(); };
			$link_row( 7, $identity );
			$html = $render();
			$check( ! str_contains( $html, 'Disconnect' ) && ! str_contains( $html, 'alwp_unlink' ) && ! str_contains( $html, 'type="password"' ) && ! str_contains( $html, 'admin-post' ), 'account holder sees no removal control' );
			$check( str_contains( $html, 'Only a site administrator can remove this connection.' ), 'account holder is told who can remove it' );
			$GLOBALS['alwp_caps'] = array( 'manage_options' );
			$check( str_contains( $render(), 'Disconnect AccessLobby' ), 'administrator sees the fresh-proof disconnect' );
			$GLOBALS['alwp_caps'] = array();
			$GLOBALS['alwp_current'] = 9;
			$check( str_contains( $render(), 'Connect AccessLobby' ), 'unlinked holders can still connect with dual proof' );
			break;
		case 'admin_get_refused':
			$GLOBALS['alwp_caps'] = array( 'manage_options' );
			$link_row( 8, $identity );
			$_SERVER['REQUEST_METHOD'] = 'GET';
			$_POST = array( 'user' => '8' );
			$check( str_contains( $redirected( array( $links, 'administrator_remove' ) ), 'accesslobby_link=post_required' ) && (bool) $store->link_for_user( 8 ), 'GET cannot remove a link' );
			break;
		case 'admin_removes_other':
			$GLOBALS['alwp_caps'] = array( 'manage_options' );
			$link_row( 8, $identity );
			$_SERVER['REQUEST_METHOD'] = 'POST';
			$_POST = array( 'user' => '8' );
			$url = $redirected( array( $links, 'administrator_remove' ) );
			$check( str_contains( $url, 'options-general.php?page=accesslobby-sso&accesslobby_link=removed' ), 'administrator returns to settings' );
			$check( ! $store->link_for_user( 8 ) && in_array( 'account_link_removed_administrator', $db->events(), true ), 'administrator removal audited' );
			$check( 'other@example.test' === $GLOBALS['alwp_mail'][0]['to'] && str_contains( $GLOBALS['alwp_mail'][0]['body'], 'A site administrator removed it.' ), 'account holder emailed' );
			break;
		case 'admin_self_enforced_refused':
			$GLOBALS['alwp_caps'] = array( 'manage_options' );
			$link_row( 7, $identity );
			$_SERVER['REQUEST_METHOD'] = 'POST';
			$_POST = array( 'user' => '7' );
			$check( str_contains( $redirected( array( $links, 'administrator_remove' ) ), 'host_recovery_required' ) && (bool) $store->link_for_user( 7 ), 'enforced administrator cannot lock themselves out' );
			break;
		case 'admin_requires_capability':
			$link_row( 8, $identity );
			$_SERVER['REQUEST_METHOD'] = 'POST';
			$_POST = array( 'user' => '8' );
			try { $links->administrator_remove(); $status = 0; } catch ( DieSignal $signal ) { $status = $signal->status; }
			$check( 403 === $status && (bool) $store->link_for_user( 8 ), 'ordinary user cannot remove links' );
			break;
		case 'cli_revoke_identity':
		case 'cli_revoke_login':
			$link_row( 8, $identity );
			$link_row( 7, '99999999-2222-4333-8444-555555555555' );
			try { Cli::link_revoke( $store, $links, array( $identity ), array() ); $confirmed = true; } catch ( RuntimeException $e ) { $confirmed = false; }
			$check( ! $confirmed && (bool) $store->link_for_user( 8 ), 'revoke asks for confirmation' );
			Cli::link_revoke( $store, $links, array( 'cli_revoke_identity' === $case ? $identity : 'owned_other' ), array( 'yes' => true ) );
			$check( ! $store->link_for_user( 8 ) && (bool) $store->link_for_user( 7 ), 'only the selected link removed' );
			$check( in_array( 'account_link_removed_host', $db->events(), true ) && 'success' === end( $GLOBALS['alwp_cli'] )[0], 'host removal audited' );
			try { Cli::link_revoke( $store, $links, array( $identity ), array( 'yes' => true ) ); $missing = false; } catch ( RuntimeException $e ) { $missing = 'cli error account_link_missing' === $e->getMessage(); }
			$check( $missing, 'second revoke reports a missing link' );
			break;
		case 'cli_list':
			$link_row( 8, $identity );
			$link_row( 77, '99999999-2222-4333-8444-555555555555', 'unlinked' );
			eval( 'namespace WP_CLI\Utils; function format_items( $format, $items, $fields ) { $GLOBALS["alwp_listed"] = compact( "format", "items", "fields" ); }' );
			Cli::link_list( $store, array( 'format' => 'json' ) );
			$listed = $GLOBALS['alwp_listed'];
			$check( 'json' === $listed['format'] && 2 === count( $listed['items'] ), 'every link listed' );
			$check( 'owned_other' === $listed['items'][0]['user_login'] && '(deleted)' === $listed['items'][1]['user_login'] && 'unlinked' === $listed['items'][1]['state'], 'deleted accounts and retained links shown' );
			$check( ! str_contains( json_encode( $listed ), 'subject-' ) && ! in_array( 'subject', $listed['fields'], true ), 'provider subjects are not printed' );
			break;
		case 'deleted_user_frees_identity':
			$link_row( 8, $identity );
			$sso_session( 8, 'owned-deleted-token' );
			unset( $GLOBALS['alwp_users'][8] );
			$links->user_deleted( 8 );
			$check( ! $store->link_for_user( 8 ) && array() === $db->tables['sessions'] && array() === $GLOBALS['alwp_mail'], 'row and sessions removed, nobody emailed' );
			$check( in_array( 'account_link_removed_user_deleted', $db->events(), true ), 'deletion audited' );
			$person = array( 'issuer' => 'https://iam.example.test/realms/owned', 'identity' => $identity, 'subject' => 'subject-' . $identity );
			$check( 9 === $store->resolve( $person, Config::get(), 9 ), 'the person can link a new account' );
			break;
		case 'password_reset_hybrid_removes':
		case 'password_reset_enforced_keeps':
			$set_mode( 'password_reset_hybrid_removes' === $case ? 'hybrid' : 'enforced' );
			$link_row( 7, $identity );
			$links->password_reset( $GLOBALS['alwp_users'][7] );
			$hybrid = 'password_reset_hybrid_removes' === $case;
			$check( $hybrid === ! $store->link_for_user( 7 ), 'reset removes the link only in WordPress + AccessLobby mode' );
			$check( $hybrid === ( 1 === count( $GLOBALS['alwp_mail'] ) ), 'removal notified' );
			break;
		case 'password_reset_storage_failure':
			$set_mode( 'hybrid' );
			$link_row( 7, $identity );
			$db->audit_fails = true;
			try { $links->password_reset( $GLOBALS['alwp_users'][7] ); $status = 0; } catch ( DieSignal $signal ) { $status = $signal->status; }
			$check( 503 === $status && (bool) $store->link_for_user( 7 ), 'reset stops before the password changes' );
			break;
		case 'remove_audit_failure_keeps_link':
			$link_row( 7, $identity );
			$db->audit_fails = true;
			try { $store->remove_link( 7, 'administrator' ); $thrown = ''; } catch ( Failure $e ) { $thrown = $e->getMessage(); }
			$check( 'audit_storage_unavailable' === $thrown && (bool) $store->link_for_user( 7 ), 'unaudited removal rolls back' );
			try { $store->remove_link( 7, 'anyone' ); $thrown = ''; } catch ( Failure $e ) { $thrown = $e->getMessage(); }
			$check( 'invalid_link_removal' === $thrown, 'unknown actor refused' );
			break;
		case 'link_notice':
			$check( $links->notify( 7, 'linked' ), 'notice sent' );
			$mail = $GLOBALS['alwp_mail'][0];
			$check( 'shopper@example.test' === $mail['to'] && '[Owned & Fixture Shop] AccessLobby sign-in was connected to your account' === $mail['subject'], 'sent to the account holder' );
			$check( str_contains( $mail['body'], 'Hello Owned Shopper,' ) && str_contains( $mail['body'], 'contact the site administrator' ) && str_contains( $mail['body'], 'site-admin@example.test' ), 'tells the holder to contact the administrator' );
			$check( ! str_contains( $mail['body'], 'profile' ) && ! str_contains( $mail['body'], 'change your password' ) && str_contains( $mail['body'], 'Only the site administrator can remove the connection.' ), 'no self-removal instructions' );
			$check( str_contains( $mail['body'], '2033-05-18 03:33 UTC' ) && ! preg_match( '/token|subject|[0-9a-f]{8}-[0-9a-f]{4}/i', $mail['body'] ), 'no identifiers or secrets' );
			$check( array( 'account_link_notice_sent' ) === $db->events(), 'notice audited' );
			break;
		case 'notice_mail_failure':
			$GLOBALS['alwp_mail_result'] = false;
			$check( false === $links->notify( 7, 'linked' ) && array( 'account_link_notice_failed' ) === $db->events(), 'mail failure audited, not raised' );
			$GLOBALS['alwp_mail_result'] = 'throw';
			$check( false === $links->notify( 7, 'linked' ), 'mail exception contained' );
			break;
		case 'notice_audit_failure':
			$db->audit_fails = true;
			$check( true === $links->notify( 7, 'linked' ) && 1 === count( $GLOBALS['alwp_mail'] ), 'audit failure cannot undo a sent notice' );
			break;
		case 'unlinked_row_admin_removable':
			$GLOBALS['alwp_caps'] = array( 'manage_options' );
			$link_row( 8, $identity, 'unlinked' );
			$_SERVER['REQUEST_METHOD'] = 'POST';
			$_POST = array( 'user' => '8' );
			$redirected( array( $links, 'administrator_remove' ) );
			$person = array( 'issuer' => 'https://iam.example.test/realms/owned', 'identity' => '22222222-2222-4333-8444-555555555555', 'subject' => 'another' );
			$check( ! $store->link_for_user( 8 ) && 8 === $store->resolve( $person, Config::get(), 8 ), 'a retained unlinked row no longer blocks a different identity' );
			break;
	}
	echo json_encode( array( 'case' => $case, 'passed' => true ) ) . "\n";
	exit( 0 );
}
