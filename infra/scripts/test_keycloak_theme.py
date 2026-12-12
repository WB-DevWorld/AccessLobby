import json
import hashlib
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
THEME = ROOT / "infra/keycloak/themes/accesslobby/login"


class KeycloakThemeTests(unittest.TestCase):
    def test_realm_selects_accesslobby_theme(self) -> None:
        realm = json.loads((ROOT / "infra/keycloak/realm.template.json").read_text())
        self.assertEqual(realm["displayName"], "AccessLobby")
        self.assertEqual(realm["displayNameHtml"], "AccessLobby")
        self.assertEqual(realm["loginTheme"], "accesslobby")

    def test_theme_has_supported_parent_and_assets(self) -> None:
        properties = (THEME / "theme.properties").read_text()
        self.assertIn("parent=keycloak.v2", properties)
        self.assertIn("css/accesslobby.css", properties)
        self.assertTrue((THEME / "resources/img/accesslobby-mark.svg").is_file())
        self.assertTrue((THEME / "resources/img/favicon.svg").is_file())

    def test_user_facing_messages_do_not_expose_realm_name(self) -> None:
        messages = (THEME / "messages/messages_en.properties").read_text()
        for expected in (
            "loginAccountTitle=Sign in to AccessLobby",
            "registerTitle=Create your AccessLobby account",
            "logoutConfirmTitle=Sign out of AccessLobby",
            "doLogout=Sign out",
            "invalidParameterMessage=This sign-in request is not valid. Return to the app and try again.",
        ):
            self.assertIn(expected, messages)
        self.assertNotIn("ACCESSLOBBY-FIRST-PARTY", messages.upper())

    def test_css_has_mobile_focus_and_dark_mode_guards(self) -> None:
        css = (THEME / "resources/css/accesslobby.css").read_text()
        self.assertIn("@media (max-width: 480px)", css)
        self.assertIn(":focus-visible", css)
        self.assertIn("prefers-color-scheme: dark", css)
        self.assertIn("prefers-reduced-motion: reduce", css)

    def test_custom_iam_image_is_pinned_official_optimized_build_with_theme(self) -> None:
        dockerfile = (ROOT / "infra/keycloak/Dockerfile").read_text()
        stages = [line.split()[1] for line in dockerfile.splitlines() if line.startswith("FROM ")]
        self.assertEqual(len(stages), 2)
        self.assertEqual(stages[0], stages[1])
        self.assertRegex(stages[0], r"^quay\.io/keycloak/keycloak:26\.8\.2(-[0-9]+)?@sha256:[0-9a-f]{64}$")
        self.assertIn(" AS builder\n", dockerfile)
        self.assertIn("COPY --chown=1000:0 infra/keycloak/themes/accesslobby /opt/keycloak/themes/accesslobby", dockerfile)
        self.assertIn("RUN /opt/keycloak/bin/kc.sh build", dockerfile)
        self.assertIn("COPY --from=builder --chown=1000:0 /opt/keycloak/ /opt/keycloak/", dockerfile)
        self.assertIn('ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]', dockerfile)
        self.assertLess(dockerfile.index("KC_DB=postgres"), dockerfile.index("RUN /opt/keycloak/bin/kc.sh build"))
        self.assertEqual(dockerfile.count("KC_DB=postgres"), 1, "KC_DB stays a runtime setting in the final stage")
        self.assertNotIn("source_build_inputs", dockerfile)

    def test_retained_owned_source_build_is_archived_not_default(self) -> None:
        owned = (ROOT / "infra/keycloak/source-build/owned-iam.Dockerfile").read_text()
        pins = json.loads((ROOT / "infra/keycloak/source-build/pins.json").read_text())
        self.assertTrue(owned.startswith("# RETAINED / ARCHIVED"))
        self.assertEqual(pins["upstreamVersion"], "26.8.2")
        self.assertEqual(pins["derivativeVersion"], "26.8.2-accesslobby.guava1")
        self.assertIn("FROM " + pins["builder"]["image"] + " AS keycloak_source_build", owned)
        self.assertIn('org.opencontainers.image.version="26.8.2-accesslobby.guava1"', owned)
        overlay = (ROOT / "infra/compose.iam-build.yaml").read_text()
        self.assertIn("dockerfile: infra/keycloak/source-build/owned-iam.Dockerfile", overlay)

    def test_reconciliation_preserves_theme_selection(self) -> None:
        script = (ROOT / "infra/keycloak/reconcile-realm.sh").read_text()
        for token in ("IAM_LOGIN_THEME", "IAM_DISPLAY_NAME", "loginTheme", "displayName"):
            self.assertIn(token, script)

    def test_native_recovery_messages_are_neutral_and_give_safe_restart_paths(self) -> None:
        values = dict(line.split("=", 1) for line in
                      (THEME / "messages/messages_en.properties").read_text().splitlines()
                      if line and not line.startswith("#"))
        self.assertEqual(values["emailForgotTitle"], "Reset your password")
        self.assertEqual(values["emailVerifyTitle"], "Verify your email")
        self.assertIn("If this account can receive email", values["emailSentMessage"])
        self.assertNotIn("{0}", values["emailSentMessage"])
        self.assertIn("latest verification email", values["emailVerifyInstruction3"])
        for key in ("expiredActionMessage", "expiredActionTokenNoSessionMessage",
                    "expiredActionTokenSessionExistsMessage", "invalidCodeMessage"):
            self.assertIn("sign-in again", values[key])
        self.assertIn("Return to your app", values["accountPasswordUpdatedMessage"])

    def test_optional_sign_in_method_pages_use_accesslobby_words(self) -> None:
        values = dict(line.split("=", 1) for line in
                      (THEME / "messages/messages_en.properties").read_text().splitlines()
                      if line and not line.startswith("#"))
        expected = {
            "loginTotpTitle": "Set up an authenticator app",
            "webauthn-registration-title": "Add a passkey",
            "recovery-code-config-header": "Save your recovery codes",
            "deleteCredentialTitle": "Remove {0}?",
            "webauthn-doAuthenticate": "Sign in with a passkey",
            "passkey-doAuthenticate": "Sign in with a passkey",
            "otp-display-name": "Authenticator app",
        }
        for key, value in expected.items():
            self.assertEqual(values[key], value, key)
        self.assertIn("optional", values["loginTotpIntro"])
        for key, value in values.items():
            # MessageFormat: a lone apostrophe would swallow a {0} placeholder.
            self.assertNotIn("'", value, key)
            self.assertTrue(value.isascii(), key)

    def test_sign_in_method_pages_have_layout_guards(self) -> None:
        css = (THEME / "resources/css/accesslobby.css").read_text()
        for selector in ("#kc-totp-secret-qr-code", "#kc-totp-secret-key", "#kc-recovery-codes-list", "#authenticateWebAuthnButton"):
            self.assertIn(selector, css)

    def test_registration_override_only_gates_validators_with_the_native_password_field_condition(self) -> None:
        # Pin the complete upstream template, not a hand-written replacement
        # form. Reversing this one conditional must recover its exact bytes.
        # Native browser CI separately proves absent-password registration has
        # no JS error and the required native password action still completes.
        template = (THEME / "register.ftl").read_text()
        notice, body = template.split("-->\n", 1)
        self.assertIn("Keycloak26.8.2", notice)
        self.assertIn("SPDX-License-Identifier: Apache-2.0", notice)
        self.assertIn("https://github.com/keycloak/keycloak/blob/26.8.2/", notice)
        guarded = ('        <#if passwordRequired??>\n'
                   '            <@validator.templates/>\n'
                   '            <@validator.script field="password"/>\n'
                   '        </#if>')
        native = ('        <@validator.templates/>\n'
                  '        <@validator.script field="password"/>')
        self.assertEqual(body.count(guarded), 1)
        self.assertIn('<#if passwordRequired?? && (attribute.name == \'username\' || '
                      '(attribute.name == \'email\' && realm.registrationEmailAsUsername))>', body)
        restored = body.replace(guarded, native)
        self.assertEqual(hashlib.sha256(restored.encode()).hexdigest(),
                         "75661cb29cd3139aa7b8bcfed5bad9192cb3a2f4788f88c98777f0888725dc24")


if __name__ == "__main__":
    unittest.main()
