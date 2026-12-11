# Issues and known limitations

Read [README.md](README.md) first. This file lists blockers and traps. It is not a permission to start all of them.

## Release posture

| Gate | State | Why this audit says so |
| --- | --- | --- |
| Production | **NO_GO** | [CURRENT-WORK.md](../../CURRENT-WORK.md), issue [10](https://github.com/WB-DevWorld/AccessLobby/issues/10), release checkpoint. No production journey was run here. |
| Automated staging install | Not accepted from this checkout | The delivery runbook requires enrollment, a private runner, and an explicit switch. This branch's qualification job is read-only and is not on `main`. |
| Public API process | Responding | VERIFIED 11 December 2026. Live and ready return source `850c95a1921ee88c6fe3f2d987130033a4fb1626`. |
| Signed-in staging | Not re-tested | HTTP 200 on the web home is not a login, grant, logout, or operator check. |
| Image digest of the running API | UNKNOWN | Health `version` is `GIT_SHA`, from `apps/api/src/config.ts`. It does not report the image digest. |
| Installed IAM version | UNKNOWN in this audit | The 5 December checkpoint says `26.7.4`. Source pins say `26.8.2-accesslobby.guava1`. Nobody reconciled those on the host today. |

## Pull requests that are actually open

VERIFIED with `gh pr list` on 11 December 2026.

| PR | Branch | State | What to do with it |
| --- | --- | --- | --- |
| [139](https://github.com/WB-DevWorld/AccessLobby/pull/139) | `feat/private-staging-qualification` | Open. Mergeable. `verify` failed on run `48380096055`. | This checkout. Do not merge while verify is red. Do not dispatch `qualify_private` from the PR. |
| [140](https://github.com/WB-DevWorld/AccessLobby/pull/140) | `docs/shared-project-memory` | Open. Head `7dd39ff`. Image audit failed on the follow-up run recorded in the PR body. | Parallel handoff. Reconcile with this folder before either documentation change merges. |
| [60](https://github.com/WB-DevWorld/AccessLobby/pull/60) | `feat/wordpress-connector` | Draft. | Historical connector handoff. The plugin in this tree is later. Do not merge the draft as the current plugin. |

Fast checks, theme, native PostgreSQL inspection, IAM smoke, and private IAM console passed on PR 139's run. The failure is the application-and-release job, which includes the image audit. PR 140 says the same IAM packages failed both pulls: `libc6` and `libc-bin`. This checkout pins both at `2.39-0ubuntu8.12` in:

- `infra/keycloak/runtime/expected-packages.tsv`
- `infra/keycloak/runtime/packages.lock.json`
- `infra/keycloak/runtime/runtime-packages.txt`
- `infra/keycloak/runtime/deb-files.sha256`

VERIFIED by search. The CVE identifier CVE-2026-136270 and the fixed version `2.39-0ubuntu8.13` are ATTRIBUTED to PR 140. This audit did not extract the scanner report. Do not claim the installed host is vulnerable or safe. The finding is about CI images built from these pins.

Earlier image-audit history in [CURRENT-WORK.md](../../CURRENT-WORK.md) names different packages (BusyBox `1.37.0-r31`, OpenSSL `3.5.9-r2`) on older heads. Those notes are not this failure. Do not "re-apply" the Alpine pin and call the glibc finding fixed.

## Open GitHub issues

VERIFIED with `gh issue list --state open` on 11 December 2026. Titles are abbreviated to the issue's own subject.

| Issue | Subject |
| --- | --- |
| [2](https://github.com/WB-DevWorld/AccessLobby/issues/2) | Repository bootstrap and branch protection. Still open even though a ruleset was observed in September. |
| [5](https://github.com/WB-DevWorld/AccessLobby/issues/5) | Durable identity and API qualification against PostgreSQL. |
| [6](https://github.com/WB-DevWorld/AccessLobby/issues/6) | Web sign-in, callback, and logout qualification. |
| [7](https://github.com/WB-DevWorld/AccessLobby/issues/7) | Immutable artifacts connected to isolated staging. |
| [8](https://github.com/WB-DevWorld/AccessLobby/issues/8) | POII adoption. |
| [9](https://github.com/WB-DevWorld/AccessLobby/issues/9) | DonLoft adoption. |
| [10](https://github.com/WB-DevWorld/AccessLobby/issues/10) | Production go/no-go, backup, restore, and rollback. |
| [11](https://github.com/WB-DevWorld/AccessLobby/issues/11) | Post-MVP identity and revocation backlog. |
| [12](https://github.com/WB-DevWorld/AccessLobby/issues/12) | Generic consumer registration and conformance. |
| [25](https://github.com/WB-DevWorld/AccessLobby/issues/25) | Account lifecycle and staging onboarding/logout. |
| [27](https://github.com/WB-DevWorld/AccessLobby/issues/27) | Identity clarity and UI reference alignment. |
| [29](https://github.com/WB-DevWorld/AccessLobby/issues/29) | Keycloak login, registration, and logout branding. |
| [44](https://github.com/WB-DevWorld/AccessLobby/issues/44) | First-party application onboarding and admission in staging. |
| [52](https://github.com/WB-DevWorld/AccessLobby/issues/52) | Installed PWA on mobile and remaining auth edge cases. |
| [59](https://github.com/WB-DevWorld/AccessLobby/issues/59) | WordPress connector across sites and external privacy gates. |
| [72](https://github.com/WB-DevWorld/AccessLobby/issues/72) | Operator console round 1. |
| [74](https://github.com/WB-DevWorld/AccessLobby/issues/74) | Operator round 2: person controls, lifecycle, activation jobs. |
| [76](https://github.com/WB-DevWorld/AccessLobby/issues/76) | Operator round 3: suspension, sessions, organization investigation, private IAM. |
| [85](https://github.com/WB-DevWorld/AccessLobby/issues/85) | Round 4 account, app, and audit features plus live qualification. |
| [90](https://github.com/WB-DevWorld/AccessLobby/issues/90) | Round 5 operator and account improvements with receipt participation. |

Issue 48 (desktop PWA) was not open in that list. Round 21's map says it stays closed within desktop scope. This audit did not re-read the issue body.

Do not close these because source or a partial staging note exists. [AGENTS.md](../../AGENTS.md) says implementation, CI, staging, and production evidence are separate. Umbrella and release issues stay open until their definition of done is met.

## Documentation drift

| Document | What it still says | What is newer |
| --- | --- | --- |
| [README.md](../../README.md) | "Current state (2026-09-29)." | Public API on 11 December 2026 reports `850c95a`. |
| [LIVE-ENVIRONMENT-FACTS.md](../../LIVE-ENVIRONMENT-FACTS.md) | Through 2026-09-29. API `936aae1`. | Useful as a historical preflight method. Not the current pin. |
| [docs/runbooks/release-checkpoint.md](../runbooks/release-checkpoint.md) | Protected observation 5 December 2026, source `8f63578`, IAM `26.7.4`. | Public API version is now `850c95a`. The checkpoint tells the reader to refresh it before promoting. That refresh was not done here. |
| [docs/production-readiness/README.md](../production-readiness/README.md) | Baseline main `3ac2df7` and live source `8f63578` in its opening sections. | Later commits and a newer public SHA exist. Read it as mission rules, not as today's pin. |
| [docs/ui/00-UI-IMPLEMENTATION-README.md](../ui/00-UI-IMPLEMENTATION-README.md) | Wave 1 is account, identity, and recovery. The same file says later routes exist. | Both sentences are intentional. Do not strip `/admin` or `/apps`. |
| [CURRENT-WORK.md](../../CURRENT-WORK.md) | Many paragraphs begin as if they were "current," then a newer paragraph was prepended. | Read from the top. Keep each paragraph's date. Round 23 is the latest product note under the 11 December handoff paragraph. |
| PR 140 implementation status | Says controlled staging is "GO for existing use only" from an 8–9 December operator return. | This audit verified public health only. It does not confirm that operator return. |

## Known incomplete behavior

- **Reference consumer callback 502.** Activation attempt 1 succeeded. The signed-in callback did not establish a local session. Cause UNKNOWN. Check the fixture's entry grant before blaming the callback. Do not requeue the job. LEDGER, release checkpoint.
- **Provider inspection is not a restore.** Round 23 records a passing owned TLS current-key HTTP 400 control, zero body retention, and no new provider call. The private refusal at `2026-12-04T22:45:38Z` stays history. Head and main qualification of that correction is still pending. No capture, restore, or installation follows from it. LEDGER. This audit did not call the provider.
- **Recovery rehearsal.** PR 140 says a disposable rehearsal restored both databases and then timed out before the API listened, and that API startup waits on issuer discovery for 5 seconds. ATTRIBUTED. `apps/api/src/auth.ts` does use `AbortSignal.timeout(5000)` for discovery. VERIFIED. The rehearsal result itself was not re-run.
- **Privileged MFA and IAM 26.8.2.** The helper targets the newer engine. Ordinary targeted recovery on installed `26.7.4` must not grow a dependency on that upgrade. LEDGER, round 22.
- **WordPress estate.** Email-collision refusal and a brand-new AccessLobby registration started from WordPress were NOT RUN in the estate note. Hybrid on, JIT and enforced off, unless a newer accepted host read says otherwise. This audit did not read the sites.
- **PWA mobile.** Android and iOS NOT RUN. Desktop result does not cover them.
- **Monitoring.** One delivered test was acknowledged. Full alert coverage and a measured incident are open. Do not send a second message.
- **Backup restore.** September isolated restore passed for that drill. Scheduled runs, measured RPO/RTO, and a current-provider restore are not accepted. LEDGER. Not re-tested.
- **Local PHP.** Several ledger entries say local PHP was NOT RUN while hosted PHP was required. Do not mark the plugin accepted from TypeScript tests.
- **BFCache.** Round 20 says the precondition did not occur in the available browser, so no speculative fix was made. Leave it unless you can reproduce it.
- **Mission remainder.** UNKNOWN. Do not calculate a new hour balance from chat.

## Technical debt

- `apps/api/src/main.ts` is the entire HTTP surface. It is intentional and large. Split it only with tests that cover every moved route. A drive-by module split will break the contract.
- `CURRENT-WORK.md` is a dense prepend-only ledger. Do not rewrite old paragraphs to match a new conclusion. Prepend a dated correction.
- Local `main` is 307 commits behind `origin/main`. Any command that diffs against local `main` is wrong.
- Uncommitted workstation files sit on this tree: `WORKSPACE-GUIDE.md`, Next-generated `apps/web/AGENTS.md` and `apps/web/CLAUDE.md`, and edits to `.gitignore`, `.cursor/rules/identity.mdc`, `AGENTS.md`, and `CURRENT-WORK.md`. Discarding them loses the workspace map. Committing `apps/web/AGENTS.md` without reading it will add a generated Next.js notice. The file says `next dev` rewrites it.
- `local-archive/` holds chats, exports, and an operations access note. It is gitignored. It is not the live source.
- `packages/` is declared in the workspace file and absent.
- Automatic staging install is narrower than "any green main." `guard_git` in `infra/operations/promote_staging.py` rejects a diff outside docs, current-work, web tests, selected public assets, and web CSS. Schema, API, IAM, and dependency changes need a new qualified baseline.
- The read-only qualification job is hard-bound to Compose ID `JmgbKJWsIDLQmmJ4aiC-3` and environment ID `CHKa4alsMLuQ9domokuKM`. The GitHub variable must match. A mismatch fails closed. It does not retarget itself.
- The promotion module docstring says Dokploy `0.31.1`. The September facts file says `0.30.7`. The installed version now is UNKNOWN.
- Two handoff efforts now exist. This package is `docs/cursor-handoff/`. PR 140 owns `docs/handoff/`. The paths do not overwrite each other. Agents still need one reading order before either set is treated as the only protocol.
- The structural test from PR 140 is not in this branch. Following only this package does not satisfy that test until the branches are combined on purpose.

## Risks if the next agent is careless

- Treating `850c95a` public health as proof that round-23 diagnostics, the qualification job, or IAM `26.8.2` are installed.
- Editing the enrollment policy or Dokploy from a laptop session. Protected writes belong to the serialized operator route.
- Copying a secret from `local-archive/sources/operations/` or from a private evidence JSON into Git.
- Reusing migration numbers `007` or `008`.
- Putting roles into the OIDC token or into `/v1/me`.
- Granting the reference consumer's in-memory `GRANTED_PERSON_IDS` pattern to a real peer.
- Waiving the image audit, force-pushing `main`, or deleting the evidence branch.
- Closing issue 10, 59, 72, 74, 76, 85, or 90 because a related PR merged.

## Failed or corrected approaches

See [DECISIONS_LOG.md](DECISIONS_LOG.md). The short list: email linking, social login as the account system, the external-preview migrations, late cookie deletion on logout, shared fixture budgets mistaken for production limits, and scanner waivers.

Round 16's first hosted UI failure and round 20's private-console CI failure are retained as unknown causes in the ledger. Do not invent a root cause from the symptom line. The later fixes added diagnostics. They did not declare those original failures explained.
