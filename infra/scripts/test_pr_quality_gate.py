"""The PR quality gate must not pass missing, half-done or contradictory answers."""
import re
import unittest

import pr_quality_gate as gate

LOG = {"EA-001": ("S2", "Open"), "EA-002": ("S1", "Open"), "EA-003": ("S3", "Fixed"), "EA-004": ("S3", "Accepted")}
PAGE = {"apps/web/app/help/page.tsx"}
GOOD = "Checked at 390 and 1280 px in Chromium"


def body(answer="yes", reason="", **rows):
    lines = [f"## {gate.HEADING}", "", f"Person-facing change: {answer}", f"Reason: {reason}", "",
             "| ID | Check | Result | Evidence |", "| --- | --- | --- | --- |"]
    for check in gate.CHECKS:
        result, evidence = rows.get(check, ("Verified", GOOD))
        if result is not None:
            lines.append(f"| {check} | text | {result} | {evidence} |")
    return "\n".join(lines + ["", "## Shared project memory", "| Q1 | outside | | |"])


class GateTests(unittest.TestCase):
    def check(self, text, files=PAGE):
        return gate.problems(text, files, LOG)

    def test_complete_answers_pass(self):
        self.assertEqual(self.check(body()), [])
        self.assertEqual(self.check(body().replace("\n", "\r\n")), [])
        self.assertEqual(self.check(body(Q4=("Unknown", "EA-001 nobody has checked the route"),
                                         Q5=("Failed", "EA-004 kept by owner decision"),
                                         Q6=("N/A", "No form or message on this page"))), [])
        self.assertEqual(self.check(body("no", "Only the database migration runner changes"), {"apps/api/src/a.ts"}), [])

    def test_missing_section_fails(self):
        for text in (None, "", "Summary only", body() + "\n" + body(), "<!--\n" + body() + "\n-->"):
            self.assertTrue(self.check(text))

    def test_untouched_template_fails(self):
        template = (gate.ROOT / ".github/pull_request_template.md").read_text(encoding="utf-8")
        self.assertIsNotNone(gate.section(template))
        self.assertTrue(self.check(template))
        answered = template.replace("Person-facing change:", "Person-facing change: yes", 1)
        found = self.check(answered)
        for name in gate.CHECKS:
            self.assertTrue(any(re.match(rf"{name} ", problem) for problem in found), name)

    def test_half_done_rows_fail(self):
        for row in ((None, ""), ("", GOOD), ("verified?", GOOD), ("Verified", ""), ("Verified", "yes"),
                    ("Verified", "TODO"), ("N/A", "n/a"), ("Unknown", "Nobody has looked at this"),
                    ("Unknown", "EA-001"), ("Failed", "EA-003 was fixed long ago"),
                    ("Unknown", "EA-999 is not in the log"), ("Failed", "EA-002 blocks the person completely")):
            with self.subTest(row=row):
                self.assertTrue(self.check(body(Q7=row)))

    def test_duplicate_and_extra_rows_fail(self):
        extra = f"| Q1 | text | Verified | {GOOD} |\n| Q11 | text | Verified | {GOOD} |\n\n## Shared"
        found = self.check(body().replace("## Shared", extra, 1))
        self.assertEqual(len(found), 2)

    def test_no_needs_a_reason_and_no_visible_files(self):
        self.assertTrue(self.check(body("no", ""), {"apps/api/src/a.ts"}))
        self.assertTrue(self.check(body("no", "Only an internal refactor of the page"), PAGE))

    def test_person_facing_paths(self):
        for path in ("apps/web/app/page.tsx", "apps/web/app/style.css", "apps/web/components/ui.tsx",
                     "design/tokens.json", "infra/keycloak/themes/accesslobby/email/messages/messages_en.properties",
                     "integrations/wordpress/assets/login.css", "integrations/wordpress/src/Surfaces.php"):
            self.assertTrue(gate.PERSON_FACING.match(path), path)
        for path in ("apps/web/app/auth/login/route.ts", "apps/web/app/sitemap.ts", "apps/web/test/a.test.ts",
                     "apps/api/src/main.ts", "docs/ui/EXPERIENCE-AUDIT.md"):
            self.assertFalse(gate.PERSON_FACING.match(path), path)


class AuditLogTests(unittest.TestCase):
    def test_log_is_well_formed(self):
        text = gate.AUDIT.read_text(encoding="utf-8")
        self.assertIn("EA-001", gate.findings(text))

    def test_malformed_rows_are_refused(self):
        good = "| EA-001 | S2 | Open | a | b | c | d |"
        self.assertEqual(gate.findings(good), {"EA-001": ("S2", "Open")})
        for bad in (good + "\n" + good, good.replace("S2", "High"), good.replace("Open", "Maybe"),
                    good.replace("| d |", "| |"), good.replace("EA-001", "EA-1")):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                gate.findings(bad)

    def test_required_check_waits_for_the_gate(self):
        workflow = (gate.ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
        self.assertRegex(workflow, r"(?m)^  merge-gate:\n    name: verify\n    needs: \[[^\]]*\bquality-gate\b")


if __name__ == "__main__":
    unittest.main()
