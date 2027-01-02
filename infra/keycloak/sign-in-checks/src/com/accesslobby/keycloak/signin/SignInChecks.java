package com.accesslobby.keycloak.signin;

import java.util.List;
import org.keycloak.authentication.AuthenticatorUtil;
import org.keycloak.authentication.RequiredActionContext;
import org.keycloak.models.RoleModel;
import org.keycloak.models.UserModel;
import org.keycloak.sessions.AuthenticationSessionModel;

/**
 * Rules shared by the two sign-in checks (SIC-001). Both run after a person has
 * signed in with their password and before AccessLobby lets them in, as required
 * actions, so the sign-in flow itself is unchanged.
 */
final class SignInChecks {
    /** Accounts with this realm role (the automatic sign-in checks) skip both checks. */
    static final String EXEMPT_ROLE = "accesslobby-sign-in-check";
    /** Credential types that count as a second step, as on the Security page (passkey alone does not). */
    static final List<String> SECOND_STEPS = List.of("otp", "webauthn", "recovery-authn-codes");

    private SignInChecks() {
    }

    /** A new sign-in with a password now, not an existing session, an app-started action or a passkey. */
    static boolean freshPasswordSignIn(RequiredActionContext context) {
        AuthenticationSessionModel session = context.getAuthenticationSession();
        if (session.getAuthNote("SSO_AUTH") != null || session.getClientNote("kc_action") != null) {
            return false;
        }
        List<String> used = AuthenticatorUtil.getAuthnCredentials(session);
        return used.contains("password") && !used.contains("webauthn-passwordless");
    }

    static boolean hasSecondStep(UserModel user) {
        return SECOND_STEPS.stream().anyMatch(type -> user.credentialManager().isConfiguredFor(type));
    }

    static boolean exempt(RequiredActionContext context) {
        RoleModel role = context.getRealm().getRole(EXEMPT_ROLE);
        return role != null && context.getUser().hasRole(role);
    }

    /**
     * The sign-in server evaluates triggers again after every required action, so a check
     * decides once per sign-in: later calls return false. Without this the count rose by
     * three per sign-in and the email code was asked for again after it was entered.
     */
    static boolean firstEvaluation(RequiredActionContext context, String check) {
        AuthenticationSessionModel session = context.getAuthenticationSession();
        String note = "accesslobby.evaluated." + check;
        if (session.getAuthNote(note) != null) {
            return false;
        }
        session.setAuthNote(note, "1");
        return true;
    }

    /** Checks apply only to a fresh password sign-in by someone who has no second step and is not exempt. */
    static boolean applies(RequiredActionContext context) {
        return freshPasswordSignIn(context) && !hasSecondStep(context.getUser()) && !exempt(context);
    }
}
