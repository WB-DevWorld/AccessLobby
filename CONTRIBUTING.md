# Contribution workflow

Start every session with [AGENTS.md](AGENTS.md) and [current status](docs/handoff/STATUS.md). Reconcile the branch, open pull requests and current issues before choosing work. Put the evidence in the PR description and update `STATUS.md` in the same PR when its state changes. Update the documents your change affects in the same PR; [documentation maintenance](docs/handoff/DOCUMENTATION_MAINTENANCE.md) says which.

Start with a bounded issue, a short-lived branch and one outcome that a named person or operator can use. Describe the existing behaviour, the smallest complete improvement and who can receive it. Carry schema, API, UI, tests and recovery through the same increment when the outcome depends on all of them. Put optional unfinished work behind an explicit server-side capability or leave it out of the supported scope. Preserve compatibility with the version currently installed, including a migration and rollback plan where data or identity contracts change.

The pull request records the contract and security impact, exact revision, evidence and remaining acceptance gate. A change affecting identity mapping or OIDC validation needs negative authentication tests. UI changes must preserve the AccessLobby identity and describe the relevant end-to-end task, including return, recovery, access scope, keyboard or mobile behaviour where applicable.

Fill in the template's experience and accessibility quality gate in every pull request. CI refuses a missing or half-done one. The rules and the list of known gaps are in the [experience audit](docs/ui/EXPERIENCE-AUDIT.md). After editing a description, re-run the failed job.

## Feedback before merge

Run the affected tests locally and keep the branch mergeable. Every pull request and push to main runs fast Python checks independently of Node installation, builds and database startup. To reproduce the two operator and delivery suites locally, run from the repository root:

```sh
python3 -m unittest discover -s infra/scripts -p 'test_*.py'
python3 -m unittest discover -s infra/operations -p 'test_*.py' -v
```

CI also checks workflow definitions using actionlint v1.7.12. To run the same check with the installed binary, use `actionlint -shellcheck= -pyflakes=`. The `verify` check waits for fast checks, the quality gate, application and release tests, IAM smoke, native PostgreSQL inspection and the private IAM console. Open the failed job to see its individual steps. Check the separately triggered theme, WordPress, PWA or operator-tools workflows applicable to the change. Resolve failures before merging.

## Handoff for a usable increment

Identify the supported capability and cohort, exact source and image or package, installed configuration and schema, and the evidence from the actual user journey. Record each environment separately and keep the previous supported release, recovery procedure and unresolved work discoverable. Follow [SESSION END](docs/handoff/README.md#session-end). Put the exact evidence in the PR description and link the relevant runbook from `STATUS.md` when it matters for what runs where. Run `python3 -m unittest discover -s infra/scripts -p 'test_project_memory.py' -v` to check the shared instructions and links. Main merges through the merge queue: turn on auto-merge for a green PR ([DEL-001](docs/handoff/DECISIONS_LOG.md#del-001)). Keep credentials, identifiers of private users and private operational records out of Git.

Production promotion requires staging qualification and a digest-pinned artifact. A CI success, a published artifact and an accepted installation each need their own evidence.
