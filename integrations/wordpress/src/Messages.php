<?php
namespace AccessLobby\WordPress;

/** Plain wording for the fixed failure classes. The code itself stays available for support. */
final class Messages {
	/** What a visitor sees when a sign-in or sign-out request stops. */
	public static function visitor( string $code ): string {
		switch ( $code ) {
			case 'account_link_required':
				if ( 'enforced' === Config::get()['mode'] ) {
					return __( 'This site already has an account with your email address, and it is not connected to your AccessLobby account. Contact the site administrator.', 'accesslobby-sso' );
				}
				return __( 'This site already has an account that needs to be connected first. Sign in to that account with your site password, open your profile or account page and choose Connect AccessLobby. If you cannot, contact the site administrator.', 'accesslobby-sso' );
			case 'verified_email_required':
				return __( 'Your AccessLobby email address is not verified yet. Open your AccessLobby account, choose Verify email and follow the link in the email. Then sign in here again.', 'accesslobby-sso' );
			case 'jit_disabled':
			case 'unsafe_default_role':
				return __( 'This site is not creating new accounts right now. Contact the site administrator to get an account.', 'accesslobby-sso' );
			case 'application_entry_denied':
			case 'application_unavailable':
			case 'invalid_peer_session':
				return __( 'Your AccessLobby account does not have entry to this site yet. Contact the site administrator to ask for it.', 'accesslobby-sso' );
			case 'application_signup_closed':
				return __( 'This site is not accepting new members right now. People who already joined can still sign in.', 'accesslobby-sso' );
			case 'identity_suspended':
				return __( 'Your AccessLobby account is not active. Open AccessLobby to see what to do next.', 'accesslobby-sso' );
			case 'session_ended':
			case 'ended_issuer_session':
				return __( 'Your AccessLobby sign-in on this device has ended. Sign in with your password to continue.', 'accesslobby-sso' );
			case 'sign_in_cancelled':
				return __( 'The sign-in was cancelled, so nothing changed. You can try again.', 'accesslobby-sso' );
			case 'invalid_state':
			case 'invalid_browser_binding':
			case 'expired_or_replayed_flow':
			case 'authentication_expired':
			case 'invalid_logout_state':
				return __( 'This sign-in took too long or was opened in another browser. Start again from this page. If it keeps happening, allow cookies for this site.', 'accesslobby-sso' );
			case 'request_budget_exceeded':
			case 'session_receipt_limit':
				return __( 'There were too many sign-in attempts. Wait a minute, then try again.', 'accesslobby-sso' );
			case 'upstream_unavailable_or_denied':
			case 'upstream_invalid_response':
			case 'shared_logout_marker_unavailable':
				return __( 'AccessLobby cannot be reached right now, so nothing changed. Wait a few minutes, then try again.', 'accesslobby-sso' );
			case 'invalid_local_proof':
			case 'local_session_changed':
				return __( 'Your sign-in on this site changed while you were at AccessLobby, so nothing was connected. Sign in here again, then start again from your profile or account page.', 'accesslobby-sso' );
			case 'fresh_authentication_required':
				return __( 'Connecting an account needs your AccessLobby password, even if you are already signed in. Start again and type it when asked.', 'accesslobby-sso' );
			case 'host_recovery_required':
				return __( 'This site accepts only AccessLobby sign-in, so this connection can be removed only by the site host.', 'accesslobby-sso' );
			case 'administrator_required':
				return __( 'Only a site administrator can remove this connection.', 'accesslobby-sso' );
			case 'account_link_conflict':
				return __( 'This AccessLobby account or this site account is already connected to another one. Nothing was changed. Contact the site administrator.', 'accesslobby-sso' );
			case 'invalid_configuration':
			case 'https_required':
			case 'invalid_url':
			case 'multisite_not_supported':
			case 'invalid_discovery':
			case 'untrusted_discovery_endpoint':
				return __( 'Sign-in with AccessLobby is not set up correctly on this site. Contact the site administrator.', 'accesslobby-sso' );
		}
		return __( 'AccessLobby could not complete this request. No new sign-in was established. Try again or contact the site administrator.', 'accesslobby-sso' );
	}

	/** Typing the password again gives a new sign-in, or lets the person choose another account. */
	public static function offers_password( string $code ): bool {
		return in_array( $code, array( 'session_ended', 'ended_issuer_session', 'application_entry_denied', 'invalid_peer_session', 'account_link_required', 'verified_email_required', 'application_signup_closed', 'account_link_conflict', 'account_link_missing' ), true );
	}

	/** Why the settings screen did not remove a link. */
	public static function link_removal( string $code ): string {
		switch ( $code ) {
			case 'account_link_missing':
				return __( 'It was already gone.', 'accesslobby-sso' );
			case 'host_recovery_required':
				return __( 'You cannot remove your own link while the site accepts only AccessLobby sign-in, because you could not sign in again.', 'accesslobby-sso' );
			case 'post_required':
				return __( 'Use the Remove link button.', 'accesslobby-sso' );
			case 'retry_concurrent_operation':
				return __( 'Another change was running. Try again.', 'accesslobby-sso' );
		}
		return __( 'The database did not accept the change. Try again.', 'accesslobby-sso' );
	}

	/** Why the settings screen refused a change. */
	public static function settings( string $code ): string {
		switch ( $code ) {
			case 'invalid_url':
			case 'https_required':
				return __( 'The AccessLobby addresses and this site’s own address must start with https://. Check Settings → General for the site address.', 'accesslobby-sso' );
			case 'invalid_configuration':
				return __( 'Enter the client ID exactly as AccessLobby shows it: lowercase letters, numbers, hyphens and underscores.', 'accesslobby-sso' );
			case 'multisite_not_supported':
				return __( 'WordPress Multisite is not supported.', 'accesslobby-sso' );
			case 'invalid_login_pages':
				return __( 'Choose published pages only as sign-in pages.', 'accesslobby-sso' );
			case 'unsafe_default_role':
				return __( 'New accounts cannot use the chosen role, because a plugin gave that role extra permissions. Choose the other role or turn new accounts off.', 'accesslobby-sso' );
			case 'linked_configuration_requires_host_migration':
				return __( 'People are already connected on this site, so its AccessLobby service and client ID cannot be changed here.', 'accesslobby-sso' );
			case 'migration_readiness_gate_not_met':
				return __( 'AccessLobby only is not ready yet. Complete every item in the list under “Before you choose AccessLobby only”.', 'accesslobby-sso' );
		}
		return $code;
	}
}
