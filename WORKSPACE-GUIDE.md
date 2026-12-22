# Working with an AccessLobby checkout

Start with [AGENTS.md](AGENTS.md) and the [project status](docs/handoff/STATUS.md) and [project map](docs/handoff/README.md). For Git and local setup see the [development guide](docs/handoff/DEVELOPMENT_GUIDE.md). Use the [architecture map](docs/handoff/ARCHITECTURE.md) to locate each component.

## Identify the actual checkout

Run these read-only checks at the repository root before selecting work. Review filenames and changes locally. Keep raw output private if paths or untracked names identify a person or host.

```sh
git rev-parse --show-toplevel
git status --short --branch --untracked-files=all
git worktree list --porcelain
git branch -vv
git rev-parse HEAD
git rev-parse --verify refs/remotes/origin/main
git log --oneline origin/main..HEAD
git diff --stat
git diff --cached --stat
```

Refresh remote refs when available. Compare the actual target branch, base and upstream after fetching. A stale local main, detached worktree or exported archive can conceal later history. Use an independent checkout for reconciliation. Preserve existing changes and worktree restrictions. Never reset, clean or delete another operator's work.

## Boundaries

- The workstation account, absolute paths and private archive inventory belong in local records. Never commit them. Respect excluded folders and access restrictions.
- Keep private archives, configuration, logs and exports outside Git and Docker build contexts. A Git ignore rule does not exclude files from Docker or remove already tracked material.
- Generated Next.js guidance may exist locally in `apps/web/AGENTS.md` or `apps/web/CLAUDE.md`. Inspect applicable local guidance and edits without assuming those files travel with the branch. The tracked [frontend rule](.cursor/rules/frontend.mdc) and root instructions remain discoverable in a clean checkout.
- Before resuming qualification, have the authorized custodian compare local refs, saved changes and the remote evidence branch. Preserve the originals, record only sanitized findings and flag any unverified gaps in [project status](docs/handoff/STATUS.md).
