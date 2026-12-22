#!/usr/bin/env python3
"""Compare the images staging is actually running with the published release.

Runs after an installation, with reads only. A Dokploy setting says what should
run; the container says what does. Container details can include secrets, so
nothing from Dokploy is printed: the receipt has one fixed word per service.
Being unable to look is reported as such and never fails the installation.
"""
import argparse
import json
import os
from pathlib import Path
import re
import sys

import promote_staging as release
from inspect_deployment import SHA, parse
from ops_core import OpsError, timestamp

need = release.need
CONTAINER = re.compile(r"[a-zA-Z0-9.\-_]{1,128}")
READS = ("compose.one", "docker.getContainersByAppNameMatch", "docker.getConfig")


def observe(read, compose_id, images):
    row = read("compose.one", {"composeId": compose_id})
    need(isinstance(row, dict) and row.get("composeId") == compose_id
         and isinstance(row.get("appName"), str), "staging_target_mismatch")
    values, _ = release.dotenv(row.get("env"), {})
    need(values.get("WEB_BASE_URL") == release.WEB, "staging_origins_required")
    server = {"serverId": row["serverId"]} if row.get("serverId") else {}
    found = read("docker.getContainersByAppNameMatch",
                 {"appName": row["appName"], "appType": "docker-compose", **server})
    need(isinstance(found, list) and found, "containers_not_listed")
    running = {role: [] for role in release.KEYS}
    for container in found:
        if container.get("state") != "running":
            continue
        need(CONTAINER.fullmatch(container["containerId"]), "containers_not_listed")
        config = read("docker.getConfig", {"containerId": container["containerId"], **server})
        need(isinstance(config, dict), "container_not_readable")
        service = config["Config"]["Labels"].get("com.docker.compose.service")
        if service in running:
            running[service].append(config["Config"]["Image"])
    return {role: "not_running" if not refs else
            "match" if refs == [images[role]["reference"]] else "different" for role, refs in running.items()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("identity", "source", "tree", "receipt"):
        parser.add_argument("--" + name, required=True)
    args = parser.parse_args()
    receipt = {"contract": "accesslobby.staging-running-images.v1", "target": "staging", "status": "unavailable"}
    try:
        need(SHA.fullmatch(args.source) and SHA.fullmatch(args.tree), "full_revision_required")
        receipt.update(source=args.source, tree=args.tree)
        origin, key = os.environ.get("DOKPLOY_ORIGIN", ""), os.environ.get("DOKPLOY_API_KEY", "")
        compose_id = os.environ.get("DOKPLOY_STAGING_COMPOSE_ID", "")
        need(key and re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]+)?", origin)
             and release.DOKPLOY_ID.fullmatch(compose_id), "protected_credentials_required")
        images = release.release_data(parse(Path(args.identity).read_bytes()), args.source, args.tree)

        def read(method, params):
            need(method in READS, "read_only_observation")
            return release.control(origin, key, method, params)
        receipt.update(roles=observe(read, compose_id, images), status="observed")
    except OpsError as exc:
        receipt["reason"] = exc.code
    except (OSError, KeyError, TypeError, ValueError, AttributeError, IndexError):
        receipt["reason"] = "invalid_input_or_unavailable_dependency"
    receipt["observedAt"] = timestamp()
    with Path(args.receipt).open("x") as output:
        json.dump(receipt, output, sort_keys=True)
    print(json.dumps(receipt, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
