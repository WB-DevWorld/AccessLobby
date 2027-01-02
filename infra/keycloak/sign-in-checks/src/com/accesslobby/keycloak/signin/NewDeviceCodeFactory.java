package com.accesslobby.keycloak.signin;

import org.keycloak.Config;
import org.keycloak.authentication.RequiredActionFactory;
import org.keycloak.authentication.RequiredActionProvider;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakSessionFactory;

public class NewDeviceCodeFactory implements RequiredActionFactory {
    private static final NewDeviceCode INSTANCE = new NewDeviceCode();

    @Override
    public String getDisplayText() {
        return "AccessLobby: email code on a new browser";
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
        return NewDeviceCode.ID;
    }
}
