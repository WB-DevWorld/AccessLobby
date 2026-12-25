"""Source-only trust/parser/orchestration tests; no network, Docker or scanner."""
from copy import deepcopy
from contextlib import redirect_stdout
from datetime import timedelta
import hashlib
from http.client import HTTPResponse
import io
import json
import os
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import patch
import urllib.error
import warnings
import zipfile

from infra.scripts import published_container_image_audit as audit

ROOT = Path(__file__).resolve().parents[2]
SOURCE, TREE = "a" * 40, "b" * 40
DIGEST = "sha256:" + "c" * 64
CONFIG_RAW = b'{"architecture":"amd64","os":"linux","rootfs":{"type":"layers","diff_ids":[]},"config":{}}'
IMAGE = "sha256:" + hashlib.sha256(CONFIG_RAW).hexdigest()
SECRET = "private-github-token-never-export"


def workflow_run(name="Publish immutable IAM image", path=".github/workflows/publish-iam.yml",
                 event="workflow_run", run_id=30, attempt=2, complete=True):
    return {"id": run_id, "run_attempt": attempt, "name": name, "path": path, "event": event,
        "head_sha": SOURCE, "head_branch": "main", "repository": {"full_name": audit.REPOSITORY, "id": 1},
        "head_repository": {"full_name": audit.REPOSITORY, "id": 1},
        "status": "completed" if complete else "in_progress", "conclusion": "success" if complete else None,
        "run_started_at": "2026-11-28T21:00:00Z", "updated_at": "2026-11-28T21:05:00Z"}


def manifest():
    return {"contract": "accesslobby.iam-publication.v1", "repository": audit.REPOSITORY,
        "sourceSha": SOURCE, "sourceTree": TREE,
        "upstream": {"workflow": "Keycloak theme", "event": "push", "branch": "main", "runId": 20, "attempt": 1},
        "publisher": {"workflowPath": ".github/workflows/publish-iam.yml", "job": "iam-image", "runId": 30, "attempt": 2},
        "image": {"role": "iam", "repository": audit.REPOSITORIES["iam"], "digest": DIGEST},
        "dockerfileSha256": audit.scanner.sha256(ROOT / "infra/keycloak/Dockerfile"),
        "publisherWorkflowSha256": audit.scanner.sha256(ROOT / ".github/workflows/publish-iam.yml"),
        "liveIamSelected": False}


def archive(contents=None, *, filename="iam-publication.json", extra=False, mode=None):
    if contents is None:
        contents = json.dumps(manifest()).encode()
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as value:
        entry = zipfile.ZipInfo(filename)
        if mode is not None:
            entry.create_system = 3
            entry.external_attr = mode << 16
        value.writestr(entry, contents)
        if extra:
            value.writestr("other.json", "{}")
    data = output.getvalue()
    metadata = {"id": 99, "name": "accesslobby-iam-publication-2", "expired": False,
        "created_at": "2026-11-28T21:04:00Z",
        "size_in_bytes": len(data), "digest": "sha256:" + hashlib.sha256(data).hexdigest(),
        "workflow_run": {"id": 30, "head_sha": SOURCE, "head_branch": "main", "repository_id": 1, "head_repository_id": 1}}
    return data, metadata


def single_manifest():
    return {"schemaVersion": 2, "config": {"digest": IMAGE}, "layers": [{"digest": DIGEST}]}


def index_manifest():
    return {"schemaVersion": 2, "manifests": [
        {"digest": DIGEST, "platform": {"os": "linux", "architecture": "amd64"}},
        {"digest": "sha256:" + "e" * 64, "platform": {"os": "unknown", "architecture": "unknown"},
         "annotations": {"vnd.docker.reference.type": "attestation-manifest", "vnd.docker.reference.digest": DIGEST}}]}


class ReviewedHelperTests(unittest.TestCase):
    def test_reviewed_scanner_helper_hash_matches_the_committed_helper(self):
        self.assertEqual(audit.SCANNER_HELPER_SHA256,
                         audit.scanner.sha256(ROOT / "infra/scripts/container_image_audit.py"))


class RunTests(unittest.TestCase):
    def validate(self, value, **kwargs):
        return audit.run_metadata(value, name="Publish immutable IAM image", path=".github/workflows/publish-iam.yml",
                                  event="workflow_run", source=SOURCE, **kwargs)

    def test_exact_run_attempt_source_and_repository_provenance(self):
        result = self.validate(workflow_run(), attempt=2)
        self.assertEqual(result["runId"], 30)
        self.assertEqual(result["sourceSha"], SOURCE)

    def test_fork_pr_other_source_branch_path_failure_and_bad_identity_refuse(self):
        changes = [lambda x: x["head_repository"].update(full_name="someone/fork"),
                   lambda x: x.update(event="pull_request"), lambda x: x.update(head_sha="f" * 40),
                   lambda x: x.update(head_branch="feature"), lambda x: x.update(path=".github/workflows/other.yml"),
                   lambda x: x.update(conclusion="failure"), lambda x: x.update(run_attempt=True),
                   lambda x: x["head_repository"].update(id=2)]
        for change in changes:
            value = workflow_run(); change(value)
            with self.assertRaises(audit.scanner.Refusal):
                self.validate(value)
        with self.assertRaises(audit.scanner.Refusal):
            self.validate(workflow_run(), attempt=3)

    def test_in_progress_is_allowed_only_for_current_app_publisher(self):
        value = workflow_run(complete=False)
        self.validate(value, completed=False)
        with self.assertRaises(audit.scanner.Refusal):
            self.validate(value)

    def test_digest_is_exact_sha_not_moving_tag_or_foreign_repository(self):
        for value in ("latest", "sha-main", "ghcr.io/other@" + DIGEST, "SHA256:" + "c" * 64, None):
            with self.assertRaises(audit.scanner.Refusal):
                audit.digest(value)
        self.assertEqual(audit.digest(DIGEST), DIGEST)

    def test_local_execution_refuses_before_network_docker_or_scanner(self):
        output = io.StringIO()
        with patch.dict(os.environ, {}, clear=True), patch.object(audit.sys, "argv", ["audit"]), \
             patch.object(audit.urllib.request.OpenerDirector, "open", side_effect=AssertionError("no network")), \
             patch.object(audit.subprocess, "run", side_effect=AssertionError("no process")), redirect_stdout(output):
            self.assertEqual(audit.main(), 1)
        self.assertEqual(json.loads(output.getvalue())["reason"], "disposable_github_ci_required")


class ArchiveTests(unittest.TestCase):
    def test_exact_digest_and_single_small_json_entry(self):
        data, metadata = archive()
        value, archive_digest, manifest_digest = audit.unpack_manifest(data, metadata)
        self.assertEqual(value, manifest())
        self.assertEqual(archive_digest, metadata["digest"])
        self.assertEqual(len(manifest_digest), 64)

    def test_corrupt_hash_expired_size_or_missing_digest_refuse(self):
        data, metadata = archive()
        for change in (lambda x: x.update(digest="sha256:" + "f" * 64), lambda x: x.update(expired=True),
                       lambda x: x.update(size_in_bytes=True), lambda x: x.update(size_in_bytes=len(data) + 1),
                       lambda x: x.pop("digest")):
            item = deepcopy(metadata); change(item)
            with self.assertRaises(audit.scanner.Refusal):
                audit.unpack_manifest(data, item)

    def test_no_extra_path_symlink_directory_or_oversized_inflate(self):
        cases = [{"filename": "../iam-publication.json"}, {"extra": True},
                 {"mode": stat.S_IFLNK | 0o777}, {"mode": stat.S_IFDIR | 0o755},
                 {"contents": b"x" * (audit.MAX_MANIFEST + 1)}]
        for options in cases:
            data, metadata = archive(**options)
            with self.assertRaises(audit.scanner.Refusal):
                audit.unpack_manifest(data, metadata)

    def test_duplicate_keys_and_nonfinite_json_refuse(self):
        for raw in (b'{"a":1,"a":2}', b'{"value":NaN}'):
            data, metadata = archive(raw)
            with self.assertRaises(audit.scanner.Refusal):
                audit.unpack_manifest(data, metadata)

    def test_manifest_binds_upstream_build_output_source_tree_and_independent_publisher_attempt(self):
        context = {"sourceSha": SOURCE}
        publisher = {"runId": 30, "attempt": 2}
        with patch.object(audit, "git", return_value=TREE):
            self.assertEqual(audit.iam_manifest(manifest(), context, publisher, ROOT)["image"]["digest"], DIGEST)
            for change in (lambda x: x.update(sourceSha="f" * 40), lambda x: x.update(liveIamSelected=True),
                           lambda x: x["publisher"].update(attempt=1), lambda x: x["upstream"].update(event="pull_request"),
                           lambda x: x["image"].update(repository="ghcr.io/other/image"),
                           lambda x: x.update(sourceTree="f" * 40), lambda x: x.update(extra=SECRET)):
                value = manifest(); change(value)
                with self.assertRaises(audit.scanner.Refusal):
                    audit.iam_manifest(value, context, publisher, ROOT)


class Response:
    def __init__(self, value):
        self.value, self.status = value, 200
    def __enter__(self):
        return self
    def __exit__(self, *args):
        pass
    def read(self, limit):
        return self.value[:limit]
    def getheaders(self):
        return []
    def getheader(self, _name):
        return None
    def close(self):
        pass


class HttpTests(unittest.TestCase):
    def wire_response(self, body, headers=(), *, chunked=False):
        wire = hex(len(body))[2:].encode() + b'\r\n' + body + b'\r\n0\r\n\r\n' if chunked else body
        raw = b'HTTP/1.1 200 OK\r\n' + b''.join(name + b': ' + value + b'\r\n' for name, value in headers) + b'Connection: close\r\n\r\n' + wire
        class Socket:
            def makefile(self, *_args): return io.BytesIO(raw)
        response = HTTPResponse(Socket()); response.begin()
        return response

    def test_complete_json_prefix_cannot_hide_an_incomplete_declared_body(self):
        body = b'{"id":1}'
        api = audit.GitHub(SECRET)
        with patch.object(api.opener, 'open', return_value=self.wire_response(body, [(b'Content-Length', b'111')])):
            with self.assertRaisesRegex(audit.scanner.Refusal, '^github_response_truncated$'):
                api.json(audit.API_PREFIX + 'runs/1')

    def test_complete_zip_prefix_cannot_hide_an_incomplete_storage_body(self):
        data, _ = archive()
        api = audit.GitHub(SECRET)
        redirect = urllib.error.HTTPError('https://api.github.com/owned', 302, 'redirect',
                                         {'Location': 'https://productionresultssa1.blob.core.windows.net/owned'}, io.BytesIO())
        response = self.wire_response(data, [(b'Content-Length', str(len(data) + 100).encode())])
        with patch.object(api.opener, 'open', side_effect=[redirect, response]):
            with self.assertRaisesRegex(audit.scanner.Refusal, '^artifact_response_truncated$'):
                api.archive(99)

    def test_actual_json_transport_accepts_complete_length_chunked_and_close_delimited(self):
        body = b'{"id":1}'
        cases = [([(b'Content-Length', str(len(body)).encode())], False),
                 ([(b'Transfer-Encoding', b'chunked')], True), ([], False)]
        for headers, chunked in cases:
            with self.subTest(headers=headers):
                api = audit.GitHub(SECRET)
                with patch.object(api.opener, 'open', return_value=self.wire_response(body, headers, chunked=chunked)):
                    self.assertEqual(api.json(audit.API_PREFIX + 'runs/1'), {'id': 1})

    def test_ambiguous_encoded_and_truncated_chunked_transport_refuses_before_parse(self):
        body = b'{"id":1}'
        cases = [([(b'Transfer-Encoding', b'chunked'), (b'Content-Length', str(len(body)).encode())], True),
                 ([(b'Transfer-Encoding', b'chunked'), (b'Transfer-Encoding', b'chunked')], True),
                 ([(b'Transfer-Encoding', b'identity')], False),
                 ([(b'Content-Encoding', b'gzip')], False),
                 ([(b'Content-Length', b'8'), (b'Content-Length', b'8')], False)]
        for headers, chunked in cases:
            with self.subTest(headers=headers):
                api = audit.GitHub(SECRET)
                with patch.object(api.opener, 'open', return_value=self.wire_response(body, headers, chunked=chunked)):
                    with self.assertRaises(audit.scanner.Refusal): api.json(audit.API_PREFIX + 'runs/1')
        response = self.wire_response(body, [(b'Transfer-Encoding', b'chunked')], chunked=True)
        response.fp = io.BytesIO(b'8\r\n{"id":1}')
        api = audit.GitHub(SECRET)
        with patch.object(api.opener, 'open', return_value=response):
            with self.assertRaisesRegex(audit.scanner.Refusal, '^github_response_truncated$'):
                api.json(audit.API_PREFIX + 'runs/1')

    def test_artifact_redirect_never_forwards_api_authorization_to_signed_storage(self):
        api = audit.GitHub(SECRET)
        calls = []
        class Opener:
            def open(self, request, **kwargs):
                calls.append(request)
                if len(calls) == 1:
                    raise urllib.error.HTTPError(request.full_url, 302, "redirect", {
                        "Location": "https://productionresultssa1.blob.core.windows.net/artifact?sig=private-signed-url"}, io.BytesIO())
                return Response(b"bounded zip bytes")
        api.opener = Opener()
        self.assertEqual(api.archive(99), b"bounded zip bytes")
        self.assertEqual(calls[0].get_header("Authorization"), "Bearer " + SECRET)
        self.assertEqual(calls[0].host, "api.github.com")
        self.assertIsNone(calls[1].get_header("Authorization"))
        self.assertIsNone(calls[1].get_header("Cookie"))
        self.assertNotIn(SECRET, calls[1].full_url)

    def test_non_api_route_and_untrusted_storage_redirect_refuse(self):
        api = audit.GitHub(SECRET)
        for path in ("https://evil.test", "/repos/other/repo/actions/runs/1", audit.API_PREFIX + "../other"):
            with self.assertRaises(audit.scanner.Refusal):
                api._request(path)
        for url in ("http://productionresultssa1.blob.core.windows.net/a", "https://127.0.0.1/private",
                    "https://user:pass@productionresultssa1.blob.core.windows.net/a", "https://evil.test/a"):
            with self.assertRaises(audit.scanner.Refusal):
                audit.storage_url(url)

    def test_api_read_errors_and_missing_token_never_echo_private_values(self):
        for value in (None, "", SECRET + "\n"):
            with self.assertRaises(audit.scanner.Refusal) as result:
                audit.GitHub(value)
            self.assertNotIn(SECRET, str(result.exception))
        api = audit.GitHub(SECRET)
        with patch.object(api.opener, "open", side_effect=OSError(SECRET)):
            with self.assertRaises(audit.scanner.Refusal) as result:
                api.json(audit.API_PREFIX + "runs/1")
        self.assertEqual(str(result.exception), "github_read_failed")

    def test_http_budget_and_deadline_fail_closed_without_network(self):
        api = audit.GitHub(SECRET)
        api.requests = audit.MAX_GITHUB_READS
        with self.assertRaisesRegex(audit.scanner.Refusal, "github_read_budget_exceeded"):
            api._request(audit.API_PREFIX + "runs/1")
        api.requests, api.deadline = 0, 0
        with patch.object(api.opener, "open", side_effect=AssertionError("no network")):
            with self.assertRaisesRegex(audit.scanner.Refusal, "same_source_iam_publication_blocked"):
                api.json(audit.API_PREFIX + "runs/1")


class FakeGitHub:
    def __init__(self, *, empty=False, missing=False):
        self.data, self.artifact = archive()
        self.empty, self.missing = empty, missing
        self.calls = []
        self.publisher = workflow_run()
        self.theme = workflow_run("Keycloak theme", ".github/workflows/keycloak-theme.yml", "push", 20, 1)
    def json(self, path):
        self.calls.append(path)
        if "workflows/publish-iam.yml/runs?" in path:
            return {"workflow_runs": [] if self.empty else [self.publisher]}
        if path.endswith("/attempts/2"):
            return self.publisher
        if "/jobs?" in path:
            return {"total_count": 1, "jobs": [{"id": 301, "run_id": 30, "head_sha": SOURCE, "head_branch": "main",
                                               "workflow_name": "Publish immutable IAM image", "name": "iam-image",
                                               "status": "completed", "conclusion": "success"}]}
        if "/artifacts?" in path:
            return {"total_count": 0 if self.missing else 1, "artifacts": [] if self.missing else [self.artifact]}
        if path.endswith("/attempts/1"):
            return self.theme
        raise AssertionError("Unexpected fixed fake route")
    def archive(self, artifact_id):
        assert artifact_id == 99
        return self.data


class ReadbackTests(unittest.TestCase):
    def test_real_manifest_contract_binds_iam_job_artifact_checksum_and_theme_source(self):
        api = FakeGitHub()
        with patch.object(audit, "git", return_value=TREE):
            value, provenance = audit.read_iam(api, {"sourceSha": SOURCE}, ROOT)
        self.assertEqual(value, DIGEST)
        self.assertEqual(provenance["artifactArchiveDigest"], api.artifact["digest"])
        self.assertEqual(provenance["jobId"], 301)
        self.assertFalse(provenance["liveIamSelected"])
        self.assertTrue(provenance["rootSeparatePublisherReviewRequired"])

    def test_skipped_run_of_a_superseded_commit_is_ignored(self):
        api = FakeGitHub()
        skipped = {**workflow_run(), "id": 31, "conclusion": "skipped"}
        original = api.json
        api.json = lambda path: ({"workflow_runs": [skipped, api.publisher]}
                                 if "workflows/publish-iam.yml/runs?" in path else original(path))
        with patch.object(audit, "git", return_value=TREE):
            self.assertEqual(audit.read_iam(api, {"sourceSha": SOURCE}, ROOT)[0], DIGEST)

    def test_missing_publication_or_manifest_is_bounded_blocked_not_skipped(self):
        for api in (FakeGitHub(empty=True), FakeGitHub(missing=True)):
            clock = [0]
            with patch.object(audit, "MAX_POLLS", 3), patch.object(audit, "git", return_value=TREE):
                with self.assertRaisesRegex(audit.scanner.Refusal, "same_source_iam_publication_blocked"):
                    audit.read_iam(api, {"sourceSha": SOURCE}, ROOT, monotonic=lambda: clock[0],
                                   sleep=lambda seconds: clock.__setitem__(0, clock[0] + seconds))
            self.assertLessEqual(clock[0], audit.IAM_WAIT_SECONDS)
            self.assertEqual(sum("workflows/publish-iam.yml" in value for value in api.calls), 3)

    def never_started(self, themes, *, skipped=(), polls=12):
        """Wait on a commit without an IAM publisher run; its clock starts as the theme run in workflow_run() ends."""
        api, clock = FakeGitHub(empty=True), [0]
        original = api.json
        def read(path):
            if "workflows/keycloak-theme.yml/runs?" in path:
                api.calls.append(path)
                return {"workflow_runs": themes}
            return {"workflow_runs": list(skipped)} if skipped and "publish-iam.yml/runs?" in path else original(path)
        api.json = read
        start = audit.scanner.timestamp("2026-11-28T21:05:00Z")
        with patch.object(audit, "MAX_POLLS", polls), self.assertRaises(audit.scanner.Refusal) as refused:
            audit.read_iam(api, {"sourceSha": SOURCE}, ROOT, monotonic=lambda: clock[0],
                           sleep=lambda seconds: clock.__setitem__(0, clock[0] + seconds),
                           utcnow=lambda: start + timedelta(seconds=clock[0]))
        return refused.exception.args[0], clock[0]

    def test_commit_replaced_before_its_iam_publication_ends_soon_after_its_theme_run(self):
        # 24 December 2026, 7540326f: the only IAM run was skipped and filed under the newer commit.
        theme = workflow_run("Keycloak theme", ".github/workflows/keycloak-theme.yml", "push", 20, 1)
        elsewhere = {**workflow_run(), "head_sha": "f" * 40, "conclusion": "skipped"}
        for themes in ([theme], [{**theme, "conclusion": "failure"}]):
            reason, waited = self.never_started(themes, skipped=[elsewhere], polls=audit.MAX_POLLS)
            self.assertEqual(reason, "same_source_iam_publication_never_started")
            self.assertGreaterEqual(waited, audit.IAM_START_GRACE_SECONDS)
            self.assertLess(waited, audit.IAM_START_GRACE_SECONDS + audit.THEME_CHECK_POLLS * audit.POLL_SECONDS)

    def test_publication_that_can_still_start_is_waited_for(self):
        theme = workflow_run("Keycloak theme", ".github/workflows/keycloak-theme.yml", "push", 20, 1)
        running = {**theme, "status": "in_progress", "conclusion": None}
        for themes in ([], [running], [theme, running], [{**theme, "head_sha": "f" * 40}]):
            reason, _ = self.never_started(themes, polls=30)
            self.assertEqual(reason, "same_source_iam_publication_blocked")

    def test_full_wait_stays_within_the_github_read_budget(self):
        # audit_published makes three reads before the wait; a publication found on the last poll needs five more.
        reads = 3 + audit.MAX_POLLS + audit.MAX_POLLS // audit.THEME_CHECK_POLLS + 5
        self.assertLessEqual(reads, audit.MAX_GITHUB_READS)

    def test_wrong_theme_source_artifact_attempt_run_or_checksum_refuses(self):
        for change in (lambda x: x.theme.update(head_sha="f" * 40),
                       lambda x: x.artifact["workflow_run"].update(id=31),
                       lambda x: x.artifact.update(digest="sha256:" + "f" * 64),
                       lambda x: x.artifact.update(created_at="2026-11-28T20:59:59Z"),
                       lambda x: x.publisher.update(conclusion="failure")):
            api = FakeGitHub(); change(api)
            with patch.object(audit, "git", return_value=TREE), self.assertRaises(audit.scanner.Refusal):
                audit.read_iam(api, {"sourceSha": SOURCE}, ROOT)


class JobContractTests(unittest.TestCase):
    def test_documented_attempt_route_is_authoritative_without_undocumented_job_attempt_field(self):
        seen = []
        class API:
            def json(self, path):
                seen.append(path)
                return {"total_count": 1, "jobs": [{"id": 401, "run_id": 40, "name": "images",
                    "head_sha": SOURCE, "head_branch": "main", "workflow_name": "Publish immutable images",
                    "status": "completed", "conclusion": "success"}]}
        self.assertEqual(audit.jobs(API(), 40, 2, "images", SOURCE, "Publish immutable images"), 401)
        self.assertEqual(seen, [audit.API_PREFIX + "runs/40/attempts/2/jobs?per_page=100&page=1"])

    def test_wrong_source_branch_workflow_or_present_wrong_attempt_refuses(self):
        for key, value in (("head_sha", "f" * 40), ("head_branch", "feature"), ("workflow_name", "other"),
                           ("run_attempt", 1), ("run_attempt", True)):
            class API:
                def json(self, path):
                    item = {"id": 401, "run_id": 40, "name": "images", "head_sha": SOURCE,
                        "head_branch": "main", "workflow_name": "Publish immutable images",
                        "status": "completed", "conclusion": "success"}
                    item[key] = value
                    return {"total_count": 1, "jobs": [item]}
            with self.subTest(key=key), self.assertRaises(audit.scanner.Refusal):
                audit.jobs(API(), 40, 2, "images", SOURCE, "Publish immutable images")


class FakeScan:
    def __init__(self, folder, *, mismatch=False, model="classic", single=False):
        self.private, self.entries = Path(folder), {}
        self.env, self.report, self.calls = {}, {"images": []}, []
        self.mismatch, self.model = mismatch, model
        child = single_manifest()
        child["mediaType"] = "application/vnd.oci.image.manifest.v1+json"
        self.child_raw = json.dumps(child, separators=(",", ":")).encode()
        self.child_digest = "sha256:" + hashlib.sha256(self.child_raw).hexdigest()
        index = index_manifest()
        index["mediaType"] = "application/vnd.oci.image.index.v1+json"
        index["manifests"][0]["digest"] = self.child_digest
        index["manifests"][1]["annotations"]["vnd.docker.reference.digest"] = self.child_digest
        self.index_raw = json.dumps(index, separators=(",", ":")).encode()
        self.index_digest = "sha256:" + hashlib.sha256(self.index_raw).hexdigest()
        self.root_digest = self.child_digest if single else self.index_digest
        self.manifests = {self.index_digest: self.index_raw, self.child_digest: self.child_raw}
        self.driver_status = [["driver-type", "io.containerd.snapshotter.v1"]] if model == "containerd" else []
        self.descriptors, self.descriptor_overrides, self.pulled_ids = {}, {}, {}
        self.repo_overrides, self.platform_overrides, self.alias_id = {}, {}, None
    def docker(self, *args, **kwargs):
        self.calls.append(args)
        if args[:2] == ("info", "--format"):
            return (0, json.dumps(self.driver_status).encode(), b"") if args[2] == "{{json .DriverStatus}}" else (0, b"linux\n", b"")
        if args[:3] == ("container", "ls", "--all"):
            return 0, b"", b""
        if args[:3] == ("image", "ls", "--all"):
            values = sorted(set(self.entries.values())) if "--quiet" in args else sorted(self.entries)
            return 0, ("\n".join(values) + ("\n" if values else "")).encode(), b""
        if args[:2] == ("image", "inspect"):
            reference, fmt = args[-1], args[3] if args[2] == "--format" else None
            if reference not in self.entries:
                return 1, b"", b"private error discarded"
            selected = reference.rsplit("@", 1)[-1]
            if fmt is None:
                value = {"Id": self.entries[reference]}
                if self.model == "containerd" or selected in self.descriptor_overrides:
                    value["Descriptor"] = self.descriptor_overrides.get(selected, self.descriptors[reference])
                return 0, json.dumps([value]).encode(), b""
            if fmt == "{{.Id}}":
                return 0, (self.entries[reference] + "\n").encode(), b""
            if fmt == "{{json .RepoDigests}}":
                return 0, json.dumps([] if self.mismatch else self.repo_overrides.get(selected, [reference])).encode(), b""
            if fmt == "{{.Os}}/{{.Architecture}}":
                return 0, self.platform_overrides.get(selected, b"linux/amd64\n"), b""
            if fmt == "{{json .Descriptor}}":
                return 0, json.dumps(self.descriptor_overrides.get(selected, self.descriptors[reference])).encode(), b""
        if args[:2] == ("image", "tag"):
            self.entries[args[3]] = self.alias_id or self.entries[args[2]]
            return 0, b"", b""
        if args[:2] == ("image", "rm"):
            self.entries.pop(args[2], None)
            self.descriptors.pop(args[2], None)
            return 0, b"", b""
        raise AssertionError("Unexpected fixed fake Docker metadata route")
    def command(self, args, **kwargs):
        self.calls.append(tuple(args))
        split = args.index("--config") + 2
        command = args[split:]
        if command[:4] == ["buildx", "imagetools", "inspect", "--raw"]:
            return 0, self.manifests[command[-1].rsplit("@", 1)[1]], b""
        if command[:2] == ["image", "pull"]:
            reference = command[-1]
            selected = reference.rsplit("@", 1)[1]
            self.entries[reference] = self.pulled_ids.get(selected, selected if self.model == "containerd" else IMAGE)
            raw = self.manifests[selected]
            self.descriptors[reference] = {"digest": selected, "mediaType": json.loads(raw)["mediaType"], "size": len(raw)}
            return 0, b"", b""
        raise AssertionError("Unexpected fixed fake authenticated Docker route")
    def image_id(self, role):
        return self.entries["accesslobby-" + role + ":ci"]


class FullSourceFlowTests(unittest.TestCase):
    def test_fixed_five_exact_pulls_are_bound_to_scanned_ids_and_cleanup_restores_empty_context(self):
        with tempfile.TemporaryDirectory() as folder:
            scan = FakeScan(folder)
            value = audit.PublishedImages(scan, SECRET, "github-actions[bot]")
            mapping = value.prepare({role: scan.index_digest for role in audit.scanner.ROLES})
            self.assertFalse(value.auth.exists(), "Credentials must be removed before original scanner starts")
            self.assertEqual(len(mapping), 5)
            scan.report["images"] = [{"role": item["role"], "imageId": item["imageId"]} for item in mapping]
            value.correspondence(mapping)
            for item in mapping:
                self.assertEqual(item["publishedReference"], audit.REPOSITORIES[item["role"]] + "@" + scan.index_digest)
                self.assertEqual(item["manifest"]["platformManifestDigest"], scan.child_digest)
                self.assertEqual(item["manifest"]["configDigest"], item["imageId"])
            raw_reads = [call for call in scan.calls if "imagetools" in call]
            self.assertEqual(len(raw_reads), 10)
            self.assertTrue(all(call[-5:-1] == ("buildx", "imagetools", "inspect", "--raw") for call in raw_reads))
            self.assertNotIn(SECRET, json.dumps(mapping) + json.dumps(scan.calls) + json.dumps(scan.env))
            value.cleanup()
            self.assertEqual(scan.entries, {})

    def test_classic_single_and_containerd_index_or_single_use_verified_runtime_identity(self):
        for model, single in (("classic", True), ("containerd", False), ("containerd", True)):
            with self.subTest(model=model, single=single), tempfile.TemporaryDirectory() as folder:
                scan = FakeScan(folder, model=model, single=single)
                value = audit.PublishedImages(scan, SECRET, "github-actions[bot]")
                mapping = value.prepare({role: scan.root_digest for role in audit.scanner.ROLES})
                expected_id = IMAGE if model == "classic" else scan.child_digest
                for item in mapping:
                    runtime = audit.REPOSITORIES[item["role"]] + "@" + (scan.child_digest if model == "containerd" else scan.root_digest)
                    self.assertEqual(item["publishedReference"], audit.REPOSITORIES[item["role"]] + "@" + scan.root_digest)
                    self.assertEqual(item["runtimeReference"], runtime)
                    self.assertEqual(item["manifest"]["configDigest"], IMAGE)
                    self.assertEqual(item["imageId"], expected_id)
                    self.assertEqual(item["imageIdModel"], model + ("-config-digest" if model == "classic" else "-manifest-digest"))
                    self.assertIn(runtime, value.refs)
                self.assertEqual(len(value.refs), 10 if model == "containerd" and not single else 5)
                scan.report["images"] = [{"role": item["role"], "imageId": item["imageId"]} for item in mapping]
                value.correspondence(mapping)
                if model == "containerd":
                    scan.entries["accesslobby-api:ci"] = DIGEST
                    with self.assertRaisesRegex(audit.scanner.Refusal, "published_scan_correspondence_failed"):
                        value.correspondence(mapping)
                value.cleanup()
                self.assertEqual(scan.entries, {})
                self.assertFalse(value.auth.exists())

    def test_wrong_config_sibling_ids_missing_descriptors_and_wrong_driver_refuse(self):
        cases = ("classic_wrong_config", "root_sibling", "child_sibling", "missing_root_descriptor",
                 "missing_child_descriptor", "wrong_driver")
        for case in cases:
            with self.subTest(case=case), tempfile.TemporaryDirectory() as folder:
                scan = FakeScan(folder, model="classic" if case == "classic_wrong_config" else "containerd")
                if case in {"classic_wrong_config", "root_sibling"}:
                    scan.pulled_ids[scan.root_digest] = DIGEST
                elif case == "child_sibling":
                    scan.pulled_ids[scan.child_digest] = DIGEST
                elif case.startswith("missing_"):
                    scan.descriptor_overrides[scan.root_digest if "root" in case else scan.child_digest] = None
                else:
                    scan.driver_status = [["driver-type", "unreviewed.snapshotter"]]
                value = audit.PublishedImages(scan, SECRET, "github-actions[bot]")
                with self.assertRaises(audit.scanner.Refusal):
                    value.prepare({role: scan.root_digest for role in audit.scanner.ROLES})
                self.assertEqual(value.aliases, [])
                value.cleanup()
                self.assertEqual(scan.entries, {})
                self.assertFalse(value.auth.exists())

    def test_classic_absent_or_null_descriptor_is_unambiguous(self):
        for explicit_null in (False, True):
            with self.subTest(explicit_null=explicit_null), tempfile.TemporaryDirectory() as folder:
                scan = FakeScan(folder)
                if explicit_null:
                    scan.descriptor_overrides[scan.root_digest] = None
                scan.driver_status = [["Backing Filesystem", "extfs"], ["Supports d_type", "true"]]
                value = audit.PublishedImages(scan, SECRET, "github-actions[bot]")
                mapping = value.prepare({role: scan.root_digest for role in audit.scanner.ROLES})
                self.assertTrue(all(item["imageId"] == IMAGE and item["imageIdModel"] == "classic-config-digest" for item in mapping))
                value.cleanup()
                self.assertEqual(scan.entries, {})

    def test_classic_config_id_refuses_nonnull_descriptor_or_containerd_profile(self):
        cases = (("classic", {}), ("classic", False), ("classic", {"digest": DIGEST}),
                 ("containerd", None), ("containerd", {}), ("containerd", "valid_descriptor"))
        for model, descriptor in cases:
            with self.subTest(model=model, descriptor=descriptor), tempfile.TemporaryDirectory() as folder:
                scan = FakeScan(folder, model=model)
                scan.pulled_ids[scan.root_digest] = IMAGE
                scan.descriptor_overrides[scan.root_digest] = ({"digest": scan.root_digest,
                    "mediaType": "application/vnd.oci.image.index.v1+json", "size": len(scan.index_raw)}
                    if descriptor == "valid_descriptor" else descriptor)
                value = audit.PublishedImages(scan, SECRET, "github-actions[bot]")
                with self.assertRaisesRegex(audit.scanner.Refusal, "published_image_model_unqualified"):
                    value.prepare({role: scan.root_digest for role in audit.scanner.ROLES})
                self.assertEqual(value.aliases, [])
                value.cleanup()
                self.assertEqual(scan.entries, {})
                self.assertFalse(value.auth.exists())

    def test_driver_type_rows_refuse_duplicate_conflicting_and_malformed_models(self):
        accepted = ["driver-type", "io.containerd.snapshotter.v1"]
        for status in ([accepted, accepted], [accepted, ["driver-type", "unreviewed.snapshotter"]],
                       [accepted, ["driver-type"]], [accepted, {"driver-type": "io.containerd.snapshotter.v1"}],
                       [["driver-type", "unreviewed.snapshotter"]], None):
            for model in ("classic", "containerd"):
                with self.subTest(status=status, model=model), tempfile.TemporaryDirectory() as folder:
                    scan = FakeScan(folder, model=model)
                    scan.driver_status = status
                    value = audit.PublishedImages(scan, SECRET, "github-actions[bot]")
                    with self.assertRaisesRegex(audit.scanner.Refusal, "published_image_model_unqualified"):
                        value.prepare({role: scan.root_digest for role in audit.scanner.ROLES})
                    self.assertEqual(value.aliases, [])
                    value.cleanup()
                    self.assertEqual(scan.entries, {})
                    self.assertFalse(value.auth.exists())

    def test_containerd_child_repo_digest_platform_and_alias_remain_bound(self):
        for case in ("child_repo_digest", "child_platform", "alias"):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as folder:
                scan = FakeScan(folder, model="containerd")
                if case == "child_repo_digest":
                    scan.repo_overrides[scan.child_digest] = []
                elif case == "child_platform":
                    scan.platform_overrides[scan.child_digest] = b"linux/arm64\n"
                else:
                    scan.alias_id = DIGEST
                value = audit.PublishedImages(scan, SECRET, "github-actions[bot]")
                with self.assertRaises(audit.scanner.Refusal):
                    value.prepare({role: scan.root_digest for role in audit.scanner.ROLES})
                value.cleanup()
                self.assertEqual(scan.entries, {})
                self.assertFalse(value.auth.exists())

    def test_modified_top_or_child_bytes_refuse_before_pull_and_cleanup_removes_credentials(self):
        for target in ("index_digest", "child_digest"):
            with self.subTest(target=target), tempfile.TemporaryDirectory() as folder:
                scan = FakeScan(folder)
                selected = getattr(scan, target)
                scan.manifests[selected] += b"\n"
                value = audit.PublishedImages(scan, SECRET, "github-actions[bot]")
                with self.assertRaisesRegex(audit.scanner.Refusal, "registry_manifest_digest_mismatch"):
                    value.prepare({role: scan.index_digest for role in audit.scanner.ROLES})
                self.assertFalse(any("pull" in call for call in scan.calls))
                self.assertEqual(value.aliases, [])
                value.cleanup()
                self.assertEqual(scan.entries, {})
                self.assertFalse(value.auth.exists())

    def test_raw_registry_transport_unavailable_refuses_without_pull_or_fallback(self):
        with tempfile.TemporaryDirectory() as folder:
            scan = FakeScan(folder)
            value = audit.PublishedImages(scan, SECRET, "github-actions[bot]")
            with patch.object(scan, "command", side_effect=audit.scanner.Refusal("command_unavailable")) as command:
                with self.assertRaisesRegex(audit.scanner.Refusal, "command_unavailable"):
                    value.prepare({role: scan.index_digest for role in audit.scanner.ROLES})
                self.assertEqual(command.call_count, 1)
            self.assertFalse(any("pull" in call for call in scan.calls))
            value.cleanup()
            self.assertEqual(scan.entries, {})
            self.assertFalse(value.auth.exists())

    def test_repo_digest_mismatch_stops_before_aliasing_and_still_removes_owned_partial_pull(self):
        with tempfile.TemporaryDirectory() as folder:
            scan = FakeScan(folder, mismatch=True)
            value = audit.PublishedImages(scan, SECRET, "github-actions[bot]")
            with self.assertRaisesRegex(audit.scanner.Refusal, "published_digest_correspondence_failed"):
                value.prepare({role: scan.index_digest for role in audit.scanner.ROLES})
            self.assertEqual(value.aliases, [])
            value.cleanup()
            self.assertEqual(scan.entries, {})
            self.assertFalse(value.auth.exists())

    def test_existing_owned_namespace_refuses_before_pull_and_preserves_existing_images(self):
        with tempfile.TemporaryDirectory() as folder:
            scan = FakeScan(folder)
            scan.entries["accesslobby-api:ci"] = IMAGE
            value = audit.PublishedImages(scan, SECRET, "github-actions[bot]")
            with self.assertRaisesRegex(audit.scanner.Refusal, "owned_image_namespace_not_empty"):
                value.prepare({role: scan.index_digest for role in audit.scanner.ROLES})
            value.cleanup()
            self.assertEqual(scan.entries, {"accesslobby-api:ci": IMAGE})

    def test_cleanup_checks_owned_references_even_when_ids_match_a_cached_baseline_image(self):
        with tempfile.TemporaryDirectory() as folder:
            scan = FakeScan(folder)
            scan.entries["cached.example/base:cached"] = IMAGE
            value = audit.PublishedImages(scan, SECRET, "github-actions[bot]")
            value.prepare({role: scan.index_digest for role in audit.scanner.ROLES})
            original = scan.docker
            def no_remove(*args, **kwargs):
                return (1, b"", b"not removed") if args[:2] == ("image", "rm") else original(*args, **kwargs)
            scan.docker = no_remove
            self.assertEqual(value.ids(), value.baseline)
            with self.assertRaisesRegex(audit.scanner.Refusal, "owned_image_cleanup_failed"):
                value.cleanup()

    def test_cli_writes_explicit_blocked_artifact_with_no_scan_or_selection_claim(self):
        event = {"repository": {"full_name": audit.REPOSITORY},
            "workflow_run": workflow_run("CI", ".github/workflows/ci.yml", "push", 10, 1)}
        with tempfile.TemporaryDirectory() as folder:
            event_path = Path(folder) / "event.json"
            event_path.write_text(json.dumps(event))
            env = {"GITHUB_ACTIONS": "true", "CI": "true", "RUNNER_ENVIRONMENT": "github-hosted", "RUNNER_OS": "Linux",
                "GITHUB_WORKSPACE": str(ROOT), "RUNNER_TEMP": folder, "GITHUB_SHA": SOURCE,
                "GITHUB_REPOSITORY": audit.REPOSITORY, "GITHUB_EVENT_NAME": "workflow_run",
                "GITHUB_WORKFLOW": "Publish immutable images", "GITHUB_JOB": "published-image-audit",
                "GITHUB_EVENT_PATH": str(event_path), "GITHUB_RUN_ID": "40", "GITHUB_RUN_ATTEMPT": "1"}
            saved = []
            with patch.dict(os.environ, env, clear=True), patch.object(audit.sys, "argv", ["audit"]), \
                 patch.object(audit, "audit_published", side_effect=audit.scanner.Refusal("same_source_iam_publication_blocked")), \
                 patch.object(audit, "write_report", side_effect=lambda *args: saved.append(args[-1])), redirect_stdout(io.StringIO()):
                self.assertEqual(audit.main(), 1)
            self.assertEqual(saved[0]["result"], "BLOCKED")
            self.assertFalse(saved[0]["passed"])
            self.assertFalse(saved[0]["liveIamSelected"])
            self.assertEqual(saved[0]["images"], [])


class MappingTests(unittest.TestCase):
    def test_index_accepts_one_runtime_platform_and_bound_attestation_only(self):
        self.assertEqual(audit.registry_manifest(single_manifest())["configDigest"], IMAGE)
        value = audit.registry_manifest(index_manifest())
        self.assertEqual(value["platformManifestDigest"], DIGEST)
        self.assertEqual(value["attestationDescriptors"], 1)

    def test_extra_runtime_architecture_unknown_descriptor_duplicate_or_wrong_attestation_refuses(self):
        for change in (lambda x: x["manifests"].append({"digest": DIGEST, "platform": {"os": "linux", "architecture": "arm64"}}),
                       lambda x: x["manifests"][1]["annotations"].update({"vnd.docker.reference.type": "unknown"}),
                       lambda x: x["manifests"].append(deepcopy(x["manifests"][0])),
                       lambda x: x["manifests"][1]["annotations"].update({"vnd.docker.reference.digest": "sha256:" + "f" * 64})):
            value = index_manifest(); change(value)
            with self.assertRaises(audit.scanner.Refusal):
                audit.registry_manifest(value)
            raw = json.dumps(value).encode()
            with self.assertRaises(audit.scanner.Refusal):
                audit.registry_manifest_bytes(raw, "sha256:" + hashlib.sha256(raw).hexdigest())

    def test_bound_raw_index_preserves_annotations_and_exact_bytes_including_newline(self):
        raw = json.dumps(index_manifest(), separators=(",", ":")).encode() + b"\n"
        expected = "sha256:" + hashlib.sha256(raw).hexdigest()
        value = audit.registry_manifest_bytes(raw, expected)
        self.assertEqual(value["platformManifestDigest"], DIGEST)
        self.assertEqual(value["attestationDescriptors"], 1)
        self.assertEqual(value, audit.registry_manifest(index_manifest()))
        with self.assertRaisesRegex(audit.scanner.Refusal, "registry_manifest_digest_mismatch"):
            audit.registry_manifest_bytes(raw[:-1], expected)

    def test_lossy_cli_view_without_attestation_annotations_remains_refused(self):
        value = index_manifest()
        del value["manifests"][1]["annotations"]
        raw = json.dumps(value).encode()
        with self.assertRaisesRegex(audit.scanner.Refusal, "published_platform_unqualified"):
            audit.registry_manifest_bytes(raw, "sha256:" + hashlib.sha256(raw).hexdigest())

    def test_modified_bytes_and_wrong_digest_refuse_before_json_parsing(self):
        raw = json.dumps(index_manifest()).encode()
        expected = "sha256:" + hashlib.sha256(raw).hexdigest()
        for candidate, selected in ((raw + b"\n", expected), (raw, DIGEST), (b"not-json-private-canary", expected)):
            with (self.subTest(candidate_length=len(candidate)),
                  patch.object(audit.scanner, "parse_json", side_effect=AssertionError("Must bind before parsing"))):
                with self.assertRaisesRegex(audit.scanner.Refusal, "registry_manifest_digest_mismatch"):
                    audit.registry_manifest_bytes(candidate, selected)

    def test_raw_manifest_type_size_and_expected_digest_bounds_refuse_before_parsing(self):
        raw = json.dumps(index_manifest()).encode()
        expected = "sha256:" + hashlib.sha256(raw).hexdigest()
        for candidate in (None, raw.decode(), bytearray(raw), memoryview(raw), b"", b" " * (audit.MAX_REGISTRY_MANIFEST + 1)):
            with (self.subTest(candidate_type=type(candidate).__name__),
                  patch.object(audit.scanner, "parse_json", side_effect=AssertionError("Must bound before parsing"))):
                with self.assertRaisesRegex(audit.scanner.Refusal, "registry_manifest_bytes_invalid"):
                    audit.registry_manifest_bytes(candidate, expected)
        for selected in (None, True, "latest", "SHA256:" + "c" * 64):
            with patch.object(audit.scanner, "parse_json", side_effect=AssertionError("Must validate digest before parsing")):
                with self.assertRaisesRegex(audit.scanner.Refusal, "publication_digest_invalid"):
                    audit.registry_manifest_bytes(raw, selected)

    def test_digest_bound_json_still_rejects_malformed_duplicate_and_nonfinite_values(self):
        for raw in (b"{", b'{"schemaVersion":2,"schemaVersion":2}', b'{"schemaVersion":NaN}'):
            with self.subTest(raw=raw), self.assertRaises(audit.scanner.Refusal):
                audit.registry_manifest_bytes(raw, "sha256:" + hashlib.sha256(raw).hexdigest())

    def test_pulled_descriptors_require_exact_verified_digest_media_type_and_size(self):
        for document, media_type in ((single_manifest(), "application/vnd.oci.image.manifest.v1+json"),
                                     (index_manifest(), "application/vnd.oci.image.index.v1+json")):
            document["mediaType"] = media_type
            raw = json.dumps(document).encode()
            selected = "sha256:" + hashlib.sha256(raw).hexdigest()
            descriptor = {"digest": selected, "mediaType": media_type, "size": len(raw)}
            audit.pulled_descriptor(descriptor, raw, selected)
            for changed in (None, {}, {**descriptor, "digest": DIGEST},
                            {**descriptor, "mediaType": "application/octet-stream"},
                            {**descriptor, "mediaType": []}, {**descriptor, "size": True},
                            {**descriptor, "size": len(raw) + 1}):
                with self.subTest(changed=changed), self.assertRaises(audit.scanner.Refusal):
                    audit.pulled_descriptor(changed, raw, selected)
            with self.assertRaisesRegex(audit.scanner.Refusal, "registry_manifest_digest_mismatch"):
                audit.pulled_descriptor(descriptor, raw + b"\n", selected)
            for wrong_type in (None, [], "application/octet-stream",
                               "application/vnd.oci.image.index.v1+json" if "manifest.v1" in media_type
                               else "application/vnd.oci.image.manifest.v1+json"):
                changed_document = {**document, "mediaType": wrong_type}
                changed_raw = json.dumps(changed_document).encode()
                changed_digest = "sha256:" + hashlib.sha256(changed_raw).hexdigest()
                changed_descriptor = {"digest": changed_digest, "mediaType": wrong_type, "size": len(changed_raw)}
                with self.subTest(wrong_type=wrong_type), self.assertRaises(audit.scanner.Refusal):
                    audit.pulled_descriptor(changed_descriptor, changed_raw, changed_digest)
        invalid = single_manifest()
        invalid["config"]["digest"] = "latest"
        raw = json.dumps(invalid).encode()
        selected = "sha256:" + hashlib.sha256(raw).hexdigest()
        with self.assertRaisesRegex(audit.scanner.Refusal, "publication_digest_invalid"):
            audit.pulled_descriptor({"digest": selected, "mediaType": media_type, "size": len(raw)}, raw, selected)

    def test_mapping_checks_the_actual_scanned_ids_and_final_aliases(self):
        value = audit.PublishedImages.__new__(audit.PublishedImages)
        class Scan:
            report = {"images": [{"role": role, "imageId": IMAGE} for role in audit.scanner.ROLES]}
            def image_id(self, role):
                return IMAGE
        value.audit = Scan()
        mapping = [{"role": role, "imageId": IMAGE} for role in audit.scanner.ROLES]
        value.correspondence(mapping)
        value.audit.report = deepcopy(value.audit.report)
        value.audit.report["images"][0]["imageId"] = DIGEST
        with self.assertRaisesRegex(audit.scanner.Refusal, "published_scan_correspondence_failed"):
            value.correspondence(mapping)

    def test_private_registry_config_is_not_command_line_or_scan_environment_and_is_removed(self):
        with tempfile.TemporaryDirectory() as folder:
            class Scan:
                private = Path(folder)
                env = {"PATH": "/usr/bin:/bin"}
            value = audit.PublishedImages(Scan(), SECRET, "github-actions[bot]")
            authfile = value.auth / "config.json"
            self.assertEqual(stat.S_IMODE(authfile.stat().st_mode), 0o600)
            calls = []
            value.audit.command = lambda args, **kwargs: calls.append(args)
            value.docker("buildx", "imagetools", "inspect", "--raw", audit.REPOSITORIES["iam"] + "@" + DIGEST)
            self.assertNotIn(SECRET, json.dumps(calls) + json.dumps(value.audit.env))
            value.cleanup()
            self.assertFalse(value.auth.exists())

    def test_workflow_permissions_fixed_outputs_and_source_builder(self):
        patch_text = Path(__file__).with_name("published-container-image-audit-workflows.patch").read_text()
        added = "\n".join(line[1:] for line in patch_text.splitlines() if line.startswith("+") and not line.startswith("+++"))
        for expected in ("needs: images", "packages: read", "actions: read", "contents: read",
                         "needs.images.outputs.api_digest", "needs.images.outputs.web_digest",
                         "needs.images.outputs.iam_gateway_digest", "needs.images.outputs.consumer_digest",
                         "steps.iam.outputs.digest", "github.run_attempt", audit.scanner.SCANNER_COMMIT):
            self.assertIn(expected, added)
        self.assertNotIn("packages: write", added)
        self.assertNotIn("docker pull", added)
        self.assertNotIn("trivy-action", added)
        self.assertLess(added.index("GOTOOLCHAIN=local GOWORK=off GOENV=off"), added.index('"$go_bin" version'))


class AcceptedFindingsTests(unittest.TestCase):
    def report(self):
        """The shape recorded by publisher run 48984950728 for the official Keycloak image."""
        return {"auditExceptions": {"source": audit.scanner.EXCEPTIONS_PATH, "ownerApprovalPending": False,
                    "unused": [], "applied": [{"role": "iam", "id": "CVE-2026-136270", "ownerApproved": True}]},
                "images": [{"role": role, "highCriticalCount": 5 if role == "iam" else 0,
                            "unwaivedHighCriticalCount": 0, "unknownVersionCount": 0}
                           for role in audit.scanner.ROLES]}

    def image(self, report, role):
        return next(item for item in report["images"] if item["role"] == role)

    def test_owner_approved_findings_and_clean_reports_are_accepted(self):
        audit.require_accepted_findings(self.report())
        clean = self.report()
        clean["auditExceptions"]["applied"] = []
        self.image(clean, "iam")["highCriticalCount"] = 0
        audit.require_accepted_findings(clean)

    def test_anything_not_owner_approved_is_refused(self):
        def change(target):
            report = self.report()
            target(report)
            return report
        cases = {
            "unwaived": lambda r: self.image(r, "iam").update(unwaivedHighCriticalCount=1),
            "unknown version": lambda r: self.image(r, "api").update(unknownVersionCount=1),
            "finding in an uncovered role": lambda r: self.image(r, "web").update(highCriticalCount=1),
            "unapproved entry": lambda r: r["auditExceptions"]["applied"][0].update(ownerApproved=False),
            "unknown role": lambda r: r["auditExceptions"]["applied"][0].update(role="other"),
            "other source": lambda r: r["auditExceptions"].update(source="elsewhere.json"),
            "missing summary": lambda r: r.pop("auditExceptions"),
            "missing count": lambda r: self.image(r, "iam").pop("unwaivedHighCriticalCount"),
            "boolean count": lambda r: self.image(r, "iam").update(unwaivedHighCriticalCount=False),
            "missing image": lambda r: r["images"].pop(),
        }
        for name, target in cases.items():
            with self.subTest(name), self.assertRaisesRegex(audit.scanner.Refusal, "public_release_identity_invalid"):
                audit.require_accepted_findings(change(target))

    def test_pending_owner_approval_is_named(self):
        report = self.report()
        report["auditExceptions"]["ownerApprovalPending"] = True
        with self.assertRaisesRegex(audit.scanner.Refusal, "^image_exception_owner_approval_pending$"):
            audit.require_accepted_findings(report)

    def test_exception_check_refuses_an_entry_that_waits_for_the_owner(self):
        recorded = audit.scanner.utcnow().date()
        entry = {"id": "CVE-2026-10001", "package": "pkg", "installedVersion": "1", "role": "iam", "severity": "HIGH",
                 "justification": "x" * 40, "recorded": recorded.isoformat(),
                 "expires": (recorded + timedelta(days=2)).isoformat()}
        for reviewer, accepted in ((audit.scanner.REVIEW_PENDING, False), (f"owner approved {recorded}", True)):
            listed = {"contract": audit.scanner.EXCEPTIONS_CONTRACT, "exceptions": [{**entry, "reviewer": reviewer}]}
            with self.subTest(reviewer), patch.object(audit.scanner, "read_json", return_value=listed):
                if accepted:
                    audit.require_approved_exceptions(ROOT)
                else:
                    with self.assertRaisesRegex(audit.scanner.Refusal, "image_exception_owner_approval_pending"):
                        audit.require_approved_exceptions(ROOT)

    def test_a_superseded_commit_publishes_nothing(self):
        for name in ("publish.yml", "publish-iam.yml"):
            workflow = (ROOT / ".github/workflows" / name).read_text(encoding="utf-8")
            self.assertEqual(workflow.count("github.event.workflow_run.head_sha == github.sha &&"), 1)

    def test_publisher_uses_the_shared_rule(self):
        workflow = (Path(__file__).parents[2] / ".github/workflows/publish.yml").read_text(encoding="utf-8")
        self.assertEqual(workflow.count("p.require_accepted_findings(r)"), 1)
        self.assertNotIn("highCriticalCount", workflow)


if __name__ == "__main__":
    unittest.main()
