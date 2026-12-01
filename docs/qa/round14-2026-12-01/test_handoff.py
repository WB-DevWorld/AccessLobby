"""Synthetic verifier templates only. These tests never qualify a Round14 source."""
import ast
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import textwrap
import unittest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
spec = importlib.util.spec_from_file_location("round14_handoff", HERE / "verify_handoff.py")
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)
HEAD, MAIN, TREE = "a" * 40, "b" * 40, "c" * 40


def blob(raw):
    return hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()


class SyntheticRepository:
    """In-memory fixtures, with no real source/run/artifact qualification."""
    def __init__(self):
        self.prior = json.loads((ROOT / guard.PRIOR_INVENTORY).read_text())
        self.old_decision = json.loads((ROOT / guard.VERDICT).read_text())
        self.entries = {}
        for path in {item["path"] for item in self.prior["files"]} | guard.REQUIRED_NEW_TOOLS:
            raw = ("synthetic-test-only:" + path + "\n").encode()
            self.entries[path] = ("100644", "blob", blob(raw), raw)
        for item in self.prior["supportTrees"]:
            self.entries[item["path"]] = ("040000", "tree", hashlib.sha1(item["path"].encode()).hexdigest(), b"")
        self.local = "docs/qa/round14-2026-12-01/synthetic-test-only.json"
        raw = b'{"synthetic":true,"qualification":false}\n'
        self.entries[self.local] = ("100644", "blob", blob(raw), raw)
        self.reader = "docs/qa/round14-2026-12-01/synthetic-reader.py"
        raw = b"# Synthetic reader identity fixture. Never used for evidence.\n"
        self.entries[self.reader] = ("100644", "blob", blob(raw), raw)

    def tree(self, source):
        guard.need(source in {HEAD, MAIN, guard.BASE})
        return TREE

    def entry(self, source, path):
        guard.need(source in {HEAD, MAIN, guard.BASE})
        guard.safe_path(path)
        guard.need(path in self.entries)
        return self.entries[path]

    def historical(self, path):
        if path == guard.PRIOR_INVENTORY:
            return self.prior
        guard.need(path == guard.VERDICT)
        return self.old_decision

    def current_text(self, path):
        guard.need(path == "docs/qa/round14-2026-12-01/README.md")
        return "Synthetic verifier fixture; not qualified evidence."

    def canonical_reader_source(self, source):
        guard.need(source == guard.BASE)


def synthetic_bundle():
    repo = SyntheticRepository()
    files = []
    for path, (mode, kind, identity, raw) in sorted(repo.entries.items()):
        if kind == "blob" and path not in {repo.local, repo.reader}:
            files.append({"path": path, "mode": mode, "gitBlobSha1": identity,
                          "bytes": len(raw), "fileSha256": hashlib.sha256(raw).hexdigest()})
    supports = [{"path": item["path"], "gitTreeSha1": repo.entries[item["path"]][2]}
                for item in repo.prior["supportTrees"]]
    def group(source, run, job, name):
        return {"runId": run, "jobs": [{"id": job, "name": name, "head_sha": source, "conclusion": "success"}]}
    def publisher(run, jobs):
        return {"run": run, "jobs": [{"id": job, "name": name, "head_sha": MAIN, "conclusion": "success"}
                                     for job, name in jobs]}
    ci = {
        "source": MAIN, "tree": TREE, "qualifiedHead": HEAD, "exactHeadActionsPassed": 3,
        "headSource": {"source": HEAD, "sourceTree": TREE, "passedJobCount": 3,
                       "groups": [group(HEAD, 1001, 1011, "verify"), group(HEAD, 1002, 1012, "package"),
                                  group(HEAD, 1003, 1013, "iam-theme")]},
        "mainSource": {"source": MAIN, "sourceTree": TREE, "passedJobCount": 3,
                       "groups": [group(MAIN, 2001, 2011, "verify"), group(MAIN, 2002, 2012, "package"),
                                  group(MAIN, 2003, 2013, "iam-theme")]},
        "headRuns": [{"id": run, "name": name, "head_sha": HEAD, "conclusion": "success"}
                     for run, name in ((1001, "CI"), (1002, "WordPress connector"), (1003, "Keycloak theme"))],
        "iamPublisher": publisher(3001, [(4001, "iam-image")]),
        "appPublisher": publisher(3002, [(4002, "images"), (4003, "published-image-audit")])
    }
    iam = {"run": 3001, "job": 4001}
    app = {"run": 3002, "imagesJob": 4002, "auditJob": 4003}
    rows, workflows = [], {}
    for index, role in enumerate(sorted(guard.ROLES), 1):
        run, job = 2001, 2011
        if role in {"iam-input-manifest", "iam-source-build-publication", "iam-publication-manifest"}:
            run, job = 3001, 4001
        elif role == "published-five-image-audit":
            run, job = 3002, 4003
        elif role == "major-deployment-inspection":
            run, job = 3002, 4003
        elif role == "wordpress-installable-zip":
            run, job = 2002, 2012
        digest = hashlib.sha256(("synthetic:" + role).encode()).hexdigest()
        rows.append({"role": role, "artifactId": 5000 + index, "runId": run, "jobId": job,
                     "bytes": 123, "source": MAIN, "sourceTree": TREE, "archiveSha256": digest,
                     "memberSha256": {"report.json": digest},
                     "apiMetadata": {"id": 5000 + index, "size_in_bytes": 123, "expired": False,
                                     "digest": "sha256:" + digest,
                                     "workflow_run": {"id": run, "head_sha": MAIN}},
                     "apiDigestMatched": True, "exactDeclaredSizeMatched": True,
                     "attemptAndJobTimeMatched": True})
        if role in guard.MAJOR_ROLES:
            workflows[role] = {"passed": True, "artifactId": 5000 + index, "runId": run,
                               "syntheticTemplate": True, "qualificationClaimed": False}
    images = []
    for role in sorted(guard.IMAGE_ROLES):
        digest = lambda part: "sha256:" + hashlib.sha256((role + part).encode()).hexdigest()
        prefix = "ghcr.io/wb-devworld/accesslobby-" + role + "@"
        images.append({"role": role, "publishedReference": prefix + digest("index"),
                       "runtimeReference": prefix + digest("child"), "imageId": digest("child"),
                       "imageIdModel": "containerd-manifest-digest", "highCriticalCount": 0,
                       "unknownVersionCount": 0, "vulnerabilityCoverageComplete": True,
                       "manifest": {"kind": "single-runtime-platform-index", "platform": "linux/amd64",
                                    "platformManifestDigest": digest("child"), "configDigest": digest("config")}})
    wp = next(item for item in rows if item["role"] == "wordpress-installable-zip")
    plugin = {"source": MAIN, "sourceFileBytesMatched": True, "archiveLayoutSafe": True,
              "sourceFileCount": 50, "artifactId": wp["artifactId"], "archiveSha256": wp["archiveSha256"],
              "packageSha256": "d" * 64, "workflowRunId": 2002, "installed": False, "liveChanges": False}
    summary = {"source": MAIN, "head": HEAD, "tree": TREE, "pr": 9999,
               "workLaneCount": 12, "majorPackageCount": 12, "majorPackageIds": guard.IDS[:],
               "cursorAgentNumber": 13, "mainSourceJobsPassed": 3, "publisherJobsPassed": 3,
               "artifactsQualified": True, **{key: False for key in guard.FALSE_FIELDS}}
    roles = sorted(guard.MAJOR_ROLES)
    package = {
        "syntheticTemplate": True, "qualificationClaimed": False,
        "source": MAIN, "qualifiedHead": HEAD, "tree": TREE, "pr": 9999,
        "status": "SOURCE_AND_PUBLISHED_ARTIFACT_QUALIFIED_MAJOR_SUCCESSOR",
        "evidence": guard.PROOF, "sourceHeadAndMainJobEvidence": guard.CI,
        "sourceCiRun": 2001, "wordpressSourceRun": 2002, "mainSourceJobsPassed": 3,
        "publisherJobsPassed": 3, "iamPublisher": iam, "appPublisher": app,
        "operatorInventory": guard.INVENTORY, "operatorInventorySource": HEAD,
        "operatorInventoryTreeEqualsPackageTree": True,
        "workLaneCount": 12, "majorPackageCount": 12, "majorPackageIds": guard.IDS[:], "cursorAgentNumber": 13,
        "majorPackages": [{"id": identity, "name": "Synthetic " + identity,
                           "sourcePaths": ["infra/operations/ops_core.py"], "evidenceRoles": [roles[i % 6]],
                           "localEvidence": repo.local} for i, identity in enumerate(guard.IDS)],
        "imageIdentities": copy.deepcopy(images), "published": {row["role"]: row["publishedReference"] for row in images},
        "wordpressPlugin": copy.deepcopy(plugin), "qualificationSummary": copy.deepcopy(summary),
        **{key: False for key in guard.FALSE_FIELDS}
    }
    proof = {
        "source": MAIN, "sourceTree": TREE, "sourceHeadAndMainJobEvidence": guard.CI,
        "records": rows, "majorWorkflows": workflows, "wordpressPlugin": plugin, "images": images,
        **{key: True for key in ("packageQualified", "publishedAuditPassed", "localAuditPassed",
                                "nativeRecoveryPassed", "privateConsolePassed", "all16SourceInputsMatched",
                                "separateIamPublisherIndependentlyReviewed", "wordpressPluginSourceMatched",
                                "actualEightArchivesHashRead")},
        "applicationReleaseSelected": False, "liveChangesByCoordinator": False, "productionReady": False
    }
    reader_mode, reader_kind, reader_blob, reader_raw = repo.entries[repo.reader]
    proof["readerExecution"] = {
        "environment": "local-offline", "sourceCheckout": MAIN,
        "archivesIndependentlyHashRead": True, "runtimeExecution": False, "liveChanges": False,
        "readers": [{"path": repo.reader, "sourceCommit": guard.BASE, "gitBlobSha1": reader_blob,
                     "sha256": hashlib.sha256(reader_raw).hexdigest(), "purpose": "Synthetic parser fixture only"}]}
    inventory = {
        "sourceSha": HEAD, "sourceTree": TREE, "status": "QUALIFIED_SOURCE_AND_PUBLISHED_ARTIFACT_SUCCESSOR_TOOLS",
        "sourceMustBeExactAndClean": True, "fetchFilesFromSourceShaNotHistoricalEvidenceCode": True,
        "fileCount": len(files), "files": files, "supportTrees": supports,
        "compiledApiSourceEntriesAreNotStandaloneHostCommands": True,
        "compiledApiRuntimeMustRemainExplicitlyPinned": True,
        "qualification": {"pr": 9999, "qualifiedHead": HEAD, "mainSource": MAIN,
                          "mainSourceJobsPassed": 3, "mainPublisherJobsPassed": 3,
                          "sameSourcePublishedAuditPassed": True,
                          "currentWholeSourceCI": "PASS_ALL3_AT_EXACT_HEAD_AND_MAIN",
                          "artifactEvidence": guard.PROOF, "independentlyHashReadArchives": 14},
        "applicationReleaseSelected": False, "hostInstallationAccepted": False, "productionReady": False,
        "liveChanges": False
    }
    clock = {"allowance_seconds": 259200, "as_of": "2026-12-01T00:01:00Z",
             "project_active_seconds": 60, "remaining_seconds": 259140,
             "worker_active_seconds": {"synthetic": 60}, "allowance_exceeded": False,
             "workers": [{"interval_id": "synthetic-1", "start": "2026-12-01T00:00:00Z",
                          "end": "2026-12-01T00:01:00Z", "state": "paused"}]}
    decision = {
        "currentCorrectiveSource": copy.deepcopy(repo.old_decision["currentCorrectiveSource"]),
        "correctiveOperatorInventory": guard.PRIOR_INVENTORY,
        "currentMajorSource": {"source": HEAD, "mergedAs": MAIN, "tree": TREE, "pr": 9999,
                               "qualifiedPackage": guard.PACKAGE,
                               "sourceEvidence": "docs/qa/round14-2026-12-01/README.md",
                               "publicationEvidence": guard.PROOF,
                               "wholeSourceCI": "PASS_ALL3_AT_EXACT_HEAD_TREE", "postMergeMainCI": "PASS_ALL3",
                               "newPublicationAccepted": True, "publishedArtifactsQualified": True,
                               "applicationReleaseSelected": False, "currentCorrectiveSourceHistorical": True},
        "majorOperatorInventory": guard.INVENTORY, "latestRound14": copy.deepcopy(summary),
        "currentExecutionBatch": guard.PROMPT, "verdict": "NO_GO_FOR_PRODUCTION_ACCEPTANCE",
        "clockCheckpoint": {"asOf": clock["as_of"], "activeSeconds": 60, "remainingSeconds": 259140,
                            "sharedAllowanceSeconds": 259200, "allRowsClosed": True}
    }
    ledger = {"current_disposition": {"round14": copy.deepcopy(summary), "current_execution_batch": guard.PROMPT},
              "tasks": [{"id": "R6.07", "state": "PASS", "source_ref": MAIN,
                         "active_worker_interval_ids": ["synthetic-1"]}]}
    return {"package": package, "inventory": inventory, "proof": proof, "ci": ci, "ledger": ledger,
            "decision": decision, "clock": clock, "calculatedClock": copy.deepcopy(clock),
            "prompt": "\n".join((MAIN, HEAD, TREE, guard.PACKAGE, guard.INVENTORY, plugin["packageSha256"]))}, repo


def workflow_python(raw):
    lines = raw.splitlines()
    start = next(i for i, line in enumerate(lines) if line.strip() == "python3 - <<'PY'") + 1
    end = next(i for i in range(start, len(lines)) if lines[i].strip() == "PY")
    return ast.parse(textwrap.dedent("\n".join(lines[start:end])))


class Round14VerifierTemplates(unittest.TestCase):
    def test_synthetic_profile_is_a_parser_template_not_real_qualification(self):
        bundle, repo = synthetic_bundle()
        self.assertTrue(bundle["package"]["syntheticTemplate"])
        self.assertFalse(bundle["package"]["qualificationClaimed"])
        result = guard.verify(bundle, repo)
        self.assertEqual(result["majorPackagesVerified"], 12)
        self.assertEqual(result["archiveRecordsVerified"], 14)
        self.assertEqual(result["latestToolFilesVerified"], 55)
        self.assertFalse(result["productionReady"])

    def test_all_new_mutations_are_rejected_against_the_synthetic_template(self):
        bundle, repo = synthetic_bundle()
        cases = guard.negative_controls(bundle)
        self.assertGreaterEqual(len(cases), 50)
        self.assertEqual(len({item[0] for item in cases}), len(cases))
        self.assertEqual(guard.refuse_contradictions(bundle, repo), len(cases))

    def test_actual_source_bytes_and_catalog_blob_kinds_are_required(self):
        for change in ("bytes", "catalog-tree"):
            with self.subTest(change=change):
                bundle, repo = synthetic_bundle()
                path = bundle["inventory"]["files"][0]["path"] if change == "bytes" else repo.local
                mode, kind, identity, raw = repo.entries[path]
                repo.entries[path] = (mode, kind, identity, raw + b"changed") if change == "bytes" else (
                    "040000", "tree", identity, b"")
                with self.assertRaises(ValueError):
                    guard.verify(bundle, repo)

    def test_classic_config_and_single_manifest_identity_remain_supported(self):
        bundle, repo = synthetic_bundle()
        for row in bundle["proof"]["images"]:
            row["imageIdModel"] = "classic-config-digest"
            row["imageId"] = row["manifest"]["configDigest"]
            row["runtimeReference"] = row["publishedReference"]
            row["manifest"]["kind"] = "single-manifest"
        bundle["package"]["imageIdentities"] = copy.deepcopy(bundle["proof"]["images"])
        self.assertTrue(guard.verify(bundle, repo)["passed"])

    def test_deployment_inspection_requires_audit_job_and_refuses_images_job(self):
        bundle, repo = synthetic_bundle()
        guard.verify(bundle, repo)
        row = next(row for row in bundle["proof"]["records"] if row["role"] == "major-deployment-inspection")
        self.assertEqual(row["jobId"], bundle["package"]["appPublisher"]["auditJob"])
        row["jobId"] = bundle["package"]["appPublisher"]["imagesJob"]
        with self.assertRaises(ValueError):
            guard.verify(bundle, repo)

    def test_literal_bracket_route_paths_are_regular_source_blobs(self):
        path = "apps/web/app/organizations/[id]/page.tsx"
        self.assertEqual(guard.safe_path(path), path)
        mode, kind, identity, raw = guard.Repository(ROOT).entry(
            "a83b74073b2013ea8a19f75f0c6ad21bc271a425", path)
        self.assertEqual((mode, kind), ("100644", "blob"))
        self.assertTrue(raw)
        bundle, repo = synthetic_bundle()
        repo.entries[path] = (mode, kind, identity, raw)
        bundle["package"]["majorPackages"][2]["sourcePaths"] = [path]
        self.assertTrue(guard.verify(bundle, repo)["passed"])

    def test_current_corrective_object_cannot_be_replaced_or_extended(self):
        bundle, repo = synthetic_bundle()
        bundle["decision"]["currentCorrectiveSource"]["historical"] = True
        with self.assertRaises(ValueError):
            guard.verify(bundle, repo)

    def test_duplicate_nonfinite_and_unsafe_paths_are_refused(self):
        for raw in ('{"a":1,"a":2}', '{"a":NaN}', '{"a":Infinity}'):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                guard.parse(raw)
        for path in ("../secret", "/tmp/file", "./report.json", "a//b", "a/../b", "a\\b", "a/",
                     "apps/[id]/../secret", "/apps/[id]/page.tsx", "apps//[id]/page.tsx"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                guard.safe_path(path)

    def test_missing_or_symlink_evidence_does_not_become_qualification(self):
        with tempfile.TemporaryDirectory() as folder, tempfile.TemporaryDirectory() as target:
            repo = guard.Repository(folder)
            with self.assertRaises(ValueError):
                repo.document(guard.PACKAGE)
            Path(folder, "docs").symlink_to(target, target_is_directory=True)
            with self.assertRaises(ValueError):
                repo.current_text("docs/source.json")

    def test_unknown_task_interval_and_open_state_are_refused(self):
        for change in ("interval", "state"):
            with self.subTest(change=change):
                bundle, repo = synthetic_bundle()
                if change == "interval":
                    bundle["ledger"]["tasks"][0]["active_worker_interval_ids"] = ["missing"]
                else:
                    bundle["clock"]["workers"][0]["state"] = "active"
                with self.assertRaises(ValueError):
                    guard.verify(bundle, repo)

    def test_all_original_mutation_definitions_and_shared_assertions_are_retained(self):
        original = subprocess.check_output(
            ["git", "-C", str(ROOT), "show", guard.BASE + ":.github/workflows/readiness-handoff.yml"],
            timeout=30).decode()
        before = workflow_python(original)
        after = workflow_python((ROOT / ".github/workflows/readiness-handoff.yml").read_text())
        def mutations(tree):
            names = {"negative_cases", "image_negative_cases", "round13_image_negative_cases",
                     "round13_archive_negative_cases"}
            return [ast.dump(node, include_attributes=False) for node in tree.body
                    if (isinstance(node, ast.Assign)
                        and any(isinstance(target, ast.Name) and target.id in names for target in node.targets))
                    or (isinstance(node, ast.AugAssign) and isinstance(node.target, ast.Name) and node.target.id in names)]
        self.assertEqual(mutations(before), mutations(after))
        class ExpectedLatestPointers(ast.NodeTransformer):
            def visit_Compare(self, node):
                self.generic_visit(node)
                if ast.unparse(node.left) == "rows['R6.07']['source_ref']":
                    node.comparators = [ast.parse('major_package["source"]', mode="eval").body]
                return node
            def visit_Constant(self, node):
                if node.value == "docs/production-readiness/cursor-agent-13-2026-12-01.md":
                    return ast.Name(id="major_prompt", ctx=ast.Load())
                return node
        old = next(node for node in before.body if isinstance(node, ast.FunctionDef) and node.name == "consistent_status")
        new = next(node for node in after.body if isinstance(node, ast.FunctionDef) and node.name == "consistent_status")
        self.assertEqual(ast.dump(ExpectedLatestPointers().visit(old), include_attributes=False),
                         ast.dump(new, include_attributes=False))


if __name__ == "__main__":
    unittest.main()
