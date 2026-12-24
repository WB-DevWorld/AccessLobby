# Dependency updates

[Dependabot](../../.github/dependabot.yml) opens update pull requests at 03:00 UTC, each kind on its own weekday: packages on Monday, base images on Tuesday, actions and lint tools on Wednesday, PostgreSQL and the WordPress connector on Thursday. Security fixes arrive as soon as GitHub publishes them. New versions wait 7 days (Node and nginx images 3 days) before Dependabot proposes them, so a bad release is usually withdrawn first. Security fixes do not wait.

## What may merge without a person

Merge a pull request without asking only when **all** of these hold:

1. Dependabot opened it and wrote every commit on it. Read this from the GitHub API: `user.login` is `dependabot[bot]`, the head repository is ours and every commit is verified. A branch name or a commit author's name proves nothing, because anyone can choose them.
2. Its branch is `dependabot/npm_and_yarn/patch-…` or `dependabot/github_actions/patch-…`. Those groups hold patch releases only.
3. It changes only `package.json` files, `pnpm-lock.yaml` or files in `.github/workflows/`.
4. Every check on its latest commit passed, including `verify` and `iam-smoke`.
5. The last finished `Promote audited staging application` run on main passed. The merge queue itself waits for the newest one ([DEL-002](../handoff/DECISIONS_LOG.md#del-002)).

A scheduled Claude task checks this once a day and adds every eligible pull request to the merge queue ([DEL-001](../handoff/DECISIONS_LOG.md#del-001)) together, so a day's updates land as one batch. Staging then backs up and installs main's newest commit once. If a person or another agent has asked to hold merges, the task waits until the next day. **It never installs production.**

The task merges with its own GitHub access, not a workflow token. GitHub starts no CI or publish run for a merge requested with a workflow's `GITHUB_TOKEN`, so an auto-merge workflow would leave main untested and unpublished.

## Everything else

| Update | What to do |
| --- | --- |
| Security group | Handle the same day. Read the advisory, confirm the checks and merge as a normal reviewed change. |
| `minor` groups, lint tools, WordPress connector | Read the release notes, then merge as a normal reviewed change. |
| Node or nginx version | Read the release notes: Node often ships security fixes as a normal release, and Dependabot does not mark them. Update `NODE_VERSION` or `NGINX_VERSION` in `infra/scripts/container_image_audit.py`, then `SCANNER_HELPER_SHA256` in `published_container_image_audit.py`. For Node, also update `node-version` in the workflows and the runtime smokes and their tests. CI fails until these agree. The Dockerfiles also install OpenSSL and BusyBox rebuilds from one Alpine release: when the base moves to another Alpine release, move those packages with it (`NODE_ALPINE`), or they replace newer files with older ones. |
| Same version, new image digest | A rebuilt base image. No guard to change. |
| Keycloak | Follow the [IAM upgrade runbook](iam-security-upgrade.md). Its database migrates on first start. Check whether the new image still needs the `packages` stage that removes NSS and SQLite ([IAM-PATCH-002](../handoff/DECISIONS_LOG.md#iam-patch-002)). |
| Red Hat UBI (`/infra/keycloak`) | Build tool only; it never ships. Merge as a normal reviewed change. |
| PostgreSQL | Copy the new reference to every file that `infra/operations/test_postgres_image.py` names. Add the old reference to `PREVIOUS_POSTGRES_IMAGES`, and the old version to `ARCHIVE_VERSIONS`. Read the release notes for reindex steps. Back up before installing. |
| HAProxy, etcd and Patroni (three-server production) | Dependabot proposes patch releases only. Plan a minor version as its own change: etcd moves one server at a time. Any change to `compose.production-*.yaml` or `infra/production` needs `infra/scripts/three_server_rehearsal.py` to pass before it merges. |
| Major versions | Dependabot does not propose them. Decide each one on its own. |
