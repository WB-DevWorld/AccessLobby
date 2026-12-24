#!/usr/bin/env python3
"""Bind the existing image audit to actual publisher output digests.

CI only. No moving-tag resolution, deployment, package write, scanner installer,
arbitrary repository/URL/command options or relaxed vulnerability policy.
"""
from __future__ import annotations

import base64
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

if __package__:
    from . import container_image_audit as scanner
else:
    import container_image_audit as scanner

REPOSITORY = "WB-DevWorld/AccessLobby"
API_PREFIX = "/repos/" + REPOSITORY + "/actions/"
REPOSITORIES = {role: "ghcr.io/wb-devworld/accesslobby-" + role for role in scanner.ROLES}
OUTPUT_ENV = {"api": "PUBLISHED_API_DIGEST", "web": "PUBLISHED_WEB_DIGEST",
              "iam-gateway": "PUBLISHED_IAM_GATEWAY_DIGEST", "reference-consumer": "PUBLISHED_CONSUMER_DIGEST"}
SCANNER_HELPER_SHA256 = "7d5bb59f244e66e051a5ff57edf944b8464301549b46fa9e1d1617948cef4cb0"
MAX_ARCHIVE = 65_536
MAX_MANIFEST = 8192
MAX_REGISTRY_MANIFEST = 4 * 1024 * 1024
# The same-source IAM publisher builds the official-image Dockerfile after the
# theme workflow. Wait only for its exact run; missing/failed provenance still refuses.
IAM_WAIT_SECONDS = 3600
MAX_POLLS = 120
POLL_SECONDS = 30
# A commit replaced on main while its theme workflow ran never gets an IAM image.
# Every fifth poll checks for that: its theme run ended this long ago, yet no
# publisher run exists for the commit.
THEME_CHECK_POLLS = 5
IAM_START_GRACE_SECONDS = 300
MAX_GITHUB_READS = 160
PENDING_APPROVAL = "image_exception_owner_approval_pending"


def positive(value):
    scanner.require(type(value) is int and 0 < value < 2 ** 53, "publication_identity_invalid")
    return value


def env_number(env, name):
    raw = env.get(name, "")
    scanner.require(re.fullmatch(r"[1-9][0-9]{0,15}", raw) is not None, "publication_identity_invalid")
    return positive(int(raw))


def source_sha(value):
    scanner.require(isinstance(value, str) and scanner.COMMIT.fullmatch(value), "publication_source_invalid")
    return value


def digest(value):
    scanner.require(isinstance(value, str) and scanner.DIGEST.fullmatch(value), "publication_digest_invalid")
    return value


def repo(value):
    return isinstance(value, dict) and isinstance(value.get("full_name"), str) and value["full_name"].lower() == REPOSITORY.lower()


def run_metadata(value, *, name, path, event, source, attempt=None, completed=True):
    scanner.require(isinstance(value, dict) and repo(value.get("repository"))
        and repo(value.get("head_repository")) and value.get("head_branch") == "main"
        and value.get("name") == name and value.get("event") == event
        and value.get("path") in {path, path + "@refs/heads/main"}
        and value.get("head_sha") == source, "publication_run_untrusted")
    run_id, run_attempt = positive(value.get("id")), positive(value.get("run_attempt"))
    repository_id = positive(value["repository"].get("id"))
    scanner.require(positive(value["head_repository"].get("id")) == repository_id,
                    "publication_run_untrusted")
    scanner.require(attempt is None or run_attempt == attempt, "publication_attempt_mismatch")
    if completed:
        scanner.require(value.get("status") == "completed" and value.get("conclusion") == "success",
                        "publication_run_not_successful")
    else:
        scanner.require(value.get("status") == "in_progress" and value.get("conclusion") is None,
                        "publication_run_untrusted")
    return {"runId": run_id, "attempt": run_attempt, "workflowPath": path, "sourceSha": source}


def require_accepted_findings(report):
    """Accept HIGH/CRITICAL findings only when each is covered by an owner-approved exception.

    The audit has already matched findings to the reviewed, expiring list. Recheck its
    recorded outcome here so that a release identity never hides an unwaived finding.
    """
    code = "public_release_identity_invalid"
    summary = report.get("auditExceptions") if isinstance(report, dict) else None
    # Named separately: this is a decision waiting for the owner, not a broken release.
    scanner.require(not (isinstance(summary, dict) and summary.get("ownerApprovalPending") is True),
                    PENDING_APPROVAL)
    scanner.require(isinstance(summary, dict) and summary.get("source") == scanner.EXCEPTIONS_PATH
        and summary.get("ownerApprovalPending") is False and isinstance(summary.get("applied"), list), code)
    covered = set()
    for entry in summary["applied"]:
        scanner.require(isinstance(entry, dict) and entry.get("ownerApproved") is True
            and entry.get("role") in scanner.ROLES, code)
        covered.add(entry["role"])
    scanner.require(isinstance(report.get("images"), list) and len(report["images"]) == len(scanner.ROLES), code)
    for image in report["images"]:
        scanner.require(isinstance(image, dict) and image.get("role") in scanner.ROLES, code)
        counts = [image.get(name) for name in
                  ("highCriticalCount", "unwaivedHighCriticalCount", "unknownVersionCount")]
        scanner.require(all(type(value) is int and value >= 0 for value in counts), code)
        severe, unwaived, unknown = counts
        scanner.require(unwaived == 0 and unknown == 0, code)
        scanner.require((severe > 0) == (image["role"] in covered), code)


def require_approved_exceptions(root):
    """Every listed exception is owner approved, so a merge can also be published."""
    exceptions = scanner.load_exceptions(scanner.read_json(root / scanner.EXCEPTIONS_PATH), scanner.utcnow().date())
    scanner.require(all(entry["reviewer"] != scanner.REVIEW_PENDING for entry in exceptions), PENDING_APPROVAL)


def trigger_context(env, root, *, iam=False):
    runner_temp = scanner.ci_profile(env, root)
    scanner.require(env.get("GITHUB_REPOSITORY", "").lower() == REPOSITORY.lower()
        and env.get("GITHUB_EVENT_NAME") == "workflow_run"
        and env.get("GITHUB_WORKFLOW") == ("Publish immutable IAM image" if iam else "Publish immutable images")
        and env.get("GITHUB_JOB") == ("iam-image" if iam else "published-image-audit"), "publication_context_untrusted")
    event_path = Path(env.get("GITHUB_EVENT_PATH", ""))
    scanner.require(event_path.is_absolute() and scanner.regular(event_path).st_size <= 2 * 1024 * 1024,
                    "publication_event_invalid")
    event = scanner.read_json(event_path)
    upstream = event.get("workflow_run") if isinstance(event, dict) else None
    scanner.require(repo(event.get("repository")) and isinstance(upstream, dict)
        and repo(upstream.get("head_repository")) and upstream.get("head_branch") == "main"
        and upstream.get("name") == ("Keycloak theme" if iam else "CI")
        and upstream.get("event") == "push" and upstream.get("status") == "completed"
        and upstream.get("conclusion") == "success", "publication_trigger_untrusted")
    return runner_temp, {"sourceSha": source_sha(upstream.get("head_sha")),
        "upstreamRunId": positive(upstream.get("id")), "upstreamAttempt": positive(upstream.get("run_attempt")),
        "publisherRunId": env_number(env, "GITHUB_RUN_ID"), "publisherAttempt": env_number(env, "GITHUB_RUN_ATTEMPT")}


def git(root, *args):
    env = {"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", "GIT_CONFIG_NOSYSTEM": "1",
           "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_TERMINAL_PROMPT": "0"}
    try:
        value = subprocess.run([scanner.GIT, "-c", "core.fsmonitor=false", "-C", str(root), *args],
            env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            timeout=30, check=True).stdout
    except (OSError, subprocess.SubprocessError):
        raise scanner.Refusal("publication_source_unavailable") from None
    scanner.require(len(value) < 1024 * 1024, "publication_source_unavailable")
    return value.decode("ascii").strip()


def write_report(root, folder, filename, value):
    for path in (root / "artifacts", root / "artifacts" / folder):
        path.mkdir(mode=0o700, exist_ok=True)
        scanner.require(path.is_dir() and path.resolve() == path, "artifact_boundary_invalid")
    descriptor = os.open(root / "artifacts" / folder / filename,
                         os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, "w") as output:
        json.dump(value, output, indent=2, sort_keys=True, allow_nan=False)
        output.write("\n")


def record_iam(root, env):
    _, context = trigger_context(env, root, iam=True)
    scanner.require(git(root, "rev-parse", "HEAD") == context["sourceSha"]
                    and not git(root, "status", "--porcelain", "--untracked-files=normal"),
                    "publication_source_invalid")
    manifest = {"contract": "accesslobby.iam-publication.v1", "repository": REPOSITORY,
        "sourceSha": context["sourceSha"], "sourceTree": source_sha(git(root, "rev-parse", "HEAD^{tree}")),
        "upstream": {"workflow": "Keycloak theme", "event": "push", "branch": "main",
            "runId": context["upstreamRunId"], "attempt": context["upstreamAttempt"]},
        "publisher": {"workflowPath": ".github/workflows/publish-iam.yml", "job": "iam-image",
            "runId": context["publisherRunId"], "attempt": context["publisherAttempt"]},
        "image": {"role": "iam", "repository": REPOSITORIES["iam"], "digest": digest(env.get("PUBLISHED_IAM_DIGEST"))},
        "dockerfileSha256": scanner.sha256(root / "infra/keycloak/Dockerfile"),
        "publisherWorkflowSha256": scanner.sha256(root / ".github/workflows/publish-iam.yml"),
        "liveIamSelected": False}
    write_report(root, "iam-publication", "iam-publication.json", manifest)
    return manifest


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def read_http_body(response, maximum, scope):
    """A complete JSON/ZIP prefix is not a complete declared HTTP body."""
    counts = {}
    for name, _ in response.getheaders():
        name = name.lower()
        counts[name] = counts.get(name, 0) + 1
    critical = {'content-length', 'transfer-encoding', 'content-encoding'}
    scanner.require(not any(counts.get(name, 0) > 1 for name in critical), scope + '_response_headers_invalid')
    declared = response.getheader('content-length')
    transfer = response.getheader('transfer-encoding')
    encoding = response.getheader('content-encoding')
    scanner.require(encoding is None or encoding.lower() == 'identity', scope + '_response_encoding_refused')
    scanner.require(transfer is None or transfer.lower() == 'chunked' and declared is None,
                    scope + '_response_headers_invalid')
    limit_reason = 'artifact_archive_too_large' if scope == 'artifact' else 'github_response_too_large'
    scanner.require(declared is None or re.fullmatch(r'[0-9]{1,20}', declared) and int(declared) <= maximum,
                    limit_reason)
    try:
        data = response.read(maximum + 1)
    except http.client.HTTPException:
        raise scanner.Refusal(scope + '_response_truncated') from None
    scanner.require(len(data) <= maximum, limit_reason)
    scanner.require(declared is None or len(data) == int(declared), scope + '_response_truncated')
    return data


def storage_url(value):
    try:
        scanner.require(isinstance(value, str) and len(value) <= 16_384, "artifact_storage_redirect_untrusted")
        url = urllib.parse.urlsplit(value)
        host = url.hostname or ""
        permitted = (host.endswith(".blob.core.windows.net") or host.endswith(".githubusercontent.com")
                     or host.endswith(".actions.githubusercontent.com") or host.endswith(".s3.amazonaws.com"))
        scanner.require(url.scheme == "https" and permitted and url.port is None
            and url.username is None and url.password is None and not url.fragment,
            "artifact_storage_redirect_untrusted")
    except ValueError:
        raise scanner.Refusal("artifact_storage_redirect_untrusted") from None
    return value


class GitHub:
    def __init__(self, token):
        scanner.require(isinstance(token, str) and 0 < len(token) <= 4096
            and all(32 < ord(char) < 127 for char in token), "github_read_token_missing")
        self.token, self.requests, self.deadline = token, 0, None
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

    def _request(self, path):
        scanner.require(isinstance(path, str) and path.startswith(API_PREFIX)
            and ".." not in path and ":" not in path and "#" not in path, "github_route_untrusted")
        self.requests += 1
        scanner.require(self.requests <= MAX_GITHUB_READS, "github_read_budget_exceeded")
        return urllib.request.Request("https://api.github.com" + path,
            headers={"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2026-03-10",
                     "User-Agent": "accesslobby-published-image-audit", "Authorization": "Bearer " + self.token})

    def timeout(self):
        remaining = 15 if self.deadline is None else self.deadline - time.monotonic()
        scanner.require(remaining > 0, "same_source_iam_publication_blocked")
        return min(15, remaining)

    def json(self, path):
        try:
            with self.opener.open(self._request(path), timeout=self.timeout()) as response:
                scanner.require(response.status == 200, "github_read_failed")
                data = read_http_body(response, 2 * 1024 * 1024, 'github')
        except urllib.error.HTTPError as error:
            error.close()
            raise scanner.Refusal("github_read_failed") from None
        except (OSError, urllib.error.URLError):
            raise scanner.Refusal("github_read_failed") from None
        return scanner.parse_json(data)

    def archive(self, artifact_id):
        try:
            response = self.opener.open(self._request(API_PREFIX + "artifacts/" + str(positive(artifact_id)) + "/zip"), timeout=self.timeout())
            response.close()
            raise scanner.Refusal("artifact_redirect_required")
        except urllib.error.HTTPError as error:
            try:
                scanner.require(error.code == 302, "artifact_download_failed")
                location = error.headers.get("Location", "")
            finally:
                error.close()
        except (OSError, urllib.error.URLError):
            raise scanner.Refusal("artifact_download_failed") from None
        # Separate requests, no API auth header/cookie/proxy inherited at storage.
        for _ in range(3):
            request = urllib.request.Request(storage_url(location), headers={"User-Agent": "accesslobby-published-image-audit"})
            try:
                with self.opener.open(request, timeout=self.timeout()) as response:
                    scanner.require(response.status == 200, "artifact_download_failed")
                    return read_http_body(response, MAX_ARCHIVE, 'artifact')
            except urllib.error.HTTPError as error:
                try:
                    scanner.require(error.code in {301, 302, 303, 307, 308}, "artifact_download_failed")
                    location = error.headers.get("Location", "")
                finally:
                    error.close()
            except (OSError, urllib.error.URLError):
                raise scanner.Refusal("artifact_download_failed") from None
        raise scanner.Refusal("artifact_redirect_budget_exceeded")


def jobs(api, run_id, attempt, name, source, workflow):
    # The documented attempt-specific route binds the attempt. GitHub's job
    # schema does not guarantee a run_attempt field on each returned job.
    value = api.json(API_PREFIX + f"runs/{run_id}/attempts/{attempt}/jobs?per_page=100&page=1")
    scanner.require(isinstance(value, dict) and type(value.get("total_count")) is int
                    and 0 < value["total_count"] <= 100 and isinstance(value.get("jobs"), list)
                    and len(value["jobs"]) == value["total_count"],
                    "publication_job_untrusted")
    matches = [item for item in value["jobs"] if isinstance(item, dict) and item.get("name") == name]
    scanner.require(len(matches) == 1 and positive(matches[0].get("run_id")) == run_id
        and matches[0].get("head_sha") == source and matches[0].get("head_branch") == "main"
        and matches[0].get("workflow_name") == workflow and matches[0].get("status") == "completed"
        and matches[0].get("conclusion") == "success", "publication_job_not_successful")
    if "run_attempt" in matches[0]:
        scanner.require(positive(matches[0]["run_attempt"]) == attempt, "publication_attempt_mismatch")
    return positive(matches[0].get("id"))


def unpack_manifest(data, metadata):
    scanner.require(isinstance(metadata, dict) and metadata.get("expired") is False
        and type(metadata.get("size_in_bytes")) is int and 0 < metadata["size_in_bytes"] <= MAX_ARCHIVE
        and len(data) == metadata["size_in_bytes"], "artifact_metadata_invalid")
    archive_digest = digest(metadata.get("digest"))
    scanner.require("sha256:" + hashlib.sha256(data).hexdigest() == archive_digest, "artifact_digest_mismatch")
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            entries = archive.infolist()
            scanner.require(len(entries) == 1, "artifact_layout_invalid")
            entry = entries[0]
            mode = entry.external_attr >> 16
            scanner.require(entry.filename == "iam-publication.json" and not entry.is_dir()
                and entry.file_size <= MAX_MANIFEST and entry.compress_size <= MAX_ARCHIVE
                and not entry.flag_bits & 1 and entry.compress_type in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED}
                and stat.S_IFMT(mode) in {0, stat.S_IFREG}, "artifact_layout_invalid")
            contents = archive.read(entry)
    except (OSError, ValueError, RuntimeError, zipfile.BadZipFile):
        raise scanner.Refusal("artifact_archive_invalid") from None
    scanner.require(len(contents) <= MAX_MANIFEST, "artifact_manifest_too_large")
    return scanner.parse_json(contents), archive_digest, hashlib.sha256(contents).hexdigest()


def iam_manifest(value, context, publisher, root):
    expected_keys = {"contract", "repository", "sourceSha", "sourceTree", "upstream", "publisher", "image",
                     "dockerfileSha256", "publisherWorkflowSha256", "liveIamSelected"}
    scanner.require(isinstance(value, dict) and set(value) == expected_keys
        and value["contract"] == "accesslobby.iam-publication.v1" and value["repository"] == REPOSITORY
        and value["sourceSha"] == context["sourceSha"]
        and value["sourceTree"] == git(root, "rev-parse", "HEAD^{tree}")
        and value["dockerfileSha256"] == scanner.sha256(root / "infra/keycloak/Dockerfile")
        and value["publisherWorkflowSha256"] == scanner.sha256(root / ".github/workflows/publish-iam.yml")
        and value["liveIamSelected"] is False, "iam_manifest_untrusted")
    scanner.require(isinstance(value["publisher"], dict), "iam_manifest_untrusted")
    positive(value["publisher"].get("runId")); positive(value["publisher"].get("attempt"))
    scanner.require(value["publisher"] == {"workflowPath": ".github/workflows/publish-iam.yml", "job": "iam-image",
        "runId": publisher["runId"], "attempt": publisher["attempt"]}, "iam_manifest_untrusted")
    upstream, image = value["upstream"], value["image"]
    scanner.require(isinstance(upstream, dict) and set(upstream) == {"workflow", "event", "branch", "runId", "attempt"}
        and upstream.get("workflow") == "Keycloak theme" and upstream.get("event") == "push"
        and upstream.get("branch") == "main", "iam_manifest_untrusted")
    positive(upstream.get("runId")); positive(upstream.get("attempt"))
    scanner.require(isinstance(image, dict) and set(image) == {"role", "repository", "digest"}
        and image.get("role") == "iam" and image.get("repository") == REPOSITORIES["iam"], "iam_manifest_untrusted")
    digest(image.get("digest"))
    return value


def iam_never_started(api, source, now):
    listing = api.json(API_PREFIX + "workflows/keycloak-theme.yml/runs?event=push&branch=main"
                       "&head_sha=" + source + "&per_page=20&page=1")
    scanner.require(isinstance(listing, dict) and isinstance(listing.get("workflow_runs"), list)
                    and len(listing["workflow_runs"]) <= 20, "theme_run_listing_invalid")
    themes = [run for run in listing["workflow_runs"] if isinstance(run, dict) and run.get("head_sha") == source]
    # No theme run yet, or one still running, can still lead to a publication.
    return bool(themes) and all(run.get("status") == "completed"
        and (now - scanner.timestamp(run.get("updated_at"))).total_seconds() >= IAM_START_GRACE_SECONDS
        for run in themes)


def read_iam(api, context, root, *, monotonic=time.monotonic, sleep=time.sleep, utcnow=scanner.utcnow):
    deadline = monotonic() + IAM_WAIT_SECONDS
    api.deadline = deadline
    for poll in range(MAX_POLLS):
        listing = api.json(API_PREFIX + "workflows/publish-iam.yml/runs?event=workflow_run&branch=main"
                           "&head_sha=" + context["sourceSha"] + "&per_page=20&page=1")
        scanner.require(isinstance(listing, dict) and isinstance(listing.get("workflow_runs"), list)
                        and len(listing["workflow_runs"]) <= 20, "iam_run_listing_invalid")
        candidates = [run for run in listing["workflow_runs"] if isinstance(run, dict)
                      and run.get("head_sha") == context["sourceSha"]
                      # A superseded commit's skipped run is filed under the newer commit.
                      and not (run.get("status") == "completed" and run.get("conclusion") == "skipped")]
        if candidates:
            selected = max(candidates, key=lambda run: positive(run.get("id")))
            if selected.get("status") == "completed":
                publisher = run_metadata(selected, name="Publish immutable IAM image", path=".github/workflows/publish-iam.yml",
                                         event="workflow_run", source=context["sourceSha"])
                # Read the exact attempt independently; listing metadata alone is insufficient.
                actual = api.json(API_PREFIX + f"runs/{publisher['runId']}/attempts/{publisher['attempt']}")
                actual_proof = run_metadata(actual, name="Publish immutable IAM image", path=".github/workflows/publish-iam.yml",
                             event="workflow_run", source=context["sourceSha"], attempt=publisher["attempt"])
                scanner.require(actual_proof == publisher, "publication_identity_mismatch")
                job_id = jobs(api, publisher["runId"], publisher["attempt"], "iam-image", context["sourceSha"],
                              "Publish immutable IAM image")
                artifacts = api.json(API_PREFIX + f"runs/{publisher['runId']}/artifacts?per_page=100&page=1")
                scanner.require(isinstance(artifacts, dict) and type(artifacts.get("total_count")) is int
                    and 0 <= artifacts["total_count"] <= 100 and isinstance(artifacts.get("artifacts"), list)
                    and len(artifacts["artifacts"]) == artifacts["total_count"],
                    "iam_artifact_listing_invalid")
                matches = [item for item in artifacts["artifacts"] if isinstance(item, dict)
                    and item.get("name") == "accesslobby-iam-publication-" + str(publisher["attempt"])]
                if matches:
                    scanner.require(len(matches) == 1, "iam_artifact_ambiguous")
                    artifact = matches[0]
                    artifact_run = artifact.get("workflow_run")
                    scanner.require(isinstance(artifact_run, dict) and positive(artifact_run.get("id")) == publisher["runId"]
                        and artifact_run.get("head_sha") == context["sourceSha"] and artifact_run.get("head_branch") == "main"
                        and positive(artifact_run.get("repository_id")) == actual["repository"]["id"]
                        and positive(artifact_run.get("head_repository_id")) == actual["repository"]["id"],
                        "iam_artifact_run_mismatch")
                    artifact_id = positive(artifact.get("id"))
                    created = scanner.timestamp(artifact.get("created_at"))
                    scanner.require(scanner.timestamp(actual.get("run_started_at")) <= created
                        <= scanner.timestamp(actual.get("updated_at")), "iam_artifact_attempt_time_mismatch")
                    value, archive_hash, manifest_hash = unpack_manifest(api.archive(artifact_id), artifact)
                    manifest = iam_manifest(value, context, publisher, root)
                    theme = manifest["upstream"]
                    theme_run = api.json(API_PREFIX + f"runs/{theme['runId']}/attempts/{theme['attempt']}")
                    theme_proof = run_metadata(theme_run, name="Keycloak theme", path=".github/workflows/keycloak-theme.yml",
                                 event="push", source=context["sourceSha"], attempt=theme["attempt"])
                    scanner.require(theme_proof["runId"] == theme["runId"], "publication_identity_mismatch")
                    return manifest["image"]["digest"], {**publisher, "jobId": job_id, "upstreamThemeRunId": theme["runId"],
                        "upstreamThemeAttempt": theme["attempt"], "artifactId": artifact_id,
                        "artifactArchiveDigest": archive_hash, "manifestSha256": manifest_hash,
                        "rootSeparatePublisherReviewRequired": True, "liveIamSelected": False}
        elif (poll + 1) % THEME_CHECK_POLLS == 0:
            scanner.require(not iam_never_started(api, context["sourceSha"], utcnow()), "same_source_iam_publication_never_started")
        if poll + 1 == MAX_POLLS or monotonic() >= deadline:
            break
        sleep(min(POLL_SECONDS, max(0, deadline - monotonic())))
    raise scanner.Refusal("same_source_iam_publication_blocked")


def registry_manifest(value):
    scanner.require(isinstance(value, dict) and type(value.get("schemaVersion")) is int
                    and value["schemaVersion"] == 2, "registry_manifest_invalid")
    entries = value.get("manifests")
    if entries is None:
        scanner.require(isinstance(value.get("config"), dict) and isinstance(value.get("layers"), list)
                        and len(value["layers"]) <= 128,
                        "registry_manifest_invalid")
        return {"kind": "single-manifest", "platform": "linux/amd64", "configDigest": digest(value["config"].get("digest"))}
    scanner.require(isinstance(entries, list) and 1 <= len(entries) <= 8, "registry_manifest_invalid")
    runnable, attestations = [], []
    for item in entries:
        scanner.require(isinstance(item, dict) and isinstance(item.get("platform"), dict), "registry_manifest_invalid")
        digest(item.get("digest")); platform = item["platform"]
        if platform.get("os") == "linux" and platform.get("architecture") == "amd64" and not platform.get("variant"):
            runnable.append(item)
        else:
            annotations = item.get("annotations", {})
            scanner.require(isinstance(annotations, dict) and platform.get("os") == "unknown" and platform.get("architecture") == "unknown"
                and annotations.get("vnd.docker.reference.type") == "attestation-manifest", "published_platform_unqualified")
            attestations.append(item)
    scanner.require(len(runnable) == 1 and all(item["annotations"].get("vnd.docker.reference.digest") == runnable[0]["digest"]
                    for item in attestations), "published_platform_unqualified")
    return {"kind": "single-runtime-platform-index", "platform": "linux/amd64",
            "platformManifestDigest": runnable[0]["digest"], "attestationDescriptors": len(attestations)}


def registry_manifest_bytes(raw, expected_digest):
    expected_digest = digest(expected_digest)
    scanner.require(type(raw) is bytes and 0 < len(raw) <= MAX_REGISTRY_MANIFEST,
                    "registry_manifest_bytes_invalid")
    scanner.require("sha256:" + hashlib.sha256(raw).hexdigest() == expected_digest,
                    "registry_manifest_digest_mismatch")
    return registry_manifest(scanner.parse_json(raw))


def pulled_descriptor(value, raw, expected_digest):
    manifest = registry_manifest_bytes(raw, expected_digest)
    media_type = scanner.parse_json(raw).get("mediaType")
    allowed = ({"application/vnd.oci.image.manifest.v1+json", "application/vnd.docker.distribution.manifest.v2+json"}
               if manifest["kind"] == "single-manifest" else
               {"application/vnd.oci.image.index.v1+json", "application/vnd.docker.distribution.manifest.list.v2+json"})
    scanner.require(isinstance(value, dict) and value.get("digest") == expected_digest
        and type(media_type) is str and value.get("mediaType") == media_type and media_type in allowed
        and type(value.get("size")) is int and value["size"] == len(raw),
        "published_image_descriptor_invalid")


class PublishedImages:
    def __init__(self, audit, token, actor):
        scanner.require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9\[\]-]{0,99}", actor or "") is not None,
                        "registry_actor_invalid")
        self.audit, self.refs, self.aliases = audit, [], []
        self.baseline, self.namespace_claimed = None, False
        self.auth = audit.private / "registry-auth"
        self.auth.mkdir(mode=0o700)
        auth = base64.b64encode((actor + ":" + token).encode()).decode("ascii")
        descriptor = os.open(self.auth / "config.json", os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(descriptor, "w") as output:
            json.dump({"auths": {"ghcr.io": {"auth": auth}}}, output)

    def docker(self, *args, **kwargs):
        return self.audit.command([scanner.DOCKER, "--host", "unix:///var/run/docker.sock",
                                   "--config", str(self.auth), *args], **kwargs)

    def ids(self):
        raw = self.audit.docker("image", "ls", "--all", "--no-trunc", "--quiet")[1]
        values = raw.decode("ascii").splitlines()
        scanner.require(len(values) <= 1000 and all(scanner.DIGEST.fullmatch(value) for value in values),
                        "disposable_docker_context_required")
        return set(values)

    def inspect_reference(self, reference):
        image_id = self.audit.docker("image", "inspect", "--format", "{{.Id}}", reference)[1].decode("ascii").strip()
        scanner.require(scanner.DIGEST.fullmatch(image_id), "published_image_identity_invalid")
        repo_digests = scanner.parse_json(self.audit.docker("image", "inspect", "--format", "{{json .RepoDigests}}", reference)[1])
        scanner.require(isinstance(repo_digests, list) and reference in repo_digests, "published_digest_correspondence_failed")
        platform = self.audit.docker("image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", reference)[1]
        scanner.require(platform == b"linux/amd64\n", "published_platform_unqualified")
        return image_id

    def inspect_descriptor(self, reference, raw, expected_digest, image_id):
        scanner.require(image_id == expected_digest, "published_image_identity_invalid")
        value = scanner.parse_json(self.audit.docker("image", "inspect", "--format", "{{json .Descriptor}}", reference)[1])
        pulled_descriptor(value, raw, expected_digest)

    def driver_types(self):
        status = scanner.parse_json(self.audit.docker("info", "--format", "{{json .DriverStatus}}")[1])
        scanner.require(isinstance(status, list) and len(status) <= 32
            and all(isinstance(item, list) and len(item) == 2
                    and all(isinstance(part, str) and len(part) <= 1024 for part in item) for item in status),
            "published_image_model_unqualified")
        return [item for item in status if item[0] == "driver-type"]

    def require_containerd(self):
        scanner.require(self.driver_types() == [["driver-type", "io.containerd.snapshotter.v1"]],
                        "published_image_model_unqualified")

    def require_classic(self, reference, image_id):
        scanner.require(self.driver_types() == [], "published_image_model_unqualified")
        values = scanner.parse_json(self.audit.docker("image", "inspect", reference)[1])
        scanner.require(isinstance(values, list) and len(values) == 1 and isinstance(values[0], dict)
            and values[0].get("Id") == image_id and values[0].get("Descriptor") is None,
            "published_image_model_unqualified")

    def prepare(self, digests):
        scanner.require(self.audit.docker("info", "--format", "{{.OSType}}")[1] == b"linux\n"
            and self.audit.docker("container", "ls", "--all", "--quiet")[1] == b"", "disposable_docker_context_required")
        self.baseline = self.ids()
        tags = self.audit.docker("image", "ls", "--all", "--format", "{{.Repository}}:{{.Tag}}")[1].decode("ascii").splitlines()
        scanner.require(not any(tag.startswith("accesslobby-") or tag.startswith("ghcr.io/wb-devworld/accesslobby-")
                                for tag in tags), "owned_image_namespace_not_empty")
        self.namespace_claimed = True
        mapping = []
        for role in scanner.ROLES:
            reference = REPOSITORIES[role] + "@" + digest(digests[role])
            alias = "accesslobby-" + role + ":ci"
            scanner.require(self.audit.docker("image", "inspect", "--format", "{{.Id}}", reference, allow_failure=True)[0] != 0,
                            "owned_image_namespace_not_empty")
            self.refs.append(reference)  # Cleanup also attempts a failed partial pull.
            root_raw = self.docker("buildx", "imagetools", "inspect", "--raw", reference, timeout=60)[1]
            manifest = registry_manifest_bytes(root_raw, digests[role])
            runtime_reference, runtime_raw = reference, root_raw
            if manifest["kind"] != "single-manifest":
                child_reference = REPOSITORIES[role] + "@" + manifest["platformManifestDigest"]
                runtime_raw = self.docker("buildx", "imagetools", "inspect", "--raw", child_reference, timeout=60)[1]
                child = registry_manifest_bytes(runtime_raw, manifest["platformManifestDigest"])
                scanner.require(child["kind"] == "single-manifest", "registry_manifest_invalid")
                manifest["configDigest"] = child["configDigest"]
            self.docker("image", "pull", "--platform", "linux/amd64", "--quiet", reference, timeout=360)
            image_id = self.inspect_reference(reference)
            identity_model = "classic-config-digest"
            if image_id == manifest["configDigest"]:
                self.require_classic(reference, image_id)
            else:
                scanner.require(image_id == digests[role], "published_image_identity_invalid")
                self.require_containerd()
                self.inspect_descriptor(reference, root_raw, digests[role], image_id)
                identity_model = "containerd-manifest-digest"
                if manifest["kind"] != "single-manifest":
                    runtime_reference = child_reference
                    self.refs.append(runtime_reference)
                    self.docker("image", "pull", "--platform", "linux/amd64", "--quiet", runtime_reference, timeout=360)
                    image_id = self.inspect_reference(runtime_reference)
                    self.inspect_descriptor(runtime_reference, runtime_raw, manifest["platformManifestDigest"], image_id)
            scanner.require(self.audit.docker("image", "inspect", "--format", "{{.Id}}", alias, allow_failure=True)[0] != 0,
                            "owned_image_namespace_not_empty")
            self.aliases.append(alias)
            self.audit.docker("image", "tag", runtime_reference, alias)
            scanner.require(self.audit.image_id(role) == image_id, "published_alias_mismatch")
            mapping.append({"role": role, "publishedReference": reference, "imageId": image_id,
                            "localOwnedAlias": alias, "manifest": manifest,
                            "runtimeReference": runtime_reference, "imageIdModel": identity_model})
        # Scanner DB operations have their own empty config, never package credentials.
        shutil.rmtree(self.auth)
        return mapping

    def correspondence(self, mapping):
        expected = {item["role"]: item["imageId"] for item in mapping}
        scanner.require(len(self.audit.report["images"]) == len(scanner.ROLES)
            and {item["role"]: item["imageId"] for item in self.audit.report["images"]} == expected
            and all(self.audit.image_id(role) == image_id for role, image_id in expected.items()),
            "published_scan_correspondence_failed")

    def cleanup(self):
        errors = []
        for value in [*reversed(self.aliases), *reversed(self.refs)]:
            try:
                self.audit.docker("image", "rm", value, allow_failure=True)
            except Exception:
                errors.append(True)
        if self.auth.exists():
            shutil.rmtree(self.auth)
        if self.namespace_claimed:
            names = self.audit.docker("image", "ls", "--all", "--digests", "--format",
                                     "{{.Repository}}:{{.Tag}}@{{.Digest}}")[1].decode("ascii").splitlines()
            scanner.require(not any(name.startswith("accesslobby-") or name.startswith("ghcr.io/wb-devworld/accesslobby-")
                                    for name in names), "owned_image_cleanup_failed")
        if self.baseline is not None:
            scanner.require(self.ids() == self.baseline, "owned_image_cleanup_failed")
        scanner.require(not errors, "owned_image_cleanup_failed")


def audit_published(root, env):
    runner_temp, context = trigger_context(env, root)
    scanner.require(scanner.sha256(root / "infra/scripts/container_image_audit.py") == SCANNER_HELPER_SHA256,
                    "reviewed_scanner_helper_changed")
    scanner.require(git(root, "rev-parse", "HEAD") == context["sourceSha"]
                    and not git(root, "status", "--porcelain", "--untracked-files=normal"),
                    "publication_source_invalid")
    api = GitHub(env.get("PUBLISHED_IMAGE_AUDIT_TOKEN"))
    upstream = api.json(API_PREFIX + f"runs/{context['upstreamRunId']}/attempts/{context['upstreamAttempt']}")
    ci = run_metadata(upstream, name="CI", path=".github/workflows/ci.yml", event="push",
                      source=context["sourceSha"], attempt=context["upstreamAttempt"])
    scanner.require(ci["runId"] == context["upstreamRunId"], "publication_identity_mismatch")
    current = api.json(API_PREFIX + f"runs/{context['publisherRunId']}/attempts/{context['publisherAttempt']}")
    app = run_metadata(current, name="Publish immutable images", path=".github/workflows/publish.yml", event="workflow_run",
                       source=context["sourceSha"], attempt=context["publisherAttempt"], completed=False)
    scanner.require(app["runId"] == context["publisherRunId"], "publication_identity_mismatch")
    app["imagesJobId"] = jobs(api, context["publisherRunId"], context["publisherAttempt"], "images", context["sourceSha"],
                              "Publish immutable images")
    app["digestSource"] = "needs.images exact build-push output digests"
    digests = {role: digest(env.get(name)) for role, name in OUTPUT_ENV.items()}
    iam_digest, iam = read_iam(api, context, root)
    digests["iam"] = iam_digest
    audit = scanner.Audit(root, runner_temp, context["sourceSha"])
    images = None
    audit.report.update({"contract": "accesslobby.published-container-image-audit.v1",
        "scope": "five exact publisher-output digests; single linux/amd64 runtime platform; no deployment approval",
        "publication": {"repository": REPOSITORY, "sourceSha": context["sourceSha"], "upstreamCI": ci,
            "appPublisher": app, "iamPublisher": iam}, "promotionAuthorized": False, "liveIamSelected": False})
    try:
        images = PublishedImages(audit, api.token, env.get("GITHUB_ACTOR"))
        audit.report["publishedImageMapping"] = images.prepare(digests)
        audit.run()  # Same unchanged coverage, DB freshness, runtime, privacy and severity checks.
        images.correspondence(audit.report["publishedImageMapping"])
    except scanner.Refusal as error:
        audit.report["passed"] = False
        audit.report["failures"].append(error.args[0])
    except Exception:
        audit.report["passed"] = False
        audit.report["failures"].append("published_audit_internal_failure")
    finally:
        try:
            if images:
                images.cleanup()
            audit.report["ownedImagesRemoved"] = True
        except Exception:
            audit.report["passed"] = False
            audit.report["failures"].append("owned_image_cleanup_failed")
        try:
            audit.cleanup()
            scanner.require(not audit.private.exists(), "raw_cleanup_failed")
            audit.report["rawTemporaryDataRemoved"] = True
        except Exception:
            audit.report["passed"] = False
            audit.report["failures"].append("raw_cleanup_failed")
        audit.report["completedAt"] = scanner.utcnow().isoformat()
        write_report(root, "published-container-image-audit", "report.json", audit.report)
    return audit.report["passed"]


def main():
    root = Path(__file__).resolve().parents[2]
    if sys.argv[1:] == ["--check-exceptions"]:
        try:
            require_approved_exceptions(root)
        except scanner.Refusal as error:
            print("::error title=Image exceptions::" + error.args[0])
            return 1
        print("Every image exception is owner approved.")
        return 0
    reason, passed = "published_audit_internal_failure", False
    try:
        if sys.argv[1:] == ["--record-iam-publication"]:
            record_iam(root, os.environ)
            reason, passed = "iam_publication_manifest_recorded", True
        else:
            scanner.require(len(sys.argv) == 1, "arguments_not_allowed")
            passed = audit_published(root, os.environ)
            reason = "qualified_published_images" if passed else "published_image_audit_failed"
    except scanner.Refusal as error:
        reason = error.args[0]
    except Exception:
        pass
    if not passed and sys.argv[1:] != ["--record-iam-publication"]:
        # Retain a fixed BLOCKED/FAIL artifact even when publication proof fails
        # before scanner construction. A local/non-CI invocation writes nothing.
        try:
            _, context = trigger_context(os.environ, root)
            target = root / "artifacts/published-container-image-audit/report.json"
            if not target.exists():
                write_report(root, "published-container-image-audit", "report.json", {
                    "contract": "accesslobby.published-container-image-audit.v1", "passed": False,
                    "result": "BLOCKED" if reason in {"same_source_iam_publication_blocked",
                        "same_source_iam_publication_never_started"} else "FAIL",
                    "sourceCommit": context["sourceSha"], "publisherRunId": context["publisherRunId"],
                    "publisherAttempt": context["publisherAttempt"], "failures": [reason],
                    "promotionAuthorized": False, "liveIamSelected": False, "images": []})
        except Exception:
            pass
    print(json.dumps({"contract": "accesslobby.published-container-image-audit-result.v1", "passed": passed, "reason": reason}))
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
