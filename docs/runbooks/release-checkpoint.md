# Release checkpoint and pause/resume

Begin with [AGENTS.md](../../AGENTS.md) and the [shared project memory](../handoff/README.md). Record the result in the [living tracker](../handoff/IMPLEMENTATION_STATUS.md) at handover. Preserve the separate evidence records below.

A checkpoint lets a second maintainer answer three questions from the repository and the protected operations record. What can the current cohort use? Which bytes are running? How do we recover and resume that exact scope?

## Find the audited release

After a successful main push, the immutable image publisher checks the five GHCR roles, verifies their source, runs the five-container inspection fixture and writes the validated release identity. Its final job appends these original JSON files to the dedicated Git branch `delivery/published-evidence`.

| File | What it establishes |
|---|---|
| `release-identity.json` | Source commit and tree, publisher runs and attempt, the five pinned GHCR references and their Linux/amd64 manifest/config identities |
| `audit-report.json` | Source-bound scanner result and findings. Its exact bytes must match `auditReportSha256` in the identity |
| `fixture-report.json` | Observations and scope from the five owned CI fixtures. The report records the host-rollout and production fields explicitly |

The publisher prints a commit-specific link only after reading back the three Git blobs. A retry for the same source/run/attempt must find identical bytes. Concurrent publications append on the latest ledger head. A conflicting packet or inaccessible branch fails the workflow. There is no credential, object storage path, installed user data or production approval in this packet. The packet retains the reports across Actions artifact expiry. Operations that require an original signed archive or a separately retained IAM artifact must still obtain those original bytes.

In a repository clone with read access, substitute the actual source, publisher run ID and publisher attempt from the link. Open the folder by its printed commit when reproducing an earlier decision.

```sh
git fetch origin refs/heads/delivery/published-evidence
packet="releases/$source/$publisher_run/$attempt"
git show "FETCH_HEAD:$packet/release-identity.json"
git show "FETCH_HEAD:$packet/audit-report.json" | sha256sum
git show "FETCH_HEAD:$packet/fixture-report.json"
```

The ledger is a branch in the AccessLobby repository. Protect it against force pushes and deletion through the repository rules. Include its refs and the named GHCR digests in the existing preservation policy. A digest in Git does not preserve the image layers if a registry administrator deletes them. The ledger begins with the first successful run of this publisher revision. Older retained evidence stays in its original location.

## Rehearse the checkpoint during a pause

The [Rehearse release continuity workflow](../../.github/workflows/rehearse-release.yml) runs Mondays at 08:23 UTC. An operator can also select it in Actions and use **Run workflow** on main. It reads the evidence branch, chooses the highest numeric publisher run and attempt retained there, verifies the three original Git blobs against the selected commit and rejoins their contents to the published source and tree. Its green result covers the retained evidence. Staging, image availability, restore and user experience have separate checks.

If the newest packet is incomplete or disagrees with its audit, repair the publisher failure and preserve the original run. The rehearsal reports a failure while the first machine-readable publication is pending. A historical report or older green packet cannot stand in for the missing result.

GitHub automatically disables scheduled workflows in a public repository after 60 days without repository activity. During a planned pause, the maintenance owner and deputy should confirm that the weekly run occurred, re-enable the workflow in Actions if needed and run it manually after resumption. Their independent backup and service checks continue on the normal schedule. [GitHub workflow inactivity rules](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows)

## Supported scope at the last protected observation

The operator return ending **5 December 2026 at 10:37:24 UTC** is the baseline below. Refresh it from the protected host before promoting a change. Use the existing canonical mission ledger and the owner's operation journal for deployment and human evidence. Do not change historical observations when a later test passes.

| Surface | Evidence available to a maintainer | Open scope |
|---|---|---|
| Existing staging API and web | Source `8f63578deb485a9457522f2b8ff0d4b89bb2c588`, API digest `sha256:0b9f19a0dfe2698308f21b80f2414a64aca30a1e65cf9af6f4512091dd556ada`, web digest `sha256:f6d9fce02f4d21a5dfd7528fefe8d4211c829b0870c95e005aa8dc1ffe0db7fb` | The later account, organization and session flows need their own installed, owned-client acceptance |
| IAM, operator and recovery | Installed 26.7.4 digest `sha256:e0e92a6697f8d022a8e96dbff6966f272687c32ff8637fa331a0fa8ec984653f` | Release-specific privileged access, native recovery and independent recovery custody remain open |
| Reference consumer | Activation job `9057fab6-36be-4ece-a58b-85fd8666f72b` succeeded at attempt 1. Four unauthenticated metadata/health reads passed | The earlier signed-in callback returned 502. A successful consumer session and the original failure cause remain unconfirmed |
| Operations | The dated protected return distinguishes object listing, inconclusive privacy results and owner-observed alert arrival | Trusted capture, version/privacy outcome, archive inspection, isolated restore, complete alert coverage and outage response remain open |
| Clients | Accepted desktop PWA work remains recorded in issue 48. WordPress has its own package, controlled sites and historical fixture results | Physical mobile remains under issue 52. A new WordPress package needs its own estate selection and acceptance |

Production remains **NO_GO** in this observation. The operator reported an unpublished qualification commit and a local ledger continuation. Preserve both through the existing authorized qualification route. The automated publisher handles build evidence only.

## Leave a usable increment

1. Pick one whole user or operator task. State the eligible cohort, peer, entry point, expected result and current limitations in the PR. Link the acceptance evidence when the task reaches that cohort.
2. Preserve the stable integration contract for existing people, local mappings, sessions and peer permissions. A partially built feature stays inaccessible or clearly scoped to the intended cohort. The server enforces that scope.
3. Keep exact installation pins, migration/checksum inventory, public issuer, explicitly chosen policy switches, compatibility and rollback decision in a versioned release record. Reference protected configuration by version or custody reference. Keep its values in the managed store.
4. Record both an accepted path and a meaningful denial or failure in the installed cohort. Include accessibility and degraded-network checks when the experience changes. Mark the lead or remaining gate if an authorized test person, device or operator is unavailable.
5. Record the backup capture intervals for identity, IAM and configuration, original integrity evidence, isolated restore result and measured recovery time. Record the last valid previous release and whether rollback requires both old binaries and database restoration.
6. Append the observed host result and user/operator acceptance to the canonical qualification record. Label build, published, installed, accepted and production disposition independently. Use the publisher link as the build input.

## Pause and resume with a second operator

Before calling a live slice independently supportable, identify the on-call owner and deputy and record the support window, renewal dates, last reliable backup and the next scheduled restore exercise in the protected handover. Give the deputy independent access to registry, DNS/TLS, Dokploy and recovery material through the existing custody process. A working AccessLobby session alone cannot be the only route to recover AccessLobby. During a pause, keep the agreed backup, certificate/domain renewal, alert response, capacity and dependency maintenance active for the supported environment.

The deputy starts from a fresh checkout, resolves the audit packet, compares the installed service digests to the selected releases, obtains current configuration references through custody and performs the approved isolated restore and controlled login. Record the UTC time, result, commit-scoped evidence, operator and next unresolved test. Resume from that unresolved step after checking current pins, data, first-party policies and the canonical ledger for concurrent work. A missing prerequisite stays marked open. Preserve accepted activations, deduplication receipts and existing WordPress links when resuming.

See the [product integration contract](../integration-contract-v0.1.md), [protected operations procedure](production-operations.md), [recovery procedure](recovery.md) and [canonical mission](../production-readiness/README.md).
