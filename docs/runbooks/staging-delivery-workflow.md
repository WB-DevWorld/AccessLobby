# Continuous delivery to the existing AccessLobby staging service

> **Since 21 December 2026** staging installs itself from a GitHub-hosted runner after every publication. Start with [how it works](staging-auto-promotion.md); the private runner and policy steps on this page describe the earlier design.

A successful main publication produces immutable images, their audited release identity and a durable publication record. The **Promote audited staging application** workflow verifies the exact publisher attempt on a GitHub-hosted runner. Every verified identity is usable for release planning even when automated installation is paused. The workflow can install the first-party API and web within the enrolled staging compatibility policy. The reference consumer, WordPress estate, IAM engine changes and production have independent selection and acceptance.

## Enroll once

1. Complete and record the two-database and configuration recovery rehearsal, an independently usable operator recovery route, and compatibility qualification for the first staging candidate. Capture the current running release and durable Compose settings. Follow [Staging automatic promotion](staging-auto-promotion.md) for the protected policy, journal, exact Dokploy version and host prerequisites. The [December checkpoint](release-checkpoint.md) recorded `8f63578`. Later [staging evidence](../handoff/IMPLEMENTATION_STATUS.md) reported `850c95a`. Both are historical. Verify the actual installed baseline and qualify the gap to the selected candidate before the first installation. An audited image alone cannot establish compatibility.
2. In GitHub, create the **accesslobby-staging** environment, limit it to the **main** branch, and configure its deployment protection rules. A reviewer is useful for initial enrollment and operator-led releases. Requiring a reviewer for every future release makes that stage approval-based. Unattended releases require the owner to enable the qualified scope and select an environment policy permitting it. Never enroll production in this workflow.
3. Provision the organization runner group **accesslobby-staging-deployment** and a runner with label **accesslobby-private-staging**. Set repository access to this repository and *workflow access* to this exact entry:

   `WB-DevWorld/AccessLobby/.github/workflows/promote-staging.yml@refs/heads/main`

   Use a disposable execution workspace, an owned private route to Dokploy, restricted host observation and persistent protected policy/journal outside the workspace. Provide Git, Python 3, bash, GitHub CLI, jq, sha256sum, the qualified Docker observation tool and trusted TLS roots. Allow outbound Actions runner, repository checkout and artifact endpoints, the GitHub API, the enrolled private Dokploy origin and the existing public staging origins. General-purpose and pull-request runners must have no access to this group, state or deployment credential. In a public repository, a label or environment name alone does not isolate runner execution. If the organization cannot enforce workflow-scoped group admission, leave the switch disabled. Use a separately reviewed private deployment repository/controller with equivalent admission before connecting the host.
4. Protect `refs/tags/accesslobby-staging-*` against updates/deletions. Allow the trusted pin job to create a new tag. Reserve the same prefix from branch creation to prevent branch/tag ambiguity. Disable competing auto-deploy webhooks, plans and other writers for the enrolled service. Keep the manual private operator process available for recovery, coordinated through the same operational lock.
5. Under the **accesslobby-staging** environment, store secrets `DOKPLOY_ORIGIN` (exact private HTTPS control plane) and `DOKPLOY_STAGING_COMPOSE_ID` (existing Compose service; both are hidden from public logs that way) and variable `ACCESSLOBBY_STAGING_POLICY` (absolute protected policy path on that runner). Store a dedicated service credential as environment secret `DOKPLOY_API_KEY`. Grant it the minimum existing staging project/Compose roles that support the adapter and confirm its effective scope against the installed Dokploy version. Keep it out of issues, chats, workflow inputs, shell command arguments and Git. GitHub's environment secret editor or `gh secret set DOKPLOY_API_KEY --env accesslobby-staging --repo WB-DevWorld/AccessLobby` accepts the value privately.
6. After this change reaches main and its new publisher succeeds, choose **Actions → Promote audited staging application → Run workflow** on **main**. Enter the successful **Publish immutable images** run ID and its attempt. Leave both manual options off for the hosted candidate check. It must verify source, tree, publisher provenance and the archived release identity. A publication made before the new artifact existed cannot be promoted by this workflow.
7. Set repository **variable** `ACCESSLOBBY_STAGING_CD_ENABLED=true` only after enrollment. With the switch enabled, eligible new publisher completions advance automatically. To install an already published current main, use the same dispatch with **promote** selected. A missing switch still permits candidate verification. The Dokploy key alone enables no release.

## Bind approval to the rehearsal

Keep the operator's recovery result or evidence index as a private file (up to 8 MiB), with the underlying database and configuration evidence in the approved recovery store. Write the compatibility approval as a private JSON file (up to 64 KiB). Use the approved tested values below and hash both files into the enrollment policy. The file records the operator's decision after completing the rehearsal.

| Approval fields | Value |
| --- | --- |
| `contract`, `target`, `accepted` | `accesslobby.staging-qualification.v1`, `staging`, boolean `true` |
| `source`, `tree` | Full compatible source SHA and its Git tree |
| `composeId`, `environmentId`, `configurationFingerprint` | Values from the independently identified staging service and private enrollment snapshot |
| `retainedPins` | Copy of the approved `preserve` map with immutable IAM and gateway references |
| `applicationImages` | Object with `api` and `web` digest references from the qualified publication |
| `recoveryEvidenceSha256` | SHA-256 of the operator's protected recovery record |

The controller joins the approval file to staging, the frozen configuration, the qualifying source and tree, and the recovery record. The qualifying source must use the rehearsal's exact API and web references. Only the documented compatible path changes can advance from that source automatically. Renew the approval for a change in runtime contracts, configuration or retained components. If only a failed publishing job was retried and the current attempt has no matching release-identity artifact, rerun the publisher in full before selecting it.

## Choose one manual mode

| `qualify_private` | `promote` | Effect after successful candidate verification |
| --- | --- | --- |
| Off | Off | Hosted candidate verification only. |
| On | Off | Private read-only comparison. No pin or installation, including when automatic delivery is enabled. |
| Off | On | Pin and installation are eligible only with the delivery switch enabled and the enrollment gates satisfied. |
| On | On | Invalid request. The hosted candidate job fails before checkout or private access. |

An automatic publisher completion never selects private qualification. The installation switch still governs automatic pinning and installation. Keep it off during enrollment.

## Interpret a private qualification

Use the authorized staging environment on main after runner enrollment. The private runner rechecks artifact bytes, the checkout, current main and the successful publisher attempt after waiting. The adapter requires the exact HTTPS origin from the protected policy and a private `stateDirectory` before contacting Dokploy. A mismatch stops the check before any credentialed request.

The adapter makes one `compose.one` request for the enrolled service. It checks the target, settings fingerprint, explicit policy flags and retained IAM and gateway references. It compares the Git reference, source and all image pins with the last accepted baseline, then rereads the baseline to detect a concurrent change.

- **Bootstrap** applies only before the first recorded promotion, with no journal or retained installation record in the protected state directory.
- **Journal** requires an installed `promotion.json`, an identical `installed-<source>.json`, and the corresponding source tag and Git tree. The full checkout must contain a lightweight tag pointing directly at the installed commit with no same-name remote branch. An interrupted promotion, missing record or unexplained drift requires private reconciliation. Preserve all records. Never discard the journal to make a check pass.
- **Same release** (`same_release`) requires the publisher's API and web images to match the installed pins exactly.
- **Newer publisher** (`newer_publisher`) requires the installed revision to be a Git ancestor of the selected publisher. The installed service still has to match its own recorded baseline. A divergent, older or unresolved source fails the comparison.

The receipt reports public source revisions, comparison categories and status. It excludes host and service identifiers, image references, configuration hashes, raw environment values and credentials. A pass describes durable configuration at observation time. It cannot establish running container identity, grant deployment approval or substitute for recovery and compatibility evidence. Inspect an unexpected result privately without changing the service.

## Follow an installation

* **Candidate** binds the latest source and tree to the exact run/attempt and immutable image references. An older run, a failed run, a fork, or a different tree refuses before a private job.
* **Private qualification** is an independent manual check described above. It uses the protected staging runner with contents and actions read permissions. It creates no release tag and cannot request a deployment.
* **Pin** creates or reads a lightweight tag named `accesslobby-staging-<full-sha>`. Conflicting tags are refused. This job runs without Dokploy access.
* **Install** runs in the protected environment and serializes writes to the existing staging service. It rechecks main, tag, artifact bytes and publisher attempt after waiting. The adapter joins the approved host policy to the actual current installation, journal, frozen component pins and selected application images, then verifies a completed deployment and runtime. An ambiguous response requires private journal reconciliation. The detailed installation history stays with the authorized operator. The uploaded installation receipt exposes only the public source/tree, target, decision and categorical status.
* **Public readback** runs from a separate hosted runner after a successful host observation. It checks the expected API revision, issuer, public web, PWA worker and protected-page cache headers. It produces a separate public HTTP report for that exact revision. A subsequent deployment may supersede a completed installation before this independent read; compare both receipts to that revision. User, operator, WordPress and physical-device acceptance continue to require their actual clients.

## Read the release report

Every run ends with a **report** job. Its verdict is on the run's summary page and in the artifact `accesslobby-release-report-<run>-<attempt>`. A green run is not a verdict.

| Verdict | Meaning | Next step |
| --- | --- | --- |
| `no_candidate` | No release was selected, for example because a newer commit landed | None if a newer run exists |
| `candidate_only` | Built and audited. The install was skipped | Check the delivery switch, or whether a newer release replaced it |
| `install_unconfirmed` | The install's evidence is missing | Read the install job, then what staging runs |
| `install_failed` | The install failed | The detail column has the reason code |
| `evidence_mismatch` | A receipt is about another release, target or time, or a running image differs | Treat the release as unproven and inspect staging privately |
| `running_unconfirmed` | Installed, but the running containers could not be read | Check the Dokploy key's permission to read containers |
| `journey_failed` | A sign-in or connected-app check failed | Try a sign-in yourself, then fix forward |
| `journey_pending` | Installed and running. No full fresh sign-in is proven | The **sign-in** job signs in after each install once a [test account](public-uptime.md) is stored. Opening a connected app is not automated yet, so this is the best verdict today |
| `verified` | All of the above are proven for this exact release | None |

While a release installs, `probe_downtime.py` samples the sign-in service, API and website every two seconds. The report shows each one's longest outage as an upper limit against the 90-second budget the owner accepted. "Inconclusive" means the start or the recovery was not seen. This times the services, not a person's sign-in, and does not change the verdict.

The report holds revisions, run numbers and fixed codes only. It never authorizes a deployment. A release installed by hand has no report; record it in `docs/handoff/STATUS.md`. To classify an older run, save its run and jobs JSON with `gh api` and pass them as `--run` and `--jobs`.

## Time a deployment

Run **Time a staging deployment** on main by hand (`staging-deploy-timing.yml`). It uses the automatic installer's backups, pinning, checks and lock. It starts only when main's newest commit is the installed release and no CI, publish or install run is under way on main. Agree the time with whoever is testing on staging.

- **no-change** deploys the installed release again.
- **rollback** goes back to the release you name and then forward again, so one run gives a rollback sample and a change sample. Both releases need the merge of PR 245 and identical `infra/keycloak`, `infra/iam-gateway`, Compose files and migrations. Any other pair is refused, because going back could need a database restore.

The audit's set needs three runs of each. The summary gives each service's longest outage against the 90-second budget. It does not prove a sign-in: after a rollback, sign in and open one connected app yourself until a test account does it.

If the step back ends as `queued_outcome_unconfirmed`, the run waits up to five minutes for that deployment to end before going forward. If the step forward fails, staging stays on the earlier release and the run is red. Read the Dokploy deployment, then run **Promote audited staging application** with **promote** selected.

## Pause and resume

Set `ACCESSLOBBY_STAGING_CD_ENABLED=false` to pause **new** promotions while CI and durable publication continue. Check GitHub Actions for any installation already queued, waiting for approval or in flight. Stop a queued job before host mutation, or allow/reconcile an in-flight deployment with its private journal before another writer takes over. Snapshot the last installed receipt and reference; retain the qualified private recovery/operation evidence under its custody controls. Rotating or revoking a key is an independent containment operation. To resume, verify the current host, journal, recovery evidence, tool compatibility and source against the selected cohort before turning the switch back on.

For a missed completion or superseded run, dispatch the successful **current-main** publisher attempt explicitly. A repeated, already-installed release gets a fresh readback. A different publication for the same source or an uncertain prior write requires reconciliation. If GitHub's run artifact has expired, the durable evidence remains available for audit; obtain a fresh successful publication/qualification for automatic installation. Never transplant an artifact from another run.

## Verify changes locally

Run `python3 -m unittest discover -s infra/scripts -p test_staging_candidate.py` for source, role, digest, stale-run and publisher refusal paths, plus the adapter's fake-control-plane tests. `python3 -m unittest discover -s infra/operations -p 'test_*.py'` includes the private-qualification workflow policy tests. Run actionlint on `.github/workflows/promote-staging.yml` with the repository label configuration. A successful hosted verification with **promote** off is the next end-to-end test. A successful first controlled installation with private and hosted readbacks is the evidence for switching to routine delivery.

[GitHub environment protection](https://docs.github.com/en/actions/concepts/workflows-and-actions/deployment-environments) · [Runner group workflow restrictions](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/manage-access) · [Dokploy API](https://docs.dokploy.com/docs/api)
