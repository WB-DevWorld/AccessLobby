#!/usr/bin/env python3
"""Timed staging deployments for the release timing set (audit item EX02).

  no-change  deploys the installed release again.
  rollback   goes back one release, then forward again. The way forward counts
             as a "change" sample.

This is the only path that installs an older release, and only for a pair that
shares its sign-in settings, Compose files, migrations and database engine, so
no backup needs restoring. The automatic installer still refuses to go back.
Uses that installer's backup, pinning, deployment and checks. Staging only.
The log is public: print result codes, revisions and seconds only.
"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

import probe_downtime
import promote_staging as release
import staging_autoinstall as auto
from inspect_deployment import SHA, parse
from ops_core import OpsError, run_tool, timestamp

need = release.need
# From this commit on, staging runs operator two-step (MFA-001). An older
# reconciler refuses the sign-in flow that this one creates.
OLDEST = "5422d5c0ea6181d7da4467bb2e66cc0a72316619"
SAME = ("infra/keycloak", "infra/iam-gateway", "compose.dokploy.yaml", "infra/compose.production.yaml",
        "apps/api/migrations")
EVIDENCE = "refs/remotes/origin/delivery/published-evidence"


def git(*args):
    return run_tool(["git", *args], timeout=60).decode().strip()


def published(source):
    """The latest audited publication of a release, from the evidence branch."""
    paths = [path for path in git("ls-tree", "-r", "--name-only", EVIDENCE, "releases/" + source + "/").splitlines()
             if path.endswith("/release-identity.json")]
    need(paths, "published_evidence_required")
    newest = max(paths, key=lambda path: tuple(int(part) for part in path.split("/")[2:4]))
    return release.release_data(parse(git("show", EVIDENCE + ":" + newest).encode()), source, git("rev-parse", source + "^{tree}"))


def pinned(source):
    """The release tag must name exactly this commit, with no branch in its place."""
    tag = release.TAG_PREFIX + source
    need(git("for-each-ref", "--format=%(refname) %(objecttype) %(objectname)", "refs/tags/" + tag,
             "refs/remotes/origin/" + tag) == "refs/tags/" + tag + " commit " + source, "release_tag_required")


def reversible(previous, installed, oldest=OLDEST):
    """Refuse a pair where going back would need more than the older images."""
    need(SHA.fullmatch(previous) and previous != installed, "previous_release_required")
    need(SHA.fullmatch(oldest), "oldest_reversible_release_not_set")
    for older, newer in ((oldest, previous), (previous, installed)):
        need(subprocess.run(["git", "merge-base", "--is-ancestor", older, newer], capture_output=True).returncode == 0,
             "release_pair_not_reversible")
    changed = subprocess.run(["git", "diff", "--quiet", previous, installed, "--", *SAME], capture_output=True)
    need(changed.returncode == 0, "release_pair_not_reversible")


def settle(call, compose_id, *, limit=300, pause=10):
    """A step back with an unconfirmed outcome may still be deploying. Let it end."""
    deadline = time.monotonic() + limit
    while True:
        try:
            release.idle_deployment_boundary(call, compose_id)
            return
        except OpsError:
            # Still busy at the limit: the step forward reports it by its own check.
            if time.monotonic() >= deadline:
                return
        time.sleep(pause)


def leg(case, call, compose_id, source, images, *, deploy=auto.deploy, probe=probe_downtime.start,
        clock=time.monotonic):
    """One measured deployment. A failure is a result, not an exception."""
    row = {"case": case, "source": source, "status": "failed"}
    finish, started = probe(), clock()
    try:
        current = call("compose.one", {"composeId": compose_id})
        auto.check_service(current, compose_id)
        deploy(call, compose_id, current, source, auto.pins_for(source, images))
        row["status"] = "deployed"
    except OpsError as exc:
        row["reason"] = exc.code
    except (OSError, KeyError, TypeError, ValueError, AttributeError, IndexError):
        row["reason"] = "invalid_input_or_unavailable_dependency"
    row["seconds"] = round(clock() - started)
    row["surfaces"] = finish()
    return row


def run(mode, call, compose_id, installed, previous=None, *, refs=release.git_refs, evidence=published,
        tag=pinned, pair=reversible, measure=leg, wait=settle):
    row = call("compose.one", {"composeId": compose_id})
    _, values = auto.check_service(row, compose_id)
    refs(installed)
    images = evidence(installed)
    wanted = auto.pins_for(installed, images)
    need({key: values[key] for key in wanted} == wanted and row.get("composeStatus") == "done",
         "current_main_must_be_installed_first")
    if mode == "no-change":
        return [measure("no_change", call, compose_id, installed, images)]
    need(previous is not None, "previous_release_required")
    pair(previous, installed)
    tag(previous)
    older = evidence(previous)
    # Always go forward again, also after a failed step back: staging must not stay behind main.
    back = measure("rollback", call, compose_id, previous, older)
    wait(call, compose_id)
    return [back, measure("change", call, compose_id, installed, images)]


def markdown(receipt):
    lines = ["## Staging deploy timing: " + receipt["mode"], "",
             "| Case | Release | Result | Deploy | " + " | ".join(name.replace("_", " ") for name in probe_downtime.SURFACES) + " |",
             "| --- " * (4 + len(probe_downtime.SURFACES)) + "|"]
    for row in receipt["runs"]:
        cells = []
        for name in probe_downtime.SURFACES:
            found = row["surfaces"][name]
            longest = [outage["atMostSeconds"] for outage in found["outages"] if outage["atMostSeconds"] is not None]
            cells.append(found["result"].replace("_", " ") + (f", at most {max(longest)} s" if longest else ""))
        lines.append(f"| {row['case'].replace('_', ' ')} | `{row['source'][:7]}` | {row.get('reason', row['status'])} | "
                     f"{row['seconds']} s | " + " | ".join(cells) + " |")
    return "\n".join(lines + ["", "This times the services. It does not prove a sign-in.", ""])


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--mode", choices=("no-change", "rollback"), required=True)
    parser.add_argument("--installed", required=True)
    parser.add_argument("--previous")
    parser.add_argument("--receipt", type=Path, required=True)
    parser.add_argument("--summary", type=Path)
    args = parser.parse_args()
    receipt = {"contract": "accesslobby.staging-deploy-timing.v1", "target": "staging", "mode": args.mode,
               "budgetSeconds": probe_downtime.BUDGET, "intervalSeconds": probe_downtime.INTERVAL, "runs": []}
    try:
        origin, key = os.environ.get("DOKPLOY_ORIGIN", ""), os.environ.get("DOKPLOY_API_KEY", "")
        compose_id = os.environ.get("DOKPLOY_STAGING_COMPOSE_ID", "")
        need(key and os.environ.get("GITHUB_TOKEN"), "protected_credentials_required")
        need(re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]+)?", origin), "invalid_control_plane_origin")
        need(release.DOKPLOY_ID.fullmatch(compose_id), "staging_target_mismatch")
        need(SHA.fullmatch(args.installed), "full_revision_required")

        def call(method, params, *, write=False, timeout=15):
            return release.control(origin, key, method, params, write=write, timeout=timeout)
        receipt["runs"] = run(args.mode, call, compose_id, args.installed, args.previous or None)
    except OpsError as exc:
        receipt["reason"] = exc.code
    except (OSError, KeyError, TypeError, ValueError, AttributeError, IndexError):
        receipt["reason"] = "invalid_input_or_unavailable_dependency"
    receipt["observedAt"] = timestamp()
    args.receipt.write_text(json.dumps(receipt, sort_keys=True))
    print(json.dumps(receipt, sort_keys=True))
    if args.summary and receipt["runs"]:
        with args.summary.open("a") as summary:
            summary.write(markdown(receipt))
    return int(not receipt["runs"] or any(row["status"] != "deployed" for row in receipt["runs"]))


if __name__ == "__main__":
    sys.exit(main())
