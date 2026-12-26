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
        self.assertEqual(realm["emailTheme"], "accesslobby")

    def test_theme_has_supported_parent_and_assets(self) -> None:
        properties = (THEME / "theme.properties").read_text()
        self.assertIn("parent=keycloak.v2", properties)
        self.assertIn("css/accesslobby.css", properties)
        self.assertTrue((THEME / "resources/img/accesslobby-mark.svg").is_file())
        self.assertTrue((THEME / "resources/img/favicon.svg").is_file())
        self.assertTrue((THEME / "resources/img/favicon.ico").is_file(), "replaces Keycloak's favicon.ico")
        favicons = sorted(line for line in properties.splitlines() if line.startswith("favicons"))
        svg = hashlib.sha256((THEME / "resources/img/favicon.svg").read_bytes()).hexdigest()[:12]
        ico = hashlib.sha256((THEME / "resources/img/favicon.ico").read_bytes()).hexdigest()[:12]
        self.assertEqual(favicons, sorted([
            f"favicons.svg=img/favicon.svg?v={svg}", "favicons.svg.type=image/svg+xml",
            f"favicons.ico=img/favicon.ico?v={ico}", "favicons.ico.type=image/x-icon",
            "favicons.order=svg,ico"]), "update the ?v= hashes in theme.properties")

    def test_stylesheet_url_carries_its_content_hash(self) -> None:
        # Keycloak's /resources/<tag>/ path stays the same between our releases and is cached for 30 days,
        # so the stylesheet URL must change whenever the stylesheet does.
        styles = [line for line in (THEME / "theme.properties").read_text().splitlines() if line.startswith("styles=")]
        self.assertEqual(len(styles), 1)
        expected = []
        for name in ("tokens.css", "accesslobby.css"):
            css = (THEME / "resources/css" / name).read_bytes()
            expected.append(f"css/{name}?v=" + hashlib.sha256(css).hexdigest()[:12])
        # The shared tokens load first, so the theme's own rules can use them.
        self.assertEqual(styles[0].split("=", 1)[1].split()[1:], expected, "update the ?v= hashes in theme.properties")

    def test_error_page_always_offers_a_next_step(self) -> None:
        notice, body = (THEME / "error.ftl").read_text().split("-->\n", 1)
        self.assertIn("SPDX-License-Identifier: Apache-2.0", notice)
        self.assertIn("https://github.com/keycloak/keycloak/blob/26.8.4/", notice)
        self.assertIn('id="backToApplication"', body)
        self.assertIn('id="al-error-home"', body)
        self.assertIn('href="${alWeb}/"', body)
        self.assertIn("(properties.appLogoOrigin!\"\")?remove_ending(\"/\")", body)
        self.assertIn("kcSanitize(message.summary)?no_esc", body)
        messages = (THEME / "messages/messages_en.properties").read_text()
        self.assertIn("accesslobbyErrorHomeLink=Go to AccessLobby", messages)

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
        self.assertEqual(len(stages), 3)
        self.assertEqual(stages[0], stages[2])
        self.assertRegex(stages[1], r"^registry\.access\.redhat\.com/ubi9/ubi:9\.[0-9]+-[0-9]+@sha256:[0-9a-f]{64}$")
        self.assertEqual([line for line in dockerfile.splitlines() if line.startswith("USER ")], ["USER root", "USER 1000"])
        self.assertRegex(stages[0], r"^quay\.io/keycloak/keycloak:26\.8\.4(-[0-9]+)?@sha256:[0-9a-f]{64}$")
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

    def test_refusals_explain_themselves_without_revealing_account_state(self) -> None:
        values = dict(line.split("=", 1) for line in
                      (THEME / "messages/messages_en.properties").read_text().splitlines()
                      if line and not line.startswith("#"))
        # A paused or locked account reads exactly like a wrong password; one note follows both.
        for key in ("accountTemporarilyDisabledMessage", "accountPermanentlyDisabledMessage"):
            self.assertEqual(values[key], values["invalidUserMessage"], key)
        template = (THEME / "template.ftl").read_text()
        self.assertIn('<#if pageId == "login" && messagesPerField?? && messagesPerField.existsError("username", "password")>',
                      template)
        self.assertIn("15 minutes", values["accesslobbyTryNote"])
        # The engine shows this above the sign-in form and for an email link that was already used.
        self.assertNotIn("email", values["expiredActionMessage"])
        self.assertIn("already used", values["expiredActionMessage"])
        for key in ("clientNotFoundMessage", "clientDisabledMessage", "cookieNotFoundMessage"):
            self.assertNotIn("client", values[key].lower(), key)
        for key in ("accountDisabledMessage", "emailSendErrorMessage"):
            self.assertNotIn("dministrator", values[key], key)
            self.assertIn("open Help below", values[key], key)
        footer = (THEME / "footer.ftl").read_text()
        self.assertIn('href="${alWeb}${alHelp}"', footer)
        self.assertIn('<#assign alHelp = "/help">', footer)
        self.assertIn('client.clientId?matches("[a-z0-9_-]{1,80}")', footer)

    def test_expired_page_offers_two_named_buttons(self) -> None:
        notice, body = (THEME / "login-page-expired.ftl").read_text().split("-->\n", 1)
        self.assertIn("SPDX-License-Identifier: Apache-2.0", notice)
        self.assertIn("https://github.com/keycloak/keycloak/blob/26.8.4/", notice)
        self.assertIn('id="loginContinueLink"', body)
        self.assertIn('id="loginRestartLink"', body)
        self.assertNotIn("doClickHere", body)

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
        self.assertIn("Keycloak26.8.4", notice)
        self.assertIn("SPDX-License-Identifier: Apache-2.0", notice)
        self.assertIn("https://github.com/keycloak/keycloak/blob/26.8.4/", notice)
        guarded = ('        <#if passwordRequired??>\n'
                   '            <@validator.templates/>\n'
                   '            <@validator.script field="password"/>\n'
                   '        </#if>')
        native = ('        <@validator.templates/>\n'
                  '        <@validator.script field="password"/>')
        self.assertEqual(body.count(guarded), 1)
        self.assertIn('<#if passwordRequired?? && (attribute.name == \'username\' || '
                      '(attribute.name == \'email\' && realm.registrationEmailAsUsername))>', body)
        # The short sign-up (REG-002) replaces one upstream block; putting it back must also recover the bytes.
        start, end = "            <#-- accesslobby-short-sign-up:start", "            <#-- accesslobby-short-sign-up:end -->\n"
        self.assertEqual((body.count(start), body.count(end)), (1, 1))
        upstream = ("""            <@userProfileCommons.userProfileFormFields; callback, attribute>
                <#if callback = "afterField">
                <#-- render password fields just under the username or email (if used as username) -->
                    <#if passwordRequired?? && (attribute.name == 'username' || (attribute.name == 'email' && realm.registrationEmailAsUsername))>
                        <@field.password name="password" required=true label=msg("password") autocomplete="new-password" />
                        <@field.password name="password-confirm" required=true label=msg("passwordConfirm") autocomplete="new-password" />
                    </#if>
                </#if>
            </@userProfileCommons.userProfileFormFields>
""")
        body = body[:body.index(start)] + upstream + body[body.index(end) + len(end):]
        restored = body.replace(guarded, native)
        self.assertEqual(hashlib.sha256(restored.encode()).hexdigest(),
                         "75661cb29cd3139aa7b8bcfed5bad9192cb3a2f4788f88c98777f0888725dc24")

    def test_sign_up_asks_for_email_password_and_one_name(self) -> None:
        # REG-002. Without its script the page still shows and checks both password fields.
        template = (THEME / "register.ftl").read_text()
        script = (THEME / "resources/js/accesslobby-register.js").read_bytes()
        version = hashlib.sha256(script).hexdigest()[:12]
        self.assertIn(f"/js/accesslobby-register.js?v={version}", template, "update the ?v= hash in register.ftl")
        self.assertIn('msg("accesslobbyYourName")', template)
        self.assertIn("attribute.name != 'lastName' || attribute.required", template)
        self.assertIn('name="password-confirm"', template)
        self.assertNotIn("innerHTML", script.decode())
        realm = json.loads((ROOT / "infra/keycloak/realm.template.json").read_text())
        self.assertTrue(realm["registrationEmailAsUsername"])

    def test_every_account_email_is_branded_and_hides_the_realm_name(self) -> None:
        email = ROOT / "infra/keycloak/themes/accesslobby/email"
        for name in ("email-verification", "password-reset", "executeActions",
                     "email-update-confirmation", "email-test"):
            for kind in ("html", "text"):
                body = (email / kind / f"{name}.ftl").read_text()
                self.assertIn('<#import "accesslobby-app.ftl" as app>', body, f"{kind}/{name}")
                self.assertNotIn("realmName", body, f"{kind}/{name}")
        messages = (email / "messages/messages_en.properties").read_text()
        for key in ("executeActionsSubject=", "emailUpdateConfirmationSubject=", "emailTestSubject="):
            self.assertIn(key, messages)
        self.assertNotIn("ACCESSLOBBY-FIRST-PARTY", messages.upper())

    def test_register_link_follows_the_sign_up_switch_with_validated_data_only(self) -> None:
        # ADR 033: the script gets the validated Keycloak client ID, asks the gateway on the same origin,
        # and only hides the link on an explicit 403. Its address carries its content hash.
        script = (THEME / "resources/js/accesslobby-signup.js").read_bytes()
        template = (THEME / "template.ftl").read_text()
        version = hashlib.sha256(script).hexdigest()[:12]
        self.assertIn(f'/js/accesslobby-signup.js?v={version}" defer data-client="${{client.clientId}}"', template,
                      "update the ?v= hash in template.ftl")
        self.assertIn('<#if pageId == "login" && realm.registrationAllowed && client?? && '
                      'client.clientId?matches("[a-z0-9_-]{1,80}")>', template)
        text = script.decode()
        self.assertIn("fetch('/accesslobby/sign-up?client_id=' + encodeURIComponent(client)", text)
        self.assertIn("response.status !== 403", text)
        self.assertNotIn("location.search", text, "never read the client from the URL")
        self.assertNotIn("innerHTML", text)
        messages = (THEME / "messages/messages_en.properties").read_text()
        self.assertIn("accesslobbySignupClosed=", messages)
        gateway = (ROOT / "infra/iam-gateway/default.conf").read_text()
        self.assertIn("location = /accesslobby/sign-up {", gateway)
        self.assertIn('"~^[a-z0-9_-]{1,80}$" $arg_client_id;', gateway)

    def test_action_email_landing_page_is_branded_with_one_next_step(self) -> None:
        notice, body = (THEME / "info.ftl").read_text().split("-->\n", 1)
        self.assertIn("SPDX-License-Identifier: Apache-2.0", notice)
        self.assertIn("https://github.com/keycloak/keycloak/blob/26.8.4/", notice)
        self.assertIn('<#import "template.ftl" as layout>', body)
        self.assertIn('id="al-required-actions"', body)
        self.assertIn('id="al-proceed"', body)
        self.assertIn('id="al-info-home"', body)
        # Keycloak's own account console is never offered as the way back.
        self.assertIn('!["account", "account-console"]?seq_contains(client.clientId)', body)
        values = dict(line.split("=", 1) for line in (THEME / "messages/messages_en.properties").read_text().splitlines()
                      if "=" in line and not line.startswith("#"))
        self.assertEqual(values["proceedWithAction"], "Continue")
        self.assertNotIn("Perform the following", values["confirmExecutionOfActions"])
        email = (ROOT / "infra/keycloak/themes/accesslobby/email/messages/messages_en.properties").read_text()
        for action in ("UPDATE_PASSWORD", "VERIFY_EMAIL", "UPDATE_PROFILE", "CONFIGURE_TOTP"):
            self.assertIn(f"requiredAction.{action}=", email)
            self.assertIn(f"requiredAction.{action}", values)

    def test_emails_handle_expiry_and_the_wrong_account(self) -> None:
        # Chameleon: emails say what to do when the link has expired or reached the wrong person.
        values = dict(line.split("=", 1) for line in
                      (ROOT / "infra/keycloak/themes/accesslobby/email/messages/messages_en.properties")
                      .read_text().splitlines() if "=" in line and not line.startswith("#"))
        self.assertIn("If it has expired", values["accesslobbyExpiry"])
        self.assertIn("ask for a new email", values["accesslobbyExpiry"])
        self.assertIn("Not your account", values["accesslobbyIgnore"])
        self.assertIn("Nothing changes unless the link is used", values["accesslobbyIgnore"])
        self.assertIn("{0}", values["accesslobbyAccount"])


if __name__ == "__main__":
    unittest.main()
