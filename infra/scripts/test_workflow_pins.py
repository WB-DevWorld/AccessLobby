"""Actions stay pinned to a commit, only pull request runs may be cancelled by newer ones, and checks can fail."""
from pathlib import Path
import re
import unittest

WORKFLOWS = Path(__file__).resolve().parents[2] / ".github/workflows"


class WorkflowPinTests(unittest.TestCase):
    def test_every_action_is_pinned_to_a_commit_with_its_version(self):
        found = 0
        for path in sorted(WORKFLOWS.glob("*.y*ml")):
            for number, line in enumerate(path.read_text().splitlines(), 1):
                match = re.match(r"\s*(?:- )?uses:\s*(\S.*)$", line)
                if not match or match[1].startswith("./"):
                    continue
                found += 1
                with self.subTest(workflow=path.name, line=number):
                    self.assertRegex(match[1], r"\A[\w.-]+/[\w./-]+@[0-9a-f]{40} # v?\d+\S*( \(.*\))?\Z")
        self.assertGreater(found, 50)

    def test_main_runs_are_never_cancelled_by_a_newer_run(self):
        for path in sorted(WORKFLOWS.glob("*.y*ml")):
            for value in re.findall(r"cancel-in-progress:\s*(.+)", path.read_text()):
                with self.subTest(workflow=path.name):
                    self.assertIn(value.strip(), ("false", "${{ github.event_name == 'pull_request' }}"))

    def test_no_check_starts_with_an_exclamation_mark(self):
        # Bash does not stop at a failing `! command`, unless it is the step's last line.
        for path in sorted(WORKFLOWS.glob("*.y*ml")):
            for number, line in enumerate(path.read_text().splitlines(), 1):
                with self.subTest(workflow=path.name, line=number):
                    self.assertNotRegex(line, r"^\s*(?:(?:- )?run:\s*)?! ", "write: if command; then exit 1; fi")


if __name__ == "__main__":
    unittest.main()
