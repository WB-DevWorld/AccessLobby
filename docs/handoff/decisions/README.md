# Decisions, one file each

From 22 December 2026 ([MEM-003](MEM-003.md)), each new decision is its own file in this folder, named by its ID: `GOV-002.md`, `DEL-003.md`. Two pull requests that each add a decision then never touch the same lines, so the merge queue no longer drops one of them. Decisions up to 22 December stay in [DECISIONS_LOG.md](../DECISIONS_LOG.md) and keep their links.

To find a decision, search both: `grep -ril "<words>" docs/handoff/decisions docs/handoff/DECISIONS_LOG.md`.

## How to add a decision

Pick an ID that is not used in either place (`ls docs/handoff/decisions; grep '^## ' docs/handoff/DECISIONS_LOG.md`). Copy this shape:

```markdown
# AREA-NNN

**DD Month YYYY UTC · Status · Decision maker (and request) · One-line summary**

- **Problem.**
- **Decision.**
- **Alternatives.**
- **Risks and reversal.**
```

Use a UTC date, status (proposed, accepted, implemented in source, superseded) and the decision maker. Describe the problem, options considered, selected approach, rationale, risks and reversal conditions. Link the issue, ADR, affected files and evidence. Name any superseded decision by ID, link to it (`../DECISIONS_LOG.md#area-nnn` for older ones) and state what survives. Never edit another decision's file except to add a forward link or a dated correction with evidence. Never invent rationale for an earlier choice. Do not list decisions in an index: the folder is the index.
