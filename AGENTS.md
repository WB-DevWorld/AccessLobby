# AccessLobby agent instructions

## NON-NEGOTIABLE: PROJECT MEMORY PROTOCOL

Every AI agent and developer working on AccessLobby must use this repository's permanent shared memory. This applies to ChatGPT, Codex, Cursor, Claude, Copilot, Gemini, delegated agents and future tools. Never assume another agent can see your conversation.

**Before any project task**, locate and read this root `AGENTS.md`, then read all three files in order, even when resuming a previous session.

1. [docs/handoff/README.md](docs/handoff/README.md) — project map, operating procedures and onboarding
2. [docs/handoff/IMPLEMENTATION_STATUS.md](docs/handoff/IMPLEMENTATION_STATUS.md) — evidence, current work, blockers and exact next action
3. [docs/handoff/DECISIONS_LOG.md](docs/handoff/DECISIONS_LOG.md) — decisions, rationale and superseded choices

These files are the shared source of truth for continuity. Follow **SESSION START** in the master file. Inspect the actual Git state, relevant source, tests and existing tasks before assuming anything or repeating work. Read [the constitution](PROJECT-CONSTITUTION.md), [source of truth](SOURCE-OF-TRUTH.md), [ownership](OWNERSHIP.md), [work evidence](CURRENT-WORK.md) and [integration contract](docs/integration-contract-v0.1.md) before editing. Apply relevant scoped instructions as well.

**While working**, stay aligned with recorded decisions. Update `IMPLEMENTATION_STATUS.md` as progress, evidence or blockers change. Append significant decisions and their rationale to `DECISIONS_LOG.md` when made. Update `docs/handoff/README.md` when architecture, navigation or operating instructions change. Preserve historical context, flag discrepancies and distinguish attempted work from verified results. Never invent history or completion. Never keep a rival tool-specific record.

**Before ending a session or handing over**, follow **SESSION END**. Update the actual repository memory, including the progress checkpoint, and record exact evidence in `CURRENT-WORK.md`. Include paths, checks and results, incomplete work, decisions, blockers and the next executable action. Use the mandatory next-agent instructions in the master file for every handoff. Reconcile concurrent updates before saving. Verify the files and report the branch, revision and publication state.

If the latest files are missing or stale, obtain them through Git, a connector or the user before drawing conclusions or writing an update. If writes are unavailable or prohibited, state that limitation and supply a complete, clearly identified patch or full replacements against the verified base. Label the handoff pending until applied and checked. Never claim to have updated memory when you have only drafted text, or to have updated main from an unmerged branch.

**No project session is considered properly handed over until its persistent memory has been updated.**

## Repository and release rules

- Never commit source packs, conversations, credentials, private operational data or generated realm configuration. Use OIDC. Keep the durable AccessLobby person ID separate from the provider subject and email. Preserve peer-local authorization and separate IAM data. Never couple peer databases.
- Use a branch and PR after bootstrap. Follow [CONTRIBUTING.md](CONTRIBUTING.md). Every substantive PR must explicitly declare `Closes #N` for a complete Definition of Done, `Relates to #N` for partial progress with the remaining gate, or `No issue` with a reason. Use native closing keywords only for complete work.
- After every merge, inspect all linked issues. Manually close completed issues if needed, update partial issues with exact evidence and next gate, and keep genuine umbrella and release gates open.
- Implementation, CI, publication, staging, user acceptance and production have separate evidence. Never infer these from a merge. Require observed results for CI, production, backup, recovery and peer adoption. A handoff grants no new deployment or account permissions.
