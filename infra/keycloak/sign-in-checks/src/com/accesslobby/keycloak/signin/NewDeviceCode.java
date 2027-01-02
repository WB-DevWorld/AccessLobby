package com.accesslobby.keycloak.signin;

import jakarta.ws.rs.core.Cookie;
import jakarta.ws.rs.core.MultivaluedMap;
import jakarta.ws.rs.core.NewCookie;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import org.keycloak.authentication.RequiredActionContext;
import org.keycloak.authentication.RequiredActionProvider;
import org.keycloak.email.EmailException;
import org.keycloak.email.EmailTemplateProvider;
import org.keycloak.events.Errors;
import org.keycloak.models.UserModel;
import org.keycloak.sessions.AuthenticationSessionModel;

/**
 * Asks for a code sent by email when someone without a second step signs in with
 * their password on a browser AccessLobby has not seen for that account (SIC-001).
 * It is an extra check, not two-step sign-in: apps still see amr ["pwd"].
 *
 * The browser keeps a random identifier in a cookie; the account keeps only a hash
 * of it, for its 20 most recent browsers. If the email cannot be sent (no verified
 * address, or mail fails), sign-in continues as before: a mail fault must never
 * lock everyone out. The person can ask for a new code; five wrong codes end the
 * attempt, and each wrong code counts towards the engine's brute-force limit.
 */
public class NewDeviceCode implements RequiredActionProvider {
    static final String ID = "accesslobby-new-device-code";
    static final String DEVICES = "accesslobby.known_browsers";
    static final String COOKIE = "__Secure-AL_BROWSER";
    static final int KEEP = 20;
    static final long CODE_SECONDS = 15 * 60;
    static final long RESEND_SECONDS = 30;
    static final int MAX_TRIES = 5;
    static final int MAX_SENDS = 5;
    private static final String NOTE_HASH = "al.device.code";
    private static final String NOTE_EXPIRES = "al.device.expires";
    private static final String NOTE_SENT = "al.device.sent";
    private static final String NOTE_SENDS = "al.device.sends";
    private static final String NOTE_TRIES = "al.device.tries";
    private static final SecureRandom RANDOM = new SecureRandom();

    @Override
    public void evaluateTriggers(RequiredActionContext context) {
        if (!SignInChecks.firstEvaluation(context, ID) || !SignInChecks.applies(context)) {
            return;
        }
        UserModel user = context.getUser();
        if (user.getEmail() == null || !user.isEmailVerified()) {
            return;
        }
        String browser = browser(context);
        if (browser != null && known(user).contains(hash(browser))) {
            return;
        }
        context.getAuthenticationSession().addRequiredAction(ID);
    }

    @Override
    public void requiredActionChallenge(RequiredActionContext context) {
        AuthenticationSessionModel session = context.getAuthenticationSession();
        // Send by itself only the first time: a reload after "too many tries" must not
        // bring a fresh code (and a fresh guess) outside the limit of 5 sends.
        if (session.getAuthNote(NOTE_SENDS) == null && !send(context)) {
            context.success();
            return;
        }
        context.challenge(form(context, null));
    }

    @Override
    public void processAction(RequiredActionContext context) {
        AuthenticationSessionModel session = context.getAuthenticationSession();
        MultivaluedMap<String, String> form = context.getHttpRequest().getDecodedFormParameters();
        if (form.containsKey("resend")) {
            long sent = Long.parseLong(session.getAuthNote(NOTE_SENT) == null ? "0" : session.getAuthNote(NOTE_SENT));
            int sends = Integer.parseInt(session.getAuthNote(NOTE_SENDS) == null ? "0" : session.getAuthNote(NOTE_SENDS));
            if (sends >= MAX_SENDS) {
                context.challenge(form(context, "accesslobbyDeviceCodeTooManySends"));
            } else if (now() - sent < RESEND_SECONDS) {
                context.challenge(form(context, "accesslobbyDeviceCodeWait"));
            } else if (!send(context)) {
                context.success();
            } else {
                context.challenge(form(context, "accesslobbyDeviceCodeResent"));
            }
            return;
        }
        String code = form.getFirst("code") == null ? "" : form.getFirst("code").replaceAll("[\\s-]", "");
        String expected = session.getAuthNote(NOTE_HASH);
        long expires = Long.parseLong(session.getAuthNote(NOTE_EXPIRES) == null ? "0" : session.getAuthNote(NOTE_EXPIRES));
        if (expected == null || now() > expires) {
            context.challenge(form(context, "accesslobbyDeviceCodeExpired"));
            return;
        }
        if (!MessageDigest.isEqual(hash(code).getBytes(StandardCharsets.US_ASCII), expected.getBytes(StandardCharsets.US_ASCII))) {
            int tries = Integer.parseInt(session.getAuthNote(NOTE_TRIES) == null ? "0" : session.getAuthNote(NOTE_TRIES)) + 1;
            session.setAuthNote(NOTE_TRIES, Integer.toString(tries));
            context.getEvent().user(context.getUser()).error(Errors.INVALID_CODE);
            if (tries >= MAX_TRIES) {
                session.removeAuthNote(NOTE_HASH);
                context.challenge(form(context, "accesslobbyDeviceCodeTooMany"));
            } else {
                context.challenge(form(context, "accesslobbyDeviceCodeWrong"));
            }
            return;
        }
        remember(context);
        session.removeAuthNote(NOTE_HASH);
        context.success();
    }

    private jakarta.ws.rs.core.Response form(RequiredActionContext context, String error) {
        var provider = context.form().setAttribute("deviceCodeEmail", masked(context.getUser().getEmail()));
        if ("accesslobbyDeviceCodeResent".equals(error)) {
            provider.setInfo(error);
        } else if (error != null) {
            provider.setError(error);
        }
        return provider.createForm("accesslobby-new-device-code.ftl");
    }


    /** Sends a new code. False when it cannot be sent: the caller then lets the sign-in continue. */
    private boolean send(RequiredActionContext context) {
        AuthenticationSessionModel session = context.getAuthenticationSession();
        String code = String.format("%06d", RANDOM.nextInt(1_000_000));
        Map<String, Object> attributes = new HashMap<>();
        attributes.put("code", code);
        attributes.put("minutes", CODE_SECONDS / 60);
        try {
            context.getSession().getProvider(EmailTemplateProvider.class)
                .setRealm(context.getRealm()).setUser(context.getUser()).setAuthenticationSession(session)
                .send("accesslobbyDeviceCodeSubject", List.of(), "accesslobby-new-device-code.ftl", attributes);
        } catch (EmailException | RuntimeException e) {
            context.getEvent().clone().user(context.getUser()).detail("check", ID).error(Errors.EMAIL_SEND_FAILED);
            return false;
        }
        int sends = Integer.parseInt(session.getAuthNote(NOTE_SENDS) == null ? "0" : session.getAuthNote(NOTE_SENDS)) + 1;
        session.setAuthNote(NOTE_HASH, hash(code));
        session.setAuthNote(NOTE_EXPIRES, Long.toString(now() + CODE_SECONDS));
        session.setAuthNote(NOTE_SENT, Long.toString(now()));
        session.setAuthNote(NOTE_SENDS, Integer.toString(sends));
        session.removeAuthNote(NOTE_TRIES); // 5 tries per code, so at most 25 per sign-in
        session.setAuthNote(NOTE_TRIES, "0");
        return true;
    }

    private void remember(RequiredActionContext context) {
        String browser = browser(context);
        if (browser == null) {
            byte[] bytes = new byte[32];
            RANDOM.nextBytes(bytes);
            browser = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        }
        String path = context.getUriInfo().getBaseUri().getRawPath();
        path = (path.endsWith("/") ? path : path + "/") + "realms/" + context.getRealm().getName() + "/";
        context.getSession().getContext().getHttpResponse().setCookieIfAbsent(new NewCookie.Builder(COOKIE)
            .value(browser).path(path).maxAge(400 * 24 * 60 * 60).secure(true).httpOnly(true)
            .sameSite(NewCookie.SameSite.LAX).build());
        List<String> list = new ArrayList<>(known(context.getUser()));
        String hashed = hash(browser);
        list.remove(hashed);
        list.add(hashed);
        while (list.size() > KEEP) {
            list.remove(0);
        }
        context.getUser().setAttribute(DEVICES, list);
    }

    private static List<String> known(UserModel user) {
        return user.getAttributeStream(DEVICES).collect(Collectors.toList());
    }

    private static String browser(RequiredActionContext context) {
        Cookie cookie = context.getHttpRequest().getHttpHeaders().getCookies().get(COOKIE);
        String value = cookie == null ? null : cookie.getValue();
        return value != null && value.matches("[A-Za-z0-9_-]{43}") ? value : null;
    }

    static String hash(String value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    /** "j***@example.com": enough to know which mailbox, without showing the address on the page. */
    static String masked(String email) {
        if (email == null) {
            return "";
        }
        int at = email.indexOf('@');
        return at <= 0 ? "***" : email.charAt(0) + "***" + email.substring(at);
    }

    private static long now() {
        return System.currentTimeMillis() / 1000;
    }

    @Override
    public void close() {
    }
}
