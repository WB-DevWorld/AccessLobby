package com.accesslobby.keycloak;

import org.keycloak.Config;
import org.keycloak.cookie.CookieProvider;
import org.keycloak.cookie.CookieProviderFactory;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakSessionFactory;

public class SecureNameCookieProviderFactory implements CookieProviderFactory {

    @Override
    public CookieProvider create(KeycloakSession session) {
        return new SecureNameCookieProvider(session);
    }

    @Override
    public void init(Config.Scope config) {
    }

    @Override
    public void postInit(KeycloakSessionFactory factory) {
    }

    @Override
    public void close() {
    }

    @Override
    public String getId() {
        return "secure-names";
    }
}
