package com.accesslobby.keycloak.signin;

import jakarta.ws.rs.core.MultivaluedMap;
import org.keycloak.authentication.RequiredActionContext;
import org.keycloak.authentication.RequiredActionProvider;
import org.keycloak.models.UserModel;

/**
 * Makes a second step compulsory once an account is 90 days into the rule or has
 * signed in 200 times with a password, whichever comes first (SIC-001). The clock
 * and the count start at the first sign-in after this check is switched on, never
 * earlier, so nobody is caught by sign-ins from before. The person chooses an
 * authenticator app or a security key; the engine's own set-up page follows.
 */
public class SecondStepRequired implements RequiredActionProvider {
    static final String ID = "accesslobby-second-step-required";
    static final String SINCE = "accesslobby.second_step_since";
    static final String COUNT = "accesslobby.password_sign_ins";
    static final long DAYS = 90;
    static final long SIGN_INS = 200;
    private static final long DAY_MS = 24L * 60 * 60 * 1000;

    @Override
    public void evaluateTriggers(RequiredActionContext context) {
        if (!SignInChecks.firstEvaluation(context, ID) || !SignInChecks.applies(context)) {
            return;
        }
        UserModel user = context.getUser();
        long now = System.currentTimeMillis();
        long since = number(user.getFirstAttribute(SINCE), now);
        long count = number(user.getFirstAttribute(COUNT), 0) + 1;
        if (user.getFirstAttribute(SINCE) == null) {
            user.setSingleAttribute(SINCE, Long.toString(since));
        }
        user.setSingleAttribute(COUNT, Long.toString(count));
        if (due(since, count, now)) {
            context.getAuthenticationSession().addRequiredAction(ID);
        }
    }

    static boolean due(long since, long count, long now) {
        return count >= SIGN_INS || now - since >= DAYS * DAY_MS;
    }

    private static long number(String value, long fallback) {
        try {
            long parsed = value == null ? fallback : Long.parseLong(value);
            return parsed < 0 ? fallback : parsed;
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    @Override
    public void requiredActionChallenge(RequiredActionContext context) {
        if (SignInChecks.hasSecondStep(context.getUser())) {
            context.success();
            return;
        }
        context.challenge(context.form().createForm("accesslobby-second-step-required.ftl"));
    }

    @Override
    public void processAction(RequiredActionContext context) {
        MultivaluedMap<String, String> form = context.getHttpRequest().getDecodedFormParameters();
        String choice = form.getFirst("method");
        String next = "key".equals(choice) ? "webauthn-register" : "app".equals(choice) ? "CONFIGURE_TOTP" : null;
        if (next == null) {
            requiredActionChallenge(context);
            return;
        }
        context.getAuthenticationSession().addRequiredAction(next);
        context.getEvent().detail("second_step_method", next);
        context.success();
    }

    @Override
    public void close() {
    }
}
