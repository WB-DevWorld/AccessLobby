<?php
namespace AccessLobby\WordPress;

/**
 * "Check this site": the things that stop sign-in on real hosting, each with what to do.
 * Every request here is anonymous and changes nothing at AccessLobby.
 */
final class SiteCheck {
	public const OPTION = 'accesslobby_site_check';
	/** Seconds the site clock may differ before signed tokens start to fail. */
	private const CLOCK_LIMIT = 60;

	public function __construct( private readonly Oidc $oidc, private readonly Http $http ) {}

	private static function row( string $id, string $status, string $label, string $detail = '' ): array {
		return compact( 'id', 'status', 'label', 'detail' );
	}

	/** @return array<int, array{id: string, status: string, label: string, detail: string}> */
	public function run( array $c ): array {
		$rows   = array( $this->address() );
		$rows[] = $this->moved_login();
		if ( '' === $c['client_id'] ) {
			$rows[] = self::row( 'client', 'fail', __( 'No client ID is saved yet', 'accesslobby-sso' ), __( 'Finish steps 1 and 2, save, then check again.', 'accesslobby-sso' ) );
			return $rows;
		}
		$this->oidc->forget( $c );
		$service = $this->service( $c );
		$rows    = array_merge( $rows, $service );
		if ( 'fail' !== $service[0]['status'] ) {
			$rows[] = $this->client( $c );
		}
		$rows[] = $this->sign_in_page();
		$rows[] = $this->sign_out_notice();
		if ( ! empty( $c['jit'] ) && Config::jit_role_unsafe( $c ) ) {
			$rows[] = self::row( 'role', 'fail', __( 'New accounts are refused', 'accesslobby-sso' ), __( 'The role for new accounts is missing on this site, or a plugin gave it extra permissions. Choose the other role in step 3, or remove those permissions. People who are already connected can still sign in.', 'accesslobby-sso' ) );
		}
		if ( ! wp_next_scheduled( 'accesslobby_cleanup' ) ) {
			$rows[] = self::row( 'cleanup', 'warn', __( 'The hourly clean-up is not scheduled', 'accesslobby-sso' ), __( 'Deactivate and activate the plugin once to schedule it again.', 'accesslobby-sso' ) );
		}
		return $rows;
	}

	private function address(): array {
		if ( Security::local_fixture( site_url() ) ) {
			return self::row( 'https', 'pass', __( 'Local test site', 'accesslobby-sso' ) );
		}
		$secure = 'https' === wp_parse_url( site_url(), PHP_URL_SCHEME ) && 'https' === wp_parse_url( home_url(), PHP_URL_SCHEME );
		if ( ! $secure ) {
			return self::row( 'https', 'fail', __( 'This site’s address does not use HTTPS', 'accesslobby-sso' ), __( 'Turn on a certificate with your host, then change both addresses in Settings → General to https://.', 'accesslobby-sso' ) );
		}
		if ( ! is_ssl() ) {
			return self::row( 'https', 'fail', __( 'WordPress does not see that visitors use HTTPS', 'accesslobby-sso' ), __( 'This happens behind a proxy such as Cloudflare or a load balancer. Ask your host to pass HTTPS to PHP for requests from that proxy.', 'accesslobby-sso' ) );
		}
		return self::row( 'https', 'pass', __( 'The site uses HTTPS', 'accesslobby-sso' ) );
	}

	private function moved_login(): array {
		$path = (string) wp_parse_url( Config::route( 'callback' ), PHP_URL_PATH );
		if ( ! str_ends_with( $path, '/wp-login.php' ) ) {
			return self::row( 'login', 'fail', __( 'Another plugin moved the sign-in address', 'accesslobby-sso' ), __( 'AccessLobby needs the standard wp-login.php address. Turn off the “hide login” or “rename login” setting in your security plugin.', 'accesslobby-sso' ) );
		}
		return self::row( 'login', 'pass', __( 'The sign-in address is the standard one', 'accesslobby-sso' ) );
	}

	/** Discovery, API readiness, clock and session length. The first row decides whether the client is checked. */
	private function service( array $c ): array {
		try {
			$this->oidc->discovery( $c );
			$ready = $this->http->json( rtrim( $c['api'], '/' ) . '/health/ready' );
			if ( 'ready' !== ( $ready['status'] ?? null ) ) {
				throw new Failure( 'upstream_not_ready' );
			}
		} catch ( \Throwable $error ) {
			return array( self::row( 'service', 'fail', __( 'This site cannot reach AccessLobby', 'accesslobby-sso' ), __( 'Check the AccessLobby service chosen in step 2. If it is right, ask your host to allow outgoing HTTPS requests to the two addresses shown there.', 'accesslobby-sso' ) ) );
		}
		$rows = array( self::row( 'service', 'pass', __( 'This site can reach AccessLobby', 'accesslobby-sso' ) ) );
		$skew = $this->http->clock_difference( rtrim( $c['api'], '/' ) . '/health/ready' );
		if ( null !== $skew && abs( $skew ) > self::CLOCK_LIMIT ) {
			/* translators: %d: number of seconds. */
			$rows[] = self::row( 'clock', 'fail', sprintf( __( 'The server clock is wrong by %d seconds', 'accesslobby-sso' ), abs( $skew ) ), __( 'Sign-ins are refused when the clock is wrong. Ask your host to turn on automatic time (NTP).', 'accesslobby-sso' ) );
		} else {
			$rows[] = self::row( 'clock', 'pass', __( 'The server clock is right', 'accesslobby-sso' ) );
		}
		$following = $this->oidc->following_receipts( $c );
		$rows[]    = $following ?
			self::row( 'sessions', 'pass', __( 'People stay signed in for up to 12 hours, or until 2 hours without a visit', 'accesslobby-sso' ) ) :
			self::row( 'sessions', 'warn', __( 'People are signed out after about 15 minutes', 'accesslobby-sso' ), __( 'This AccessLobby service does not offer longer sessions yet. Nothing on this site needs changing; it switches over by itself.', 'accesslobby-sso' ) );
		return $rows;
	}

	private function client( array $c ): array {
		try {
			$answer = $this->oidc->recognizes_client( $c );
		} catch ( \Throwable $error ) {
			return self::row( 'client', 'warn', __( 'The client ID could not be checked', 'accesslobby-sso' ), __( 'AccessLobby gave an unexpected answer. Try again in a few minutes.', 'accesslobby-sso' ) );
		}
		return $answer ? self::row( 'client', 'pass', __( 'AccessLobby recognizes this site', 'accesslobby-sso' ) ) :
			self::row( 'client', 'fail', __( 'AccessLobby does not recognize this site yet', 'accesslobby-sso' ), __( 'Check that the client ID is right, that the addresses in step 1 are registered exactly as shown, and that the request is approved and active in AccessLobby.', 'accesslobby-sso' ) );
	}

	/** Loopback: our own signed-out page must answer, uncached. */
	private function sign_in_page(): array {
		$url    = Config::route( 'signed_out' );
		$cached = false;
		for ( $attempt = 0; $attempt < 2; $attempt++ ) {
			$response = $this->http->own_site( $url );
			if ( null === $response ) {
				return self::row( 'page', 'warn', __( 'This site cannot open its own pages, so two checks were skipped', 'accesslobby-sso' ), __( 'Some hosts block this. Test a real sign-in in a private window instead.', 'accesslobby-sso' ) );
			}
			if ( 200 !== wp_remote_retrieve_response_code( $response ) || '1' !== wp_remote_retrieve_header( $response, 'x-accesslobby-route' ) ) {
				return self::row( 'page', 'fail', __( 'The sign-in address does not answer as expected', 'accesslobby-sso' ), __( 'A security plugin, firewall or password on wp-login.php is in the way. Allow wp-login.php addresses whose action starts with al_.', 'accesslobby-sso' ) );
			}
			$cache  = strtolower( (string) wp_remote_retrieve_header( $response, 'cache-control' ) );
			$hits   = strtolower( wp_remote_retrieve_header( $response, 'cf-cache-status' ) . ' ' . wp_remote_retrieve_header( $response, 'x-cache' ) . ' ' . wp_remote_retrieve_header( $response, 'x-litespeed-cache' ) );
			$cached = $cached || ! str_contains( $cache, 'no-store' ) || str_contains( $hits, 'hit' );
		}
		return $cached ? self::row( 'page', 'fail', __( 'Sign-in pages are being cached', 'accesslobby-sso' ), __( 'Exclude wp-login.php and the AccessLobby REST address from your cache plugin, host cache and CDN.', 'accesslobby-sso' ) ) :
			self::row( 'page', 'pass', __( 'The sign-in address answers and is not cached', 'accesslobby-sso' ) );
	}

	/** Loopback: the address AccessLobby calls on shared sign-out. An empty notice must be refused by us. */
	private function sign_out_notice(): array {
		$response = $this->http->own_site( rest_url( 'accesslobby/v1/backchannel-logout' ), 'POST' );
		if ( null === $response ) {
			return self::row( 'notice', 'warn', __( 'The shared sign-out address could not be checked', 'accesslobby-sso' ), __( 'Test it with a real sign-out from all connected apps.', 'accesslobby-sso' ) );
		}
		$body = json_decode( wp_remote_retrieve_body( $response ), true );
		return 400 === wp_remote_retrieve_response_code( $response ) && is_array( $body ) && 'invalid_logout' === ( $body['error'] ?? '' ) ?
			self::row( 'notice', 'pass', __( 'AccessLobby can tell this site when someone signs out', 'accesslobby-sso' ) ) :
			self::row( 'notice', 'fail', __( 'AccessLobby cannot tell this site when someone signs out', 'accesslobby-sso' ), __( 'A plugin or firewall blocks the WordPress REST API for visitors. Allow POST requests to the “Sign-out notice address” in step 1. Until then, a shared sign-out reaches this site within about 30 seconds of the person’s next visit.', 'accesslobby-sso' ) );
	}

	/** Run the check, keep the result for the settings screen and Site Health, and return it. */
	public function store( array $c ): array {
		$result = array(
			'fingerprint' => Config::fingerprint( $c ),
			'time'        => time(),
			'rows'        => $this->run( $c ),
		);
		update_option( self::OPTION, $result, false );
		return $result;
	}

	/** Worst status of a stored result: pass, warn, fail, or none when it was never run or is out of date. */
	public static function summary( mixed $stored, array $c ): string {
		if ( ! is_array( $stored ) || ( $stored['fingerprint'] ?? '' ) !== Config::fingerprint( $c ) || ! is_array( $stored['rows'] ?? null ) ) {
			return 'none';
		}
		$statuses = array_column( $stored['rows'], 'status' );
		return in_array( 'fail', $statuses, true ) ? 'fail' : ( in_array( 'warn', $statuses, true ) ? 'warn' : 'pass' );
	}

	/** Tools → Site Health shows the last result; it never makes requests itself. */
	public static function register_site_health(): void {
		add_filter(
			'site_status_tests',
			static function ( array $tests ): array {
				$tests['direct']['accesslobby_sso'] = array(
					'label' => __( 'AccessLobby sign-in', 'accesslobby-sso' ),
					'test'  => array( self::class, 'site_health' ),
				);
				return $tests;
			}
		);
	}

	public static function site_health(): array {
		$c       = Config::get();
		$stored  = get_option( self::OPTION );
		$summary = self::summary( $stored, $c );
		$labels  = array(
			'pass' => __( 'AccessLobby sign-in passed its last check', 'accesslobby-sso' ),
			'warn' => __( 'AccessLobby sign-in works with notes', 'accesslobby-sso' ),
			'fail' => __( 'AccessLobby sign-in needs attention', 'accesslobby-sso' ),
			'none' => __( 'AccessLobby sign-in has not been checked with its current settings', 'accesslobby-sso' ),
		);
		$detail  = '';
		foreach ( 'none' === $summary ? array() : $stored['rows'] as $row ) {
			if ( 'pass' !== $row['status'] ) {
				$detail .= '<p><strong>' . esc_html( $row['label'] ) . '</strong><br>' . esc_html( $row['detail'] ) . '</p>';
			}
		}
		return array(
			'label'       => $labels[ $summary ],
			'status'      => 'pass' === $summary ? 'good' : ( 'fail' === $summary ? 'critical' : 'recommended' ),
			'badge'       => array(
				'label' => __( 'Security', 'accesslobby-sso' ),
				'color' => 'blue',
			),
			'description' => '' === $detail ? '<p>' . esc_html__( 'The check looks at HTTPS, the server clock, caching and the connection to AccessLobby.', 'accesslobby-sso' ) . '</p>' : $detail,
			'actions'     => '<p><a href="' . esc_url( admin_url( 'options-general.php?page=accesslobby-sso#accesslobby-check' ) ) . '">' . esc_html__( 'Open the AccessLobby check', 'accesslobby-sso' ) . '</a></p>',
			'test'        => 'accesslobby_sso',
		);
	}
}
