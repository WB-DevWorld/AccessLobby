#!/usr/bin/env python3
"""Install the release just published from main on the AccessLobby staging service.

Runs on a GitHub-hosted runner in the `accesslobby-staging` environment, right
after a successful publication of the current main commit (decision STG-CD-001).
Order: check the target, back up both databases off-host, pin the release's four
images and its source tag, deploy, then check the public site. It never rolls
back by itself and never touches production: the public origins it accepts are
the staging ones only.

The run log is public. Print result codes and Git revisions only, never the
service's identifiers, environment or Dokploy responses.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import sys
import time

import promote_staging as release
from inspect_deployment import SHA, parse, reference
from ops_core import OpsError, run_tool, timestamp

need = release.need
DATABASES = ("iam-db", "identity-db")
PINS = tuple(release.KEYS.values())
# Staging runs with these on (MFA-001; moving an app out of a company; RET-001). To turn one
# off there, change its value here. Removing a name leaves the last value in place.
SWITCHES = {"OPERATOR_MFA_REQUIRED": "true", "APPLICATION_MOVES_ENABLED": "true",
            "FINISHED_RECORD_REMOVAL_ENABLED": "true"}
BACKUP_TIMEOUT = 300
ACCOUNT = re.compile(r"[A-Za-z0-9._%+@-]+")


def sign_in_check_accounts(value):
    """The stored test accounts' usernames, for the role that skips SIC-001's checks.

    Comes from repository secrets and goes only into the service's private settings."""
    names = [name.strip() for name in (value or "").split(",") if name.strip()]
    need(all(ACCOUNT.fullmatch(name) for name in names), "sign_in_check_accounts_invalid")
    return ",".join(names)


def check_service(row, compose_id):
    """Refuse anything but the enrolled staging service in its reviewed shape."""
    need(isinstance(row, dict) and row.get("composeId") == compose_id
         and row.get("composeType") == "docker-compose"
         and row.get("composePath") in ("compose.dokploy.yaml", "./compose.dokploy.yaml")
         and row.get("autoDeploy") is False and row.get("isolatedDeployment") is False
         and row.get("composeStatus") in ("done", "idle", "error"), "staging_target_mismatch")
    field = release.branch_field(row)
    values, _ = release.dotenv(row.get("env"), {})
    need(values.get("WEB_BASE_URL") == release.WEB and values.get("OIDC_ISSUER") == release.ISSUER
         and values.get("IAM_PUBLIC_ORIGIN") == release.ISSUER.split("/realms/")[0], "staging_origins_required")
    need(all(values.get(key) in ("true", "false") for key in release.POLICY_FLAGS),
         "explicit_realm_and_operator_policy_required")
    for role, key in release.KEYS.items():
        reference(role, values.get(key))
    need(SHA.fullmatch(values["GIT_SHA"]), "durable_source_invalid")
    return field, values


def moment(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def back_up(call, compose_id, now=lambda: datetime.now(timezone.utc)):
    """Run the service's own off-host backup of each database and confirm it."""
    rows = call("compose.one", {"composeId": compose_id}).get("backups")
    need(isinstance(rows, list), "database_backups_required")
    chosen = {}
    for row in rows:
        if row.get("enabled") is True and row.get("databaseType") == "postgres" and row.get("serviceName") in DATABASES:
            chosen.setdefault(row["serviceName"], row["backupId"])
    need(set(chosen) == set(DATABASES), "database_backups_required")
    # A minute of tolerance for clock differences between the two machines.
    started = now() - timedelta(minutes=1)
    for service in DATABASES:
        call("backup.manualBackupCompose", {"backupId": chosen[service]}, write=True, timeout=BACKUP_TIMEOUT)
    after = {row.get("backupId"): row for row in call("compose.one", {"composeId": compose_id}).get("backups") or []}
    for service in DATABASES:
        runs = [run for run in after.get(chosen[service], {}).get("deployments") or []
                if moment(run["createdAt"]) >= started]
        need(runs and all(run.get("status") == "done" for run in runs), "database_backup_failed")


def is_ancestor(older, newer):
    run_tool(["git", "merge-base", "--is-ancestor", older, newer], timeout=30)


def smoke(source, attempts=4, pause=20):
    for attempt in range(1, attempts + 1):
        try:
            return release.public_readback(source)
        except OpsError:
            if attempt == attempts:
                raise OpsError("public_check_failed_after_install") from None
            time.sleep(pause)


def pins_for(source, images):
    return {"GIT_SHA": source, **{key: images[role]["reference"] for role, key in release.KEYS.items()}, **SWITCHES}


def add_missing_switches(text):
    """Append a switch the service has never had. Only names in SWITCHES, never a pin."""
    values, _ = release.dotenv(text, {})
    for name in SWITCHES:
        if name not in values:
            text += name + "=" + SWITCHES[name] + "\n" if text.endswith("\n") else "\n" + name + "=" + SWITCHES[name]
    return text


def deploy(call, compose_id, row, source, wanted, *, backup=back_up, await_job=release.wait_for_job, check=smoke):
    """Back up, pin, deploy once and check. The caller decides whether `source` may be installed."""
    args = {"composeId": compose_id}
    field, tag = release.branch_field(row), release.TAG_PREFIX + source
    need(call("patch.byEntityId", {"id": compose_id, "type": "compose"}) == [], "compose_patches_require_review")
    release.refuse_leftovers(call, row)
    release.idle_deployment_boundary(call, compose_id)
    backup(call, compose_id)
    # Someone may have deployed by hand during the backup.
    prior = release.idle_deployment_boundary(call, compose_id)
    again = call("compose.one", args)
    need(again.get("env") == row["env"] and again.get(field) == row[field], "concurrent_configuration_change")
    _, env = release.dotenv(add_missing_switches(row["env"]), wanted)
    call("compose.update", {**args, field: tag, "env": env}, write=True)
    saved = call("compose.one", args)
    need(saved.get("env") == env and saved.get(field) == tag, "durable_configuration_readback_failed")
    response = call("compose.deploy", {**args, "title": "AccessLobby staging " + source}, write=True)
    need(isinstance(response, dict) and response.get("success") is True, "queue_receipt_ambiguous")
    await_job(call, compose_id, prior, source)
    check(source)


def install(call, compose_id, source, images, *, refs=release.git_refs, ancestor=is_ancestor,
            backup=back_up, await_job=release.wait_for_job, check=smoke):
    args = {"composeId": compose_id}
    row = call("compose.one", args)
    _, values = check_service(row, compose_id)
    try:
        refs(source)
    except OpsError as exc:
        # A newer merge landed while this run waited. Its own run installs it.
        if exc.code == "stale_main_or_tag":
            return "superseded"
        raise
    wanted = pins_for(source, images)
    # A switch added since the last install is not there yet; everything else must be.
    current = {key: values.get(key) if key in SWITCHES else values[key] for key in wanted}
    if current == wanted and row.get("composeStatus") == "done":
        check(source)
        return "already-installed"
    try:
        ancestor(current["GIT_SHA"], source)
    except OpsError:
        raise OpsError("installed_release_is_not_an_ancestor") from None
    deploy(call, compose_id, row, source, wanted, backup=backup, await_job=await_job, check=check)
    return "installed"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("identity", "source", "tree", "receipt"):
        parser.add_argument("--" + name, required=True)
    args = parser.parse_args()
    receipt = {"contract": "accesslobby.staging-autoinstall.v1", "target": "staging",
               "productionAuthorized": False, "status": "failed"}
    try:
        origin, key = os.environ.get("DOKPLOY_ORIGIN", ""), os.environ.get("DOKPLOY_API_KEY", "")
        compose_id = os.environ.get("DOKPLOY_STAGING_COMPOSE_ID", "")
        need(key and os.environ.get("GITHUB_TOKEN"), "protected_credentials_required")
        need(re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]+)?", origin), "invalid_control_plane_origin")
        need(release.DOKPLOY_ID.fullmatch(compose_id), "staging_target_mismatch")
        need(SHA.fullmatch(args.source) and SHA.fullmatch(args.tree), "full_revision_required")
        receipt.update(source=args.source, tree=args.tree)
        accounts = sign_in_check_accounts(os.environ.get("SIGN_IN_CHECK_ACCOUNTS"))
        if accounts:
            SWITCHES["IAM_SIGN_IN_CHECK_ACCOUNTS"] = accounts
        images = release.release_data(parse(Path(args.identity).read_bytes()), args.source, args.tree)

        def call(method, params, *, write=False, timeout=15):
            return release.control(origin, key, method, params, write=write, timeout=timeout)
        receipt["status"] = install(call, compose_id, args.source, images)
    except OpsError as exc:
        receipt["reason"] = exc.code
    except (OSError, KeyError, TypeError, ValueError, AttributeError, IndexError):
        receipt["reason"] = "invalid_input_or_unavailable_dependency"
    receipt["observedAt"] = timestamp()
    with Path(args.receipt).open("x") as output:
        json.dump(receipt, output, sort_keys=True)
    print(json.dumps(receipt, sort_keys=True))
    return int(receipt["status"] == "failed")


if __name__ == "__main__":
    sys.exit(main())
