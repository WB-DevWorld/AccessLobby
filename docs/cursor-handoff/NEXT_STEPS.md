# Next steps

Read [README.md](README.md) and [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) first. Re-check every item against GitHub and the public health endpoint before starting it. If it is already done, skip it and say what you observed.

## Suggested first task

**Reconcile the open gates before writing product code.**

1. Run the SESSION START commands in [README.md](README.md).
2. Confirm [PR 139](https://github.com/WB-DevWorld/AccessLobby/pull/139) and [PR 140](https://github.com/WB-DevWorld/AccessLobby/pull/140) still match the SHAs in the handoff. If either moved, read the new head before editing.
3. Do not start a second handoff system and do not start a second IAM-package fix until you have compared this folder with PR 140 and compared `infra/keycloak/runtime/` with the latest failed audit.

That comparison is the first action. The first code change, if the owner wants engineering to continue, is task E1 below, on its own branch.

## Sequence

Dependencies run downward. Do not skip a gate because a later task looks more useful.

| ID | Task | Depends on | Pass condition | Stop if |
| --- | --- | --- | --- | --- |
| D0 | Re-read this package, `CURRENT-WORK.md`, and the contract. Confirm public `/health/live` version. | Nothing | You can name the checkout SHA, `origin/main`, and the public version without guessing. | The workspace is not this AccessLobby checkout. |
| D1 | Reconcile `docs/cursor-handoff/` with PR 140's `docs/handoff/` protocol. Keep one reading order, H-001, and M-001. The folders no longer share filenames. Add the structural test only when `AGENTS.md` and the tool files match what the test asserts. | D0 | A reader can find every handoff file from `README.md`, and a merge does not delete either protocol. | You would have to overwrite the other branch's evidence to make the files match. Record the conflict instead. |
| E1 | Fix the IAM image audit on a **new branch from current `origin/main`**, not by folding a package bump into PR 139's qualification diff. Follow `infra/keycloak/runtime/README.md`. Update the lock, expected package list, checksums, and runtime tests together. | D0. D1 can proceed in parallel if the files do not overlap. | `verify_lock.py` and runtime tests pass locally, and a new exact-SHA five-image audit is clean without a scanner waiver. | A fix already exists on another branch. Stop and review that branch. |
| E2 | Rebase or retarget PR 139 onto the SHA that has a clean audit, then re-read the qualification diff. | E1 merged or otherwise green on the base you use. | Hosted CI required checks pass. The job still cannot run from `pull_request`, does not depend on the pin job, and does not call a mutating Compose operation. | The rebase changes promotion behavior. Review that separately. |
| E3 | Dispatch `qualify_private` only from `main`, with promote left off, after the workflow file is on `main` and the runner enrollment exists. | E2 on `main`, plus the enrollment in the delivery runbook. | The receipt matches the enrolled Compose ID, source, API image, web image, IAM pin, and gateway pin, and contains no credential. | Any mismatch. Do not "correct" the live service to match the file. |
| A1 | Refresh the release checkpoint from the protected host for source `850c95a` or whatever public health reports at that time. Record digests, migration versions, IAM version, and worker state. | An authorized operator session. Not a public health check. | The checkpoint names the bytes that are actually running, and the 5 December `8f63578` row stays as history. | You lack the private route. Leave the checkpoint unchanged and say so. |
| A2 | Qualify installed journeys that issues 6, 25, 44, 72, 74, 76, 85, and 90 still require, on the revision A1 names. | A1 | Each issue gets a `Relates to` note with the remaining gate, or a real close only if its definition of done is fully met. | The test would send mail, requeue activation, or change a grant. Stop and ask. |
| A3 | Diagnose the reference-consumer 502 without a new activation. | A1, and the owner-managed entry grant for that fixture. | A current callback either succeeds with a local denial of an ungranted resource, or fails with a known categorical cause. | You are about to requeue job attempt 1. |
| A4 | WordPress estate gates under issue 59, including the NOT RUN collision and new-registration cases, on a backed-up training site. | A current package selection. Not draft PR 60. | Hybrid stays as accepted. JIT and enforced mode stay off unless the runbook for that site says to change them. Mappings and orders are preserved. | The site is production or the backup is missing. |
| A5 | PWA issue 52 on Android and iOS, using the owner checklist. | A known installed web digest. | Devices that were not tested stay `NOT RUN`. | You only have a desktop screenshot. |
| O1 | Recovery rehearsal in isolation: both databases, matching issuer, login, and rollback. | A disposable environment. The 5-second discovery timeout is expected. | [docs/runbooks/recovery.md](../runbooks/recovery.md) has timings for that drill. | The lab needs live credentials. |
| O2 | Current-provider backup privacy, integrity, and isolated restore. | The existing off-host runbooks. | A new inspection does not reuse an older HTTP 400 as a pass, and does not send a second monitoring mail. | The tool would write to the live bucket. |
| P1 | Production decision for issue 10. | A1–A3, O1, O2, and a consumer that is actually deployed and accepted. | A written go or no-go that cites those records. Default remains no-go. | Any of those records is missing. |

POII and DonLoft (issues 8 and 9) stay blocked on those products existing. Do not scaffold them inside this repository.

## What not to do next

- Do not deploy `135b692` because the public site is up.
- Do not bump `libc6` in only one of the four runtime files.
- Do not waive the audit, pin a floating apt suite, or copy a Debian package into Git without the lock process.
- Do not merge PR 140 and this folder blindly.
- Do not close issue 10.
- Do not use local `main` as the diff base.
- Do not read or commit `local-archive/sources/operations/`.
- Do not open `C:\Users\Jane\Desktop\Learning 2026\AccessLobby`.

## If the user says only "continue"

Do D0, then D1 if the handoff files are still the conflict, otherwise E1 if the image audit is still red and no other agent has a fix branch. Stop after that task's pass condition. Update [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) and prepend [CURRENT-WORK.md](../../CURRENT-WORK.md). Leave the live environment alone.
