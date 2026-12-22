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
    return "\n".join(lines + ["", "## Shared project memory", "| Q01 | outside | | |"])


class GateTests(unittest.TestCase):
    def check(self, text, files=PAGE):
        return gate.problems(text, files, LOG)

    def test_complete_answers_pass(self):
        self.assertEqual(self.check(body()), [])
        self.assertEqual(self.check(body().replace("\n", "\r\n")), [])
        self.assertEqual(self.check(body(Q04=("Unknown", "EA-001 nobody has checked the route"),
                                         Q05=("Failed", "EA-004 kept by owner decision"),
                                         Q06=("N/A", "No form or message on this page"))), [])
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
                self.assertTrue(self.check(body(Q07=row)))

    def test_duplicate_and_extra_rows_fail(self):
        extra = f"| Q01 | text | Verified | {GOOD} |\n| Q11 | text | Verified | {GOOD} |\n\n## Shared"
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

    def test_completion_review_covers_everything(self):
        text = (gate.ROOT / "docs/ui/COMPLETION-REVIEW.md").read_text(encoding="utf-8")
        questions = [gate.cells(line) for line in text.splitlines() if re.match(r"\| Q\d\d \|", line)]
        self.assertEqual([row[0] for row in questions], list(gate.CHECKS[:-1]))
        self.assertEqual({p for row in questions for p in row[2].split(", ")}, {f"P{n:02}" for n in range(1, 21)})
        wanted = [f"{group}-{n:02}" for group, count in (("CX", 11), ("CA", 8), ("CE", 11), ("CT", 4))
                  for n in range(1, count + 1)]
        self.assertEqual({r for row in questions for r in row[3].split(", ")}, set(wanted))
        rows = [gate.cells(line) for line in text.splitlines() if re.match(r"\| C[XAET]-\d\d \|", line)]
        self.assertEqual([row[0] for row in rows], wanted)
        log = gate.findings(gate.AUDIT.read_text(encoding="utf-8"))
        for name, _, status, evidence in rows:
            with self.subTest(name=name):
                self.assertIn(status, gate.RESULTS)
                self.assertFalse(gate.thin(evidence))
                if status in ("Failed", "Unknown"):
                    cited = gate.FINDING.findall(evidence)
                    self.assertTrue(cited and all(log[item][1] in ("Open", "Accepted") for item in cited))

    def test_required_check_waits_for_the_gate(self):
        workflow = (gate.ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
        self.assertRegex(workflow, r"(?m)^  merge-gate:\n    name: verify\n    needs: \[[^\]]*\bquality-gate\b")


if __name__ == "__main__":
    unittest.main()
