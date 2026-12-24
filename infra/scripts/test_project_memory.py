"""Keep the shared handoff discoverable in a fresh checkout."""
from pathlib import Path
import re
import unittest
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[2]
AGENTS = ROOT / "AGENTS.md"
HANDOFF = ROOT / "docs/handoff"
STATUS = HANDOFF / "STATUS.md"
DECISIONS = HANDOFF / "DECISIONS_LOG.md"
MASTER = HANDOFF / "README.md"
INDEX = ROOT / "PROJECT_KNOWLEDGE_INDEX.md"
# MEM-002 (22 December 2026): AGENTS.md links status first, then the decisions log and the map.
MEMORY = [STATUS, DECISIONS, MASTER]
ARCHIVES = [HANDOFF / "IMPLEMENTATION_STATUS.md", ROOT / "CURRENT-WORK.md"]
STATUS_MAX_LINES = 200
# MEM-003 (22 December 2026): new decisions are files in this folder; the log takes no
# new entries. LOG_LAST_ENTRY is the log's final entry when it was closed.
DECISION_DIR = HANDOFF / "decisions"
LOG_LAST_ENTRY = "DEP-002"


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
        for title in ("Live versions", "In progress", "Waiting on the owner", "Next action"):
            self.assertIn(title, headings(STATUS))
        self.assertIn("How to append", headings(DECISIONS))

    def test_status_stays_short(self):
        lines = STATUS.read_text(encoding="utf-8").splitlines()
        self.assertLessEqual(len(lines), STATUS_MAX_LINES, "STATUS.md holds current state only (MEM-002)")

    def test_decisions_are_one_file_each(self):
        self.assertIn(DECISION_DIR / "README.md", set(local_links(AGENTS)))
        log_ids = set(re.findall(r"(?m)^## ([A-Z][A-Z0-9]*-\d{3})\s*$", DECISIONS.read_text(encoding="utf-8")))
        for path in sorted(DECISION_DIR.glob("*.md")):
            if path.name == "README.md":
                continue
            with self.subTest(decision=path.name):
                ident = path.stem
                self.assertRegex(ident, r"^[A-Z][A-Z0-9]*-\d{3}$")
                self.assertEqual(path.read_text(encoding="utf-8").splitlines()[0], "# " + ident)
                self.assertNotIn(ident, log_ids, "decision ID already used in DECISIONS_LOG.md")

    def test_decisions_log_takes_no_new_entries(self):
        entries = re.findall(r"(?m)^## (.+?)\s*$", DECISIONS.read_text(encoding="utf-8"))
        self.assertEqual(entries[-2:], [LOG_LAST_ENTRY, "How to append"],
                         "Add new decisions as files in docs/handoff/decisions/ (MEM-003)")

    def test_status_bullets_merge_cleanly(self):
        # Adjacent edited lines conflict in Git; a blank line between bullets keeps
        # pull requests that change different bullets mergeable (MEM-003).
        text = STATUS.read_text(encoding="utf-8")
        for title in ("In progress", "Waiting on the owner"):
            section = re.search(r"(?ms)^## " + title + r"\s*$(.*?)(?=^## )", text).group(1)
            with self.subTest(section=title):
                self.assertNotIn("\n| ", section, "use bullets, not a table")
                self.assertNotRegex(section, r"(?m)^- .*\n- ", "leave a blank line between bullets")

    def test_archives_are_marked(self):
        for path in ARCHIVES:
            with self.subTest(path=path):
                head = path.read_text(encoding="utf-8")[:600]
                self.assertIn("Archived on 22 December 2026", head)
                self.assertIn("STATUS.md", head)

    def test_master_instructions(self):
        sections = headings(MASTER)
        for title in ("SESSION START", "SESSION END", "MANDATORY INSTRUCTIONS FOR THE NEXT AI AGENT"):
            self.assertIn(title, sections)
        master_links = set(local_links(MASTER))
        for path in (STATUS, DECISIONS, *ARCHIVES):
            self.assertIn(path, master_links)

    def test_supplementary_guides_share_one_index(self):
        master_links = set(local_links(MASTER))
        for name in ("PROJECT_OVERVIEW", "ARCHITECTURE", "DEVELOPMENT_GUIDE",
                     "ISSUES_AND_KNOWN_LIMITATIONS", "NEXT_STEPS", "AI_HANDOFF_INSTRUCTIONS"):
            path = HANDOFF / (name + ".md")
            with self.subTest(guide=name):
                self.assertIn(path, master_links)
                self.assertIn(MASTER, set(local_links(path)))
        workspace = ROOT / "WORKSPACE-GUIDE.md"
        self.assertIn(workspace, master_links)
        self.assertIn(AGENTS, set(local_links(workspace)))
        for path in MEMORY:
            self.assertFalse((ROOT / "docs/cursor-handoff" / path.name).exists(),
                             "Reconcile duplicate handoff files with the shared memory")

    def test_knowledge_index_lists_every_guide(self):
        # MEM-006: a guide nobody can find from the index does not exist for its reader.
        linked = set(local_links(INDEX))
        for path in [*ROOT.glob("*.md"), *(ROOT / "docs").glob("*.md"), *HANDOFF.glob("*.md")]:
            if path in (INDEX, ROOT / "CLAUDE.md", ROOT / "GEMINI.md"):
                continue
            with self.subTest(guide=path.relative_to(ROOT).as_posix()):
                self.assertTrue(path in linked, "add it to PROJECT_KNOWLEDGE_INDEX.md")
        for path in (AGENTS, ROOT / "README.md", MASTER, HANDOFF / "DOCUMENTATION_MAINTENANCE.md"):
            with self.subTest(entry=path.name):
                self.assertIn(INDEX, set(local_links(path)))

    def test_local_links(self):
        for path in [AGENTS, INDEX, ROOT / "README.md", ROOT / "SECURITY.md", ROOT / "CONTRIBUTING.md", ROOT / "WORKSPACE-GUIDE.md", *sorted(HANDOFF.glob("*.md")), *sorted(DECISION_DIR.glob("*.md"))]:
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
        for path in (AGENTS, STATUS, DECISIONS):
            self.assertIn(path.name, checks)
        self.assertNotIn("CURRENT-WORK.md", checks)


if __name__ == "__main__":
    unittest.main()
