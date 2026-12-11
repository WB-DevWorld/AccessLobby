"""Keep the shared handoff discoverable in a fresh checkout."""
from pathlib import Path
import re
import unittest
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[2]
AGENTS = ROOT / "AGENTS.md"
HANDOFF = ROOT / "docs/handoff"
MEMORY = [HANDOFF / "README.md", HANDOFF / "IMPLEMENTATION_STATUS.md", HANDOFF / "DECISIONS_LOG.md"]


def headings(path):
    return re.findall(r"^#{1,6}[ \t]+(.+?)\s*$", path.read_text(encoding="utf-8"), re.M)


def local_links(path):
    """Resolve inline Markdown destinations relative to the file containing them."""
    for href in re.findall(r"\[[^\]\n]*\]\(([^\s)]+)", path.read_text(encoding="utf-8")):
        url = urlsplit(href)
        if not url.scheme and not url.netloc:
            yield (path.parent / unquote(url.path)).resolve() if url.path else path


class ProjectMemoryTests(unittest.TestCase):
    def test_required_reading_order(self):
        self.assertIn("NON-NEGOTIABLE: PROJECT MEMORY PROTOCOL", headings(AGENTS))
        links = dict.fromkeys(p for p in local_links(AGENTS) if p in MEMORY)
        self.assertEqual(list(links), MEMORY)
        for path in MEMORY:
            with self.subTest(path=path):
                self.assertTrue(path.is_file())
                self.assertTrue(path.read_text(encoding="utf-8").strip())

    def test_handoff_obligations(self):
        policy = AGENTS.read_text(encoding="utf-8")
        for phase in ("Before any project task", "While working", "Before ending a session or handing over"):
            self.assertIn(phase, policy)
        self.assertIn("SESSION START", policy)
        self.assertIn("SESSION END", policy)
        self.assertIn("No project session is considered properly handed over", policy)
        self.assertIn("Next action", headings(MEMORY[1]))
        self.assertIn("Session checkpoint", headings(MEMORY[1]))
        self.assertIn("How to append", headings(MEMORY[2]))

    def test_master_instructions(self):
        sections = headings(MEMORY[0])
        for title in ("SESSION START", "SESSION END", "MANDATORY INSTRUCTIONS FOR THE NEXT AI AGENT"):
            self.assertIn(title, sections)
        master_links = set(local_links(MEMORY[0]))
        for path in MEMORY[1:]:
            self.assertIn(path, master_links)

    def test_supplementary_guides_share_one_index(self):
        master_links = set(local_links(MEMORY[0]))
        for name in ("PROJECT_OVERVIEW", "ARCHITECTURE", "DEVELOPMENT_GUIDE",
                     "ISSUES_AND_KNOWN_LIMITATIONS", "NEXT_STEPS", "AI_HANDOFF_INSTRUCTIONS"):
            path = HANDOFF / (name + ".md")
            with self.subTest(guide=name):
                self.assertIn(path, master_links)
                self.assertIn(MEMORY[0], set(local_links(path)))
        workspace = ROOT / "WORKSPACE-GUIDE.md"
        self.assertIn(workspace, master_links)
        self.assertIn(AGENTS, set(local_links(workspace)))
        for path in MEMORY:
            self.assertFalse((ROOT / "docs/cursor-handoff" / path.name).exists(),
                             "Reconcile duplicate handoff files with the shared memory")

    def test_local_links(self):
        for path in [AGENTS, ROOT / "WORKSPACE-GUIDE.md", *sorted(HANDOFF.glob("*.md"))]:
            with self.subTest(source=path):
                self.assertTrue(path.is_file())
                for target in sorted(set(local_links(path))):
                    self.assertTrue(target.is_relative_to(ROOT) and target.exists(), target)

    def test_tool_entry_points(self):
        rules = ROOT / ".cursor/rules"
        identity = rules / "identity.mdc"
        automatic = []
        for path in rules.rglob("*.mdc"):
            header = re.match(r"---\n(.*?)\n---\n", path.read_text(encoding="utf-8"), re.S)
            if header and re.search(r"(?m)^alwaysApply:\s*true\s*$", header[1]):
                automatic.append(path)
        self.assertEqual(automatic, [identity])
        self.assertIn("@AGENTS.md", identity.read_text(encoding="utf-8").splitlines())
        self.assertIn("@AGENTS.md", (ROOT / "CLAUDE.md").read_text(encoding="utf-8").splitlines())
        for name in ("CLAUDE.md", ".github/copilot-instructions.md", "GEMINI.md"):
            with self.subTest(path=name):
                self.assertIn(AGENTS, set(local_links(ROOT / name)))

    def test_pr_checklist(self):
        template = (ROOT / ".github/pull_request_template.md").read_text(encoding="utf-8")
        checks = "\n".join(re.findall(r"(?m)^\s*[-*] \[ \] (.+)$", template))
        for path in (AGENTS, *MEMORY, ROOT / "CURRENT-WORK.md"):
            self.assertIn(path.name, checks)


if __name__ == "__main__":
    unittest.main()
