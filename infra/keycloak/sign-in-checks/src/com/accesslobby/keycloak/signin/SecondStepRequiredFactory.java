package com.accesslobby.keycloak.signin;

import org.keycloak.Config;
import org.keycloak.authentication.RequiredActionFactory;
import org.keycloak.authentication.RequiredActionProvider;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakSessionFactory;

public class SecondStepRequiredFactory implements RequiredActionFactory {
    private static final SecondStepRequired INSTANCE = new SecondStepRequired();

    @Override
    public String getDisplayText() {
        return "AccessLobby: second step required after 90 days or 200 sign-ins";
    }

    @Override
    public RequiredActionProvider create(KeycloakSession session) {
        return INSTANCE;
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
        return SecondStepRequired.ID;
    }
}
