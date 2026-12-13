import re
import unittest
from pathlib import Path

import design_tokens

ROOT = Path(__file__).resolve().parents[2]
WEB_APP = ROOT / "apps/web/app"
LOGIN_CSS = ROOT / "infra/keycloak/themes/accesslobby/login/resources/css/accesslobby.css"
EMAIL_HTML = ROOT / "infra/keycloak/themes/accesslobby/email/html"
SYSTEM_COLOURS = {"Canvas", "CanvasText", "Highlight", "HighlightText", "LinkText", "ButtonText", "ButtonBorder", "GrayText"}


class DesignTokenTest(unittest.TestCase):
    def test_generated_files_match_the_single_source(self) -> None:
        tokens = design_tokens.load()
        for path, text in design_tokens.outputs(tokens).items():
            with self.subTest(path=path.relative_to(ROOT)):
                self.assertEqual(path.read_text(), text, "run python3 infra/scripts/design_tokens.py")

    def test_every_listed_pair_passes_wcag_aa_in_both_modes(self) -> None:
        self.assertEqual(design_tokens.contrast_failures(design_tokens.load()), [])

    def test_contrast_checker_rejects_a_failing_pair(self) -> None:
        tokens = design_tokens.load()
        tokens["color"]["text-muted"] = {"light": "#c9d5e6", "dark": "#aab7cd"}
        self.assertIn("web light: text-muted on surface", design_tokens.contrast_failures(tokens)[0])
        self.assertAlmostEqual(design_tokens.contrast("#ffffff", "#000000"), 21.0)

    def test_sign_in_and_emails_keep_their_own_blue(self) -> None:
        # Owner's choice, 13 December 2026: the web app stays #0d5ae5, sign-in and emails stay #1558d6.
        tokens = design_tokens.load()
        self.assertEqual(design_tokens.palette(tokens, "web")["action-primary"]["light"], "#0d5ae5")
        self.assertEqual(design_tokens.palette(tokens, "signin")["action-primary"]["light"], "#1558d6")
        self.assertIn("--color-action-primary: #0d5ae5;", (WEB_APP / "tokens.css").read_text())
        self.assertIn("--color-action-primary: #1558d6;", (LOGIN_CSS.parent / "tokens.css").read_text())
        self.assertIn('"action-primary": "#1558d6"', (EMAIL_HTML / "accesslobby-tokens.ftl").read_text())

    def test_web_app_loads_tokens_before_its_own_styles(self) -> None:
        layout = (WEB_APP / "layout.tsx").read_text()
        self.assertLess(layout.index("import './tokens.css';"), layout.index("import './style.css';"))

    def test_shared_roles_are_not_redefined_with_raw_colours(self) -> None:
        # The roles the tokens own must come from tokens.css on every surface, or the two drift again.
        style = (WEB_APP / "style.css").read_text() + (WEB_APP / "refinement.css").read_text()
        for name in ("bg", "surface", "text", "text-soft", "text-faint", "border", "primary", "button-start",
                     "success", "warning", "danger", "focus"):
            with self.subTest(web=name):
                for value in re.findall(rf"--{name}:\s*([^;]+);", style):
                    self.assertTrue(value.startswith("var(--color-"), f"--{name}: {value}")
        login = LOGIN_CSS.read_text()
        for name in ("ink", "muted", "blue", "blue-strong", "focus-ring", "blue-soft", "surface", "border",
                     "background", "link"):
            with self.subTest(login=name):
                for value in re.findall(rf"--al-{name}:\s*([^;]+);", login):
                    # Forced-colours mode hands colours to the system on purpose.
                    self.assertTrue(value.startswith("var(--color-") or value in SYSTEM_COLOURS, f"--al-{name}: {value}")

    def test_form_controls_use_the_control_border(self) -> None:
        # Decorative borders are under 3:1; input edges need the control border (WCAG 1.4.11).
        style = (WEB_APP / "style.css").read_text() + (WEB_APP / "refinement.css").read_text()
        for rule in re.findall(r"[^}]*\b(?:input|select)\b[^{]*\{[^}]*border:\s*1px solid[^}]*\}", style):
            self.assertIn("var(--border-control)", rule)
        login = LOGIN_CSS.read_text()
        self.assertNotIn("#b8c9e5", login)
        self.assertIn("var(--color-border-control)", login)

    def test_emails_take_colours_from_tokens(self) -> None:
        layout = (EMAIL_HTML / "accesslobby-app.ftl").read_text()
        self.assertIn('<#import "accesslobby-tokens.ftl" as t>', layout)
        self.assertEqual(re.findall(r"#[0-9a-fA-F]{6}\b", layout), [])


if __name__ == "__main__":
    unittest.main()
