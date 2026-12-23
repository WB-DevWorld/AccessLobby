#!/usr/bin/env python3
"""Advance the AccessLobby staging or production API and web through Dokploy 0.31.1.

Staging is the default target. ``--target production`` reuses the same checks for
the production Dokploy Compose service, selected only by a protected GitHub
environment with a required reviewer (see docs/runbooks/go-live-accesslobby-com.md).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import time
from urllib import error, parse as url, request

from inspect_deployment import ROLES, SHA, docker_read, observe, parse, reference, validate_release
from ops_core import OpsError, atomic_json, read_json, run_tool, secure_path, task_lock, timestamp
from postgres_image import POSTGRES_IMAGE, PREVIOUS_POSTGRES_IMAGES

from staging_qualification import verify_qualification

# The Dokploy application name is private and comes from the enrollment
# policy (or the target row when a template is taken). It is never committed.
PROJECT = None
REPO = "WB-DevWorld/AccessLobby"
KEYS = {"api": "API_IMAGE", "web": "WEB_IMAGE", "iam": "IAM_IMAGE", "iam-gateway": "IAM_GATEWAY_IMAGE"}
REPLACED = ("GIT_SHA", "API_IMAGE", "WEB_IMAGE")
TAG_PREFIX = "accesslobby-staging-"
MAX_BODY = 8 * 1024 * 1024
WEB = "https://staging.accesslobby.com"
API = "https://stagingapi.accesslobby.com"
ISSUER = "https://stagingiam.accesslobby.com/realms/accesslobby-first-party"
TARGET = "staging"
# Public origins and selectors per target. Private identifiers (Compose,
# environment and Dokploy application names) come from protected repository
# variables and the private enrollment policy for every target; they are never
# committed to this public repository.
TARGETS = {
    "staging": {"project": None, "web": WEB, "api": API, "issuer": ISSUER, "tagPrefix": TAG_PREFIX,
                "composeVar": "DOKPLOY_STAGING_COMPOSE_ID", "policyVar": "ACCESSLOBBY_STAGING_POLICY",
                "tagVar": "STAGING_APPROVED_TAG"},
    "production": {"project": None, "web": "https://app.accesslobby.com", "api": "https://api.accesslobby.com",
                   "issuer": "https://accounts.accesslobby.com/realms/accesslobby-first-party",
                   "tagPrefix": "accesslobby-production-", "composeVar": "DOKPLOY_PRODUCTION_COMPOSE_ID",
                   "policyVar": "ACCESSLOBBY_PRODUCTION_POLICY", "tagVar": "PRODUCTION_APPROVED_TAG"},
}
APP_NAME = re.compile(r"[a-z0-9][a-z0-9-]{2,62}")
DOKPLOY_ID = re.compile(r"[A-Za-z0-9_-]{8,64}")
POLICY_FLAGS = ("PUBLIC_REGISTRATION_ENABLED", "IAM_VERIFY_EMAIL", "IAM_RESET_PASSWORD_ENABLED", "OPERATOR_MFA_REQUIRED")
# These paths can advance automatically after an operator has qualified a baseline.
# All other changes require a new qualifiedSource, e.g. migrations, dependencies,
# IAM, operator policy, runtime libraries, release tooling and Compose changes.
STYLE_DIRS = (b"apps/web/app/", b"apps/web/components/")


def need(ok, code):
    if not ok:
        raise OpsError(code)


def configure(name, app_name=None):
    """Select the target whose public origins, tag prefix and private project are checked."""
    global TARGET, PROJECT, WEB, API, ISSUER, TAG_PREFIX
    need(name in TARGETS, "unknown_target")
    target = TARGETS[name]
    project = target["project"] if target["project"] else app_name
    need(isinstance(project, str) and APP_NAME.fullmatch(project), "target_application_name_required")
    TARGET, PROJECT, TAG_PREFIX = name, project, target["tagPrefix"]
    WEB, API, ISSUER = target["web"], target["api"], target["issuer"]


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def http_json(address, headers, body=None, *, missing_ok=False, timeout=15):
    encoded = None if body is None else json.dumps(body).encode()
    req = request.Request(address, data=encoded, headers={**headers, "Content-Type": "application/json"})
    # A control-plane credential is scoped to the selected TLS origin.
    opener = request.build_opener(request.ProxyHandler({}), NoRedirect)
    try:
        with opener.open(req, timeout=timeout) as response:
            raw = response.read(MAX_BODY + 1)
        need(len(raw) <= MAX_BODY, "response_too_large")
        return parse(raw)
    except error.HTTPError as exc:
        if missing_ok and exc.code == 404:
            return None
        raise OpsError("control_plane_http_" + str(exc.code)) from None
    except (error.URLError, TimeoutError, OSError):
        raise OpsError("control_plane_unavailable") from None


def guard_git(source, tree, qualified, previous):
    for rev in (source, tree, qualified, previous):
        need(isinstance(rev, str) and SHA.fullmatch(rev), "full_revision_required")
    def git(*args):
        return run_tool(["git", *args], timeout=30, output_limit=1024 * 1024)
    need(git("rev-parse", "HEAD").decode().strip() == source and
         git("rev-parse", "HEAD^{tree}").decode().strip() == tree, "checkout_mismatch")
    for ancestor in (qualified, previous):
        git("merge-base", "--is-ancestor", ancestor, source)
    paths = git("diff", "--no-renames", "--name-only", "-z", qualified, source).split(b"\0")
    def within_scope(path):
        if path == b"CURRENT-WORK.md" or path.startswith((b"docs/", b"apps/web/test/")):
            return True
        if path.startswith(b"apps/web/public/"):
            return path.endswith((b".png", b".ico", b".woff2"))
        return path.startswith(STYLE_DIRS) and path.endswith(b".css")
    need(all(within_scope(p) for p in paths if p), "changed_scope_needs_qualification")


def git_refs(source):
    base = "https://api.github.com/repos/" + REPO + "/git/ref/"
    headers = {"Authorization": "Bearer " + os.environ["GITHUB_TOKEN"], "User-Agent": "AccessLobby-Staging"}
    tag = TAG_PREFIX + source
    names = ("heads/main", "tags/" + tag)
    if TARGET == "production":
        # Production promotes an earlier audited main commit. Main must contain it.
        names = ("tags/" + tag,)
        compare = http_json("https://api.github.com/repos/" + REPO + "/compare/" + source + "...main", headers)
        need(isinstance(compare, dict) and compare.get("status") in ("ahead", "identical")
             and compare.get("behind_by") == 0, "source_not_on_main")
    for name in names:
        ref = http_json(base + name, headers)
        obj = ref.get("object", {})
        need(ref.get("ref") == "refs/" + name and obj.get("type") == "commit" and obj.get("sha") == source,
             "stale_main_or_tag")
    need(http_json(base + "heads/" + tag, headers, missing_ok=True) is None, "branch_shadows_release_tag")


def release_data(data, source, tree):
    need(data.get("contract") == "accesslobby.published-release-identity.v1" and
         data.get("sourceSha") == source and data.get("sourceTree") == tree and
         data.get("auditPassed") is True and data.get("promotionAuthorized") is False and
         data.get("liveIamSelected") is False, "audited_publication_required")
    rows = data["images"]
    need(len(rows) == len(ROLES) and {r["role"] for r in rows} == set(ROLES), "incomplete_publication")
    projection = {"source": source, "tree": tree, "published": {r["role"]: r["reference"] for r in rows},
                  "imageIdentities": [{"role": r["role"], "publishedReference": r["reference"],
                                       "manifest": r["manifest"]} for r in rows]}
    _, identities = validate_release(projection)
    return identities


def dotenv(text, changes):
    """Replace three unquoted release values only. Keep every other byte and newline."""
    need(isinstance(text, str) and text and "\0" not in text, "unsupported_compose_environment")
    values, result = {}, []
    for line in text.splitlines(keepends=True):
        content = line.removesuffix("\n").removesuffix("\r")
        end = line[len(content):]
        need(end in ("", "\n", "\r\n"), "unsupported_compose_environment")
        if not content.strip() or content.lstrip().startswith("#"):
            result.append(line)
            continue
        match = re.fullmatch(r"([A-Za-z_][A-Za-z0-9_]*)=(.*)", content)
        need(match is not None, "unsupported_compose_environment")
        name, value = match.groups()
        need(name not in values and not value.endswith("\\"), "ambiguous_compose_environment")
        if value[:1] in ("'", '"'):
            # Inline quoted strings only. Never parse multiline secrets as assignments.
            quote = value[0]
            need(re.fullmatch(quote + r"(?:\\.|[^" + quote + r"\\])*" + quote + r"(?:\s*#.*)?", value),
                 "unsupported_compose_environment")
        values[name] = value
        result.append(name + "=" + changes[name] + end if name in changes else line)
    need(set(REPLACED) | {"IAM_IMAGE", "IAM_GATEWAY_IMAGE"} <= values.keys(), "durable_pins_required")
    return values, "".join(result)


def control(origin, key, method, params, *, write=False, timeout=15):
    path = origin + "/api/" + method
    if not write and params:
        path += "?" + url.urlencode(params)
    return http_json(path, {"x-api-key": key}, params if write else None, timeout=timeout)


def branch_field(row):
    if row.get("sourceType") == "git":
        # The existing installation used the custom Git source. Embedded
        # credentials are forbidden because Dokploy includes this URL in its log.
        remote = str(row.get("customGitUrl", "")).lower()
        repo = REPO.lower()
        allowed = {prefix + repo + suffix for prefix in ("https://github.com/", "git@github.com:",
                   "ssh://git@github.com/") for suffix in ("", ".git")}
        need(remote in allowed, "unexpected_staging_repository")
        return "customGitBranch"
    need(row.get("sourceType") == "github" and
         (str(row.get("owner")) + "/" + str(row.get("repository"))).lower() == REPO.lower(),
         "unexpected_staging_repository")
    return "branch"


def target_snapshot(row, environment_id, compose_id):
    need(row.get("composeId") == compose_id and row.get("appName") == PROJECT
         and row.get("environmentId") == environment_id
         and row.get("composeType") == "docker-compose"
         and row.get("composePath") in ("compose.dokploy.yaml", "./compose.dokploy.yaml")
         and row.get("autoDeploy") is False and row.get("isolatedDeployment") is False and row.get("pullImages") is False
         and row.get("createEnvFile") is True and row.get("command") == ""
         and row.get("composeStatus") in ("done", "idle"), "staging_target_mismatch")
    values, normalized = dotenv(row["env"], {key: "_" for key in REPLACED})
    for role, key in KEYS.items():
        reference(role, values[key])
    need(SHA.fullmatch(values["GIT_SHA"]), "durable_source_invalid")
    need(values.get("WEB_BASE_URL") == WEB and values.get("OIDC_ISSUER") == ISSUER and
         values.get("IAM_PUBLIC_ORIGIN") == ISSUER.split("/realms/")[0], "staging_origins_required")
    need(all(values.get(key) in ("true", "false") for key in POLICY_FLAGS),
         "explicit_realm_and_operator_policy_required")
    # Locally controlled enrollment binds the settings, including inherited
    # environment and mounts. Only a fingerprint is held in the private policy.
    settings = {key: row[key] for key in ("environmentId", "serverId", "githubId", "mounts", "domains",
                "serviceNetworks", "pullImages", "randomize", "enableSubmodules", "isolatedDeploymentsVolume")}
    field = branch_field(row)
    need(isinstance(row.get(field), str) and row[field], "missing_durable_git_ref")
    settings.update(sourceType=row["sourceType"], customGitUrl=row.get("customGitUrl"),
                    customGitSSHKeyId=row.get("customGitSSHKeyId"), owner=row.get("owner"),
                    repository=row.get("repository"))
    settings["env"] = normalized
    settings["environmentEnv"] = row["environment"].get("env")
    settings["projectEnv"] = row["environment"]["project"].get("env")
    fingerprint = hashlib.sha256(json.dumps(settings, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    return {k: values[k] for k in (*REPLACED, "IAM_IMAGE", "IAM_GATEWAY_IMAGE")}, fingerprint


def check_target(row, policy, compose_id):
    pins, fingerprint = target_snapshot(row, policy["environmentId"], compose_id)
    need({k: pins[k] for k in ("IAM_IMAGE", "IAM_GATEWAY_IMAGE")} == policy["preserve"],
         "retained_component_changed")
    need(fingerprint == policy["configurationFingerprint"], "enrolled_configuration_changed")
    return pins


def check_runtime(tool, pins, identities=None):
    for role, key in KEYS.items():
        item = observe(tool, PROJECT, role, role)
        need(item["imageRef"] == pins[key] and item["state"] == "running" and
             item["health"] in ("healthy", None) and (item["os"], item["architecture"]) == ("linux", "amd64"),
             "installed_image_or_state_mismatch")
        if role not in ("api", "web"):
            continue
        need(item["observedSource"] == pins["GIT_SHA"], "installed_source_mismatch")
        if identities is None:
            continue
        approved = identities[role]
        descriptor = (item["manifestDigest"], item["manifestOs"], item["manifestArchitecture"])
        child = descriptor == (approved["platformDigest"], "linux", "amd64")
        need((child or descriptor == (None, None, None)) and
             (item["imageId"] in (approved["configDigest"], approved["platformDigest"]) or
              (child and item["imageId"] == approved["indexDigest"])), "published_image_identity_mismatch")


def database_state(tool):
    ids = {}
    for service in ("identity-db", "iam-db"):
        item = observe(tool, PROJECT, service, service)
        need(item["state"] == "running" and item["health"] == "healthy" and
             item["imageRef"] in {POSTGRES_IMAGE, *PREVIOUS_POSTGRES_IMAGES}, "database_baseline_unhealthy")
        # Require the reference's local mapping to agree with the running engine
        # before allowing Compose up.
        current = docker_read(tool, "image", "inspect", "--format", "{{.Id}}", item["imageRef"]).decode().strip()
        need(current == item["imageId"], "database_tag_mapping_changed")
        ids[service] = (item["imageRef"], current)
    return ids


def database_engines_kept(before, after):
    """A deploy leaves each engine alone or moves it to the reviewed Compose pin."""
    return set(before) == set(after) and all(
        after[name] == before[name] or
        (before[name][0] in PREVIOUS_POSTGRES_IMAGES and after[name][0] == POSTGRES_IMAGE) for name in before)


def completed_jobs(tool, pins):
    for name, key in (("migrate", "API_IMAGE"), ("iam-config", "IAM_IMAGE")):
        item = observe(tool, PROJECT, name, name)
        need(item["imageRef"] == pins[key] and item["state"] == "exited" and
             docker_read(tool, "container", "inspect", "--format", "{{.State.ExitCode}}", item["id"]) == b"0\n",
             "compose_prerequisite_failed")


def deployment_rows(call, compose_id):
    rows = call("deployment.allByCompose", {"composeId": compose_id})
    need(isinstance(rows, list) and all(isinstance(r, dict) and r.get("composeId") == compose_id
         and isinstance(r.get("deploymentId"), str) and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", r["deploymentId"])
         and r.get("status") in ("running", "done", "error", "cancelled")
         for r in rows), "invalid_deployment_history")
    need(len(rows) == len({r["deploymentId"] for r in rows}), "invalid_deployment_history")
    return rows


def idle_deployment_boundary(call, compose_id):
    # The queue exposes jobs before Dokploy creates their deployment records.
    queue = call("deployment.queueList", {})
    need(isinstance(queue, list) and all(isinstance(job, dict) and isinstance(job.get("data"), dict)
         and isinstance(job.get("state"), str) and job["state"] for job in queue), "invalid_deployment_queue")
    need(all(job["state"] in ("completed", "failed") for job in queue
             if job["data"].get("composeId") == compose_id), "competing_deployment")
    rows = deployment_rows(call, compose_id)
    need(all(row["status"] != "running" for row in rows), "competing_deployment")
    return {row["deploymentId"] for row in rows}


def refuse_leftovers(call, row):
    """Stop while a failed install's half-made containers are still there.

    Compose first creates a replacement as `<old id>_<name>` and renames it once
    the old container is gone. After a failure the extra container stays, and the
    next deployment stops the running service, then fails on the name.
    """
    found = call("docker.getContainersByAppNameMatch", {"appName": row["appName"], "appType": "docker-compose",
                 **({"serverId": row["serverId"]} if row.get("serverId") else {})})
    need(isinstance(found, list) and found and all(isinstance(item, dict) and isinstance(item.get("name"), str)
         for item in found), "containers_not_listed")
    need(not any(re.match(r"[0-9a-f]{12}_", item["name"]) for item in found), "leftover_containers_from_failed_install")


def wait_for_job(call, compose_id, prior_ids, source):
    deadline = time.monotonic() + 600
    while time.monotonic() < deadline:
        fresh = [r for r in deployment_rows(call, compose_id) if r["deploymentId"] not in prior_ids]
        need(len(fresh) <= 1, "competing_deployment")
        if fresh:
            need(fresh[0]["status"] not in ("error", "cancelled"), "dokploy_deployment_failed")
            # v0.31.1 overwrites the queue title/description in finally, after
            # setting status=done, with the full commit actually cloned.
            if fresh[0]["status"] == "done" and fresh[0].get("description") == "Commit: " + source:
                return fresh[0]["deploymentId"]
        time.sleep(5)
    raise OpsError("queued_outcome_unconfirmed")


def promote(policy, journal, call, source, tree, images, *, refs=git_refs, runtime=check_runtime,
            guard=guard_git, await_job=wait_for_job, smoke=None, databases=database_state, jobs=completed_jobs):
    compose_id = policy["composeId"]
    args = {"composeId": compose_id}
    previous = read_json(journal) if journal.exists() else policy["bootstrap"]
    need(previous["phase"] == "installed", "unfinished_promotion_requires_reconciliation")
    expected = previous["pins"]
    guard(source, tree, policy["qualifiedSource"], expected["GIT_SHA"])
    tag = TAG_PREFIX + source
    current = call("compose.one", args)
    pins = check_target(current, policy, compose_id)
    field = branch_field(current)
    need(current[field] == previous["branch"] and expected == pins, "enrolled_baseline_drift")
    need(call("patch.byEntityId", {"id": compose_id, "type": "compose"}) == [], "compose_patches_require_review")
    refuse_leftovers(call, current)
    prior_ids = idle_deployment_boundary(call, compose_id)
    changes = {"GIT_SHA": source, **{KEYS[role]: images[role]["reference"] for role in ("api", "web")}}
    desired = {**pins, **changes}
    refs(source)
    engines = databases(policy["docker"])
    if source == pins["GIT_SHA"]:
        need(desired == pins, "same_source_different_publication")
        runtime(policy["docker"], desired, images)
        jobs(policy["docker"], desired)
        if smoke:
            smoke(source)
        return "already-installed"
    runtime(policy["docker"], pins)
    original_env = current["env"]
    _, new_env = dotenv(original_env, changes)
    # Dokploy does not expose compare-and-swap or an idempotency key. Enrollment
    # therefore requires one writer. A durable intent precedes either mutation.
    still = call("compose.one", args)
    need(check_target(still, policy, compose_id) == pins and still["env"] == original_env and
         still[field] == current[field], "concurrent_configuration_change")
    need(idle_deployment_boundary(call, compose_id) == prior_ids, "competing_deployment")
    refs(source)
    intent = {"phase": "config-intent", "source": source, "tree": tree, "previous": expected,
              "previousBranch": current[field], "branch": tag, "pins": desired, "time": timestamp(),
              "priorDeploymentCount": len(prior_ids),
              "priorDeploymentIdsSha256": hashlib.sha256(json.dumps(sorted(prior_ids)).encode()).hexdigest()}
    atomic_json(journal, intent)
    call("compose.update", {**args, field: tag, "env": new_env}, write=True)
    updated = call("compose.one", args)
    need(check_target(updated, policy, compose_id) == desired and updated[field] == tag and
         updated["env"] == new_env, "durable_configuration_readback_failed")
    need(idle_deployment_boundary(call, compose_id) == prior_ids, "competing_deployment")
    refs(source)
    atomic_json(journal, {**intent, "phase": "queue-intent"})
    response = call("compose.deploy", {**args, "title": "AccessLobby " + TARGET + " " + source}, write=True)
    need(isinstance(response, dict) and response.get("success") is True and
         response.get("composeId") == compose_id, "queue_receipt_ambiguous")
    job = await_job(call, compose_id, prior_ids, source)
    installed = call("compose.one", args)
    need(check_target(installed, policy, compose_id) == desired and installed["env"] == new_env and
         installed[field] == tag, "installed_configuration_drift")
    runtime(policy["docker"], desired, images)
    jobs(policy["docker"], desired)
    need(database_engines_kept(engines, databases(policy["docker"])), "database_engine_changed")
    if smoke:
        smoke(source)
    completed = {**intent, "phase": "installed", "deploymentId": job, "time": timestamp()}
    atomic_json(journal.parent / ("installed-" + source + ".json"), completed)
    atomic_json(journal, completed)
    return "installed"


def public_readback(source):
    # Reuse the project's credential-free public checks. No Dokploy/GitHub
    # secrets are inherited by these child processes. Their reports contain no
    # instance environment values; this runner needs only the pass/fail result.
    import tempfile
    with tempfile.TemporaryDirectory() as directory:
        for script, args in (
            ("staging_preflight.py", ["--web-origin", WEB, "--api-origin", API, "--issuer", ISSUER, "--expected-sha", source]),
            ("pwa_staging_preflight.py", ["--web-origin", WEB, "--expected-web-sha", source]),
        ):
            run_tool([sys.executable, str(Path(__file__).resolve().parents[1] / "scripts" / script),
                      *args, "--output", directory + "/report.json"], timeout=180)


def installed_baseline(state, policy):
    """Read the installation record without creating a lock or changing the journal."""
    journal = state / "promotion.json"
    try:
        journal.lstat()
    except FileNotFoundError:
        # A missing journal after an installation is ambiguous. Never fall back
        # to the original bootstrap when historical installation records exist.
        need(not any(p.match("installed-*.json") for p in state.iterdir()), "missing_promotion_journal")
        record = policy.get("bootstrap")
        basis = "bootstrap"
    else:
        record = read_json(journal)
        basis = "journal"
    need(isinstance(record, dict) and record.get("phase") == "installed",
         "unfinished_promotion_requires_reconciliation")
    pins = record.get("pins")
    need(isinstance(pins, dict) and set(pins) == {"GIT_SHA", *KEYS.values()}
         and isinstance(pins["GIT_SHA"], str) and SHA.fullmatch(pins["GIT_SHA"])
         and isinstance(record.get("branch"), str) and record["branch"], "invalid_installed_baseline")
    for role, name in KEYS.items():
        reference(role, pins[name])
    need(policy.get("preserve") == {k: pins[k] for k in ("IAM_IMAGE", "IAM_GATEWAY_IMAGE")},
         "retained_component_changed")
    if basis == "journal":
        source = pins["GIT_SHA"]
        need(record.get("source") == source and record["branch"] == TAG_PREFIX + source
             and isinstance(record.get("tree"), str) and SHA.fullmatch(record["tree"])
             and isinstance(record.get("deploymentId"), str)
             and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", record["deploymentId"]), "invalid_installed_baseline")
        need(read_json(state / ("installed-" + source + ".json")) == record, "installed_record_mismatch")
    return basis, record


def private_qualification(policy, images, source, call):
    """Check durable installed pins independently of the verified main publisher."""
    need(isinstance(source, str) and SHA.fullmatch(source), "full_revision_required")
    compose_id = os.environ.get("DOKPLOY_STAGING_COMPOSE_ID", "")
    need(isinstance(policy, dict) and policy.get("contract") == "accesslobby.staging-enrollment.v1"
         and DOKPLOY_ID.fullmatch(compose_id) and policy.get("composeId") == compose_id
         and isinstance(policy.get("environmentId"), str) and DOKPLOY_ID.fullmatch(policy["environmentId"])
         and isinstance(policy.get("configurationFingerprint"), str)
         and re.fullmatch(r"[0-9a-f]{64}", policy["configurationFingerprint"])
         and isinstance(policy.get("stateDirectory"), str) and policy["stateDirectory"],
         "staging_enrollment_required")
    origin = os.environ.get("DOKPLOY_ORIGIN", "")
    need(re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]+)?", origin)
         and origin == policy.get("origin"), "invalid_control_plane_origin")
    state = secure_path(policy["stateDirectory"], directory=True)
    basis, expected = installed_baseline(state, policy)
    installed = expected["pins"]["GIT_SHA"]
    if basis == "journal":
        # The full checkout includes tags and remote branches. Require the same
        # unambiguous lightweight tag as the installer before contacting Dokploy.
        tag = "refs/tags/" + expected["branch"]
        shadow = "refs/remotes/origin/" + expected["branch"]
        refs = run_tool(["git", "for-each-ref", "--format=%(refname) %(objecttype) %(objectname)",
                         tag, shadow], timeout=30)
        need(refs.decode().splitlines() == [tag + " commit " + installed], "installed_tag_mismatch")
        tree = run_tool(["git", "rev-parse", "--verify", installed + "^{tree}"], timeout=30)
        need(tree.decode().strip() == expected["tree"], "installed_tree_mismatch")
    if source == installed:
        need(all(images[role]["reference"] == expected["pins"][KEYS[role]] for role in ("api", "web")),
             "same_source_different_publication")
    else:
        # A later publisher is expected while installation is disabled. A
        # divergent, older or unresolved commit is never evidence of normal lag.
        try:
            run_tool(["git", "merge-base", "--is-ancestor", installed, source], timeout=30)
        except OpsError:
            raise OpsError("installed_ancestry_unverified") from None
    row = call("compose.one", {"composeId": compose_id}, write=False)
    need(isinstance(row, dict), "staging_target_mismatch")
    pins = check_target(row, policy, compose_id)
    need(pins == expected["pins"] and row[branch_field(row)] == expected["branch"], "enrolled_baseline_drift")
    need(installed_baseline(state, policy) == (basis, expected), "concurrent_promotion")
    # Only public Git identities and bounded comparison results leave the runner.
    return {"installedSource": installed, "candidateSource": source, "baseline": basis,
            "candidateRelation": "same_release" if source == installed else "newer_publisher", "readOnly": True}


def qualify_private(args):
    receipt = {"contract": "accesslobby.staging-private-qualification.v1", "target": "staging",
               "productionAuthorized": False, "deploymentAuthorized": False, "status": "failed"}
    try:
        need(os.environ.get("DOKPLOY_API_KEY"), "protected_credentials_required")
        compose_id = os.environ.get("DOKPLOY_STAGING_COMPOSE_ID", "")
        need(DOKPLOY_ID.fullmatch(compose_id), "staging_target_mismatch")
        need(os.environ.get("ACCESSLOBBY_STAGING_POLICY"), "staging_enrollment_required")
        policy = read_json(os.environ["ACCESSLOBBY_STAGING_POLICY"])
        need(isinstance(policy, dict), "staging_enrollment_required")
        configure("staging", policy.get("appName"))
        need(SHA.fullmatch(args.source) and SHA.fullmatch(args.tree), "full_revision_required")
        images = release_data(parse(Path(args.identity).read_bytes()), args.source, args.tree)
        def call(method, params, *, write=False):
            need(write is False and method == "compose.one" and params == {"composeId": compose_id},
                 "private_qualification_mutation_refused")
            return control(policy["origin"], os.environ["DOKPLOY_API_KEY"], method, params)
        receipt.update(private_qualification(policy, images, args.source, call))
        receipt["status"] = "passed"
    except OpsError as exc:
        receipt["reason"] = exc.code
    except (OSError, KeyError, TypeError, ValueError, AttributeError, IndexError):
        receipt["reason"] = "invalid_input_or_unavailable_dependency"
    receipt["observedAt"] = timestamp()
    with Path(args.receipt).open("x") as output:
        json.dump({key: receipt[key] for key in sorted(receipt)}, output, sort_keys=True)
    print(json.dumps(receipt, sort_keys=True))
    return int(receipt["status"] == "failed")


def snapshot_template(output):
    """Read the authorized target into a private, inactive enrollment template."""
    origin, cid = os.environ["DOKPLOY_ORIGIN"], os.environ[TARGETS[TARGET]["composeVar"]]
    need(re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]+)?", origin), "invalid_control_plane_origin")
    row = control(origin, os.environ["DOKPLOY_API_KEY"], "compose.one", {"composeId": cid})
    need(DOKPLOY_ID.fullmatch(cid), "staging_target_mismatch")
    if TARGET == "production":
        need(cid != os.environ.get("DOKPLOY_STAGING_COMPOSE_ID"), "staging_target_mismatch")
    # The operator reviews this private Dokploy application name in the template.
    configure(TARGET, row.get("appName"))
    extra = {"appName": PROJECT}
    pins, fingerprint = target_snapshot(row, row["environmentId"], cid)
    need(not output.exists(), "existing_enrollment_output")
    atomic_json(output, {"contract": "accesslobby." + TARGET + "-enrollment.v1", **extra,
        "origin": origin, "composeId": cid,
        "environmentId": row["environmentId"], "configurationFingerprint": fingerprint,
        "bootstrap": {"phase": "installed", "branch": row[branch_field(row)], "pins": pins},
        "preserve": {k: pins[k] for k in ("IAM_IMAGE", "IAM_GATEWAY_IMAGE")},
        "stateDirectory": "", "docker": "", "qualifiedSource": "",
        "compatibilityEvidence": "", "compatibilityEvidenceSha256": "",
        "recoveryEvidence": "", "recoveryEvidenceSha256": ""})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot-enrollment", type=Path)
    parser.add_argument("--qualify-private", action="store_true")
    parser.add_argument("--target", choices=tuple(TARGETS), default="staging")
    for name in ("identity", "source", "tree", "receipt"):
        parser.add_argument("--" + name)
    args = parser.parse_args()
    if args.target == "production":
        # The application name is read from the target or its private policy.
        global TARGET
        TARGET = "production"
    if args.snapshot_enrollment:
        try:
            snapshot_template(args.snapshot_enrollment)
        except (OpsError, OSError, KeyError, ValueError, TypeError, AttributeError):
            raise SystemExit("enrollment_snapshot_failed") from None
        return 0
    if not all((args.identity, args.source, args.tree, args.receipt)):
        parser.error("--identity, --source, --tree and --receipt are required")
    if args.qualify_private:
        if args.target != "staging":
            parser.error("--qualify-private applies to staging only")
        return qualify_private(args)
    target = TARGETS[args.target]
    # productionAuthorized records that the protected production environment
    # (required reviewer) released this job. It is never true for staging.
    receipt = {"contract": "accesslobby." + args.target + "-installation.v1", "target": args.target,
               "productionAuthorized": args.target == "production", "status": "failed"}
    try:
        policy = read_json(os.environ[target["policyVar"]])
        configure(args.target, policy.get("appName"))
        if args.target == "production":
            need(policy["composeId"] != os.environ.get("DOKPLOY_STAGING_COMPOSE_ID"), "staging_target_mismatch")
        need(policy["contract"] == "accesslobby." + args.target + "-enrollment.v1" and policy["composeId"] ==
             os.environ[target["composeVar"]] and policy["environmentId"] and
             policy["origin"] == os.environ["DOKPLOY_ORIGIN"] and
             re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]+)?", policy["origin"]) and
             all(re.fullmatch(r"[0-9a-f]{64}", policy[k]) for k in
                 ("recoveryEvidenceSha256", "compatibilityEvidenceSha256", "configurationFingerprint")),
             "staging_enrollment_required")
        need(SHA.fullmatch(args.source) and SHA.fullmatch(args.tree) and
             os.environ[target["tagVar"]] == TAG_PREFIX + args.source, "tag_selection_invalid")
        receipt.update(source=args.source, tree=args.tree)
        images = release_data(parse(Path(args.identity).read_bytes()), args.source, args.tree)
        verify_qualification(policy, args.source, images, target=args.target)
        state = secure_path(policy["stateDirectory"], directory=True)
        secure_path(policy["docker"], private=False)
        key = os.environ["DOKPLOY_API_KEY"]
        need(bool(key) and bool(os.environ["GITHUB_TOKEN"]), "protected_credentials_required")
        def call(method, params, *, write=False):
            return control(policy["origin"], key, method, params, write=write)
        with task_lock(state, args.target):
            status = promote(policy, state / "promotion.json", call, args.source, args.tree, images, smoke=public_readback)
            receipt.update(status=status, installedReadback=True)
    except OpsError as exc:
        receipt["reason"] = exc.code
    except (OSError, KeyError, TypeError, ValueError, AttributeError, IndexError):
        receipt["reason"] = "invalid_input_or_unavailable_dependency"
    receipt["observedAt"] = timestamp()
    # This public receipt contains only allowlisted values. The caller supplies
    # a fresh private runner-temp output path for each attempt.
    with Path(args.receipt).open("x") as output:
        json.dump(receipt, output, sort_keys=True)
    print(json.dumps(receipt, sort_keys=True))
    return int(receipt["status"] == "failed")


if __name__ == "__main__":
    sys.exit(main())
