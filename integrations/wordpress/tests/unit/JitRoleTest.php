<?php
use AccessLobby\WordPress\Config;
use AccessLobby\WordPress\Failure;
use PHPUnit\Framework\TestCase;

if ( ! function_exists( 'is_multisite' ) ) {
	function is_multisite() { return false; }
}
if ( ! function_exists( 'get_role' ) ) {
	function get_role( $name ) {
		$caps = $GLOBALS['alwp_role_caps'][ $name ] ?? null;
		return null === $caps ? null : (object) array( 'capabilities' => $caps );
	}
}

/** A plugin that adds a capability to subscriber/customer must break only JIT sign-up, never every SSO start. */
final class JitRoleTest extends TestCase {
	private function config( bool $jit ): array {
		return array(
			'issuer' => 'https://iam.example.test/realms/test', 'api' => 'https://api.example.test',
			'client_id' => 'example-wp', 'mode' => 'hybrid', 'jit' => $jit, 'default_role' => 'subscriber', 'login_pages' => array(),
		);
	}

	protected function setUp(): void {
		// A third-party plugin granted shop management to every subscriber.
		$GLOBALS['alwp_role_caps'] = array( 'subscriber' => array( 'read' => true, 'manage_woocommerce' => true ) );
	}

	protected function tearDown(): void {
		unset( $GLOBALS['alwp_role_caps'] );
	}

	public function testSsoValidationIgnoresTheJitRoleEvenWhenJitIsOn(): void {
		Config::validate( $this->config( false ) );
		Config::validate( $this->config( true ) );
		$this->addToAssertionCount( 2 );
	}

	public function testTheJitPathStillRefusesAnUnsafeRole(): void {
		$this->expectException( Failure::class );
		$this->expectExceptionMessage( 'unsafe_default_role' );
		Config::safe_role( 'subscriber' );
	}

	public function testSavingSettingsChecksTheRoleOnlyWhenJitIsOn(): void {
		Config::validate_settings( $this->config( false ) );
		$this->assertFalse( Config::jit_role_unsafe( $this->config( false ) ) );
		$this->assertTrue( Config::jit_role_unsafe( $this->config( true ) ) );
		$this->expectExceptionMessage( 'unsafe_default_role' );
		Config::validate_settings( $this->config( true ) );
	}

	public function testSafeRoleIsAcceptedEverywhere(): void {
		$GLOBALS['alwp_role_caps'] = array( 'subscriber' => array( 'read' => true, 'level_0' => true, 'wfls_show_login_security' => true, 'wf2fa_activate_2fa_self' => true, 'wfls_manage_passkey_self' => true ) );
		Config::validate_settings( $this->config( true ) );
		$this->assertFalse( Config::jit_role_unsafe( $this->config( true ) ) );
	}

	public function testManagingOtherPeoplesPasskeysStaysUnsafe(): void {
		$GLOBALS['alwp_role_caps'] = array( 'subscriber' => array( 'read' => true, 'wfls_manage_passkey_others' => true ) );
		$this->assertTrue( Config::jit_role_unsafe( $this->config( true ) ) );
	}

	public function testEndpointValidationStillFailsClosed(): void {
		$config           = $this->config( false );
		$config['issuer'] = 'http://iam.example.test/realms/test';
		$this->expectExceptionMessage( 'https_required' );
		Config::validate( $config );
	}
}
