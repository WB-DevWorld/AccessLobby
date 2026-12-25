package com.accesslobby.keycloak;

import java.util.Map;

import jakarta.ws.rs.core.Cookie;
import jakarta.ws.rs.core.NewCookie;

import org.keycloak.cookie.CookieMaxAge;
import org.keycloak.cookie.CookiePath;
import org.keycloak.cookie.CookieProvider;
import org.keycloak.cookie.CookieType;
import org.keycloak.models.KeycloakSession;
import org.keycloak.services.resources.RealmsResource;
import org.keycloak.utils.SecureContextResolver;

/**
 * Keycloak's own cookies under a name that starts with "__Secure-". Browsers accept such a cookie
 * only over HTTPS and with the Secure flag. Keycloak has no setting for its cookie names.
 * Everything else follows Keycloak's DefaultCookieProvider: compare the two at every upgrade.
 * Cookies with the old names are not read. They are removed when a browser still sends them.
 */
public class SecureNameCookieProvider implements CookieProvider {

    static final String PREFIX = "__Secure-";
    private static final CookieType[] RENAMED = { CookieType.AUTH_DETACHED, CookieType.AUTH_RESTART,
            CookieType.AUTH_SESSION_ID_HASH, CookieType.AUTH_SESSION_ID, CookieType.IDENTITY, CookieType.LOCALE,
            CookieType.LOGIN_HINT, CookieType.SESSION };

    private final KeycloakSession session;
    private final boolean secure;
    private final Map<String, Cookie> cookies;

    public SecureNameCookieProvider(KeycloakSession session) {
        this.session = session;
        this.cookies = session.getContext().getRequestHeaders().getCookies();
        this.secure = SecureContextResolver.isSecureContext(session);
        for (CookieType type : CookieType.OLD_UNUSED_COOKIES) remove(type, type.getName());
        if (secure) for (CookieType type : RENAMED) remove(type, type.getName());
    }

    @Override
    public void set(CookieType type, String value) {
        if (type.getDefaultMaxAge() == null) throw new IllegalArgumentException(type + " has no default max-age");
        set(type, value, type.getDefaultMaxAge());
    }

    @Override
    public void set(CookieType type, String value, int maxAge) {
        NewCookie.SameSite sameSite = type.getScope().getSameSite();
        if (NewCookie.SameSite.NONE.equals(sameSite) && !secure) sameSite = NewCookie.SameSite.LAX;
        session.getContext().getHttpResponse().setCookieIfAbsent(new NewCookie.Builder(name(type)).version(1)
                .value(value).path(path(type)).maxAge(maxAge).secure(secure)
                .httpOnly(type.getScope().isHttpOnly()).sameSite(sameSite).build());
    }

    @Override
    public String get(CookieType type) {
        Cookie cookie = cookies.get(name(type));
        return cookie != null ? cookie.getValue() : null;
    }

    @Override
    public void expire(CookieType type) {
        remove(type, name(type));
    }

    private void remove(CookieType type, String name) {
        if (!cookies.containsKey(name)) return;
        // Browsers ignore a change to a "__Secure-" cookie that lacks the Secure flag.
        session.getContext().getHttpResponse().setCookieIfAbsent(new NewCookie.Builder(name).version(1)
                .path(path(type)).maxAge(CookieMaxAge.EXPIRED).secure(secure).build());
    }

    private String name(CookieType type) {
        return secure ? PREFIX + type.getName() : type.getName();
    }

    private String path(CookieType type) {
        var context = session.getContext();
        if (type.getPath() == CookiePath.REQUEST) return context.getUri().getRequestUri().getRawPath();
        return RealmsResource.realmBaseUrl(context.getUri()).path("/").build(context.getRealm().getName()).getRawPath();
    }

    @Override
    public void close() {
    }
}
