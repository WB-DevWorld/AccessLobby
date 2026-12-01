#!/usr/bin/env python3
"""Fail-closed Round14 evidence verifier. Source qualification is not host acceptance."""
from __future__ import annotations

import argparse
import copy
import functools
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import subprocess

BASE = "3d7003c22422345077e1f369078fed920af3d7f4"
PACKAGE = "docs/releases/round14-qualified-2026-12-01.json"
INVENTORY = "docs/releases/round14-operator-tools-2026-12-01.json"
PROOF = "docs/qa/round14-2026-12-01/main-publication-verification.json"
CI = "docs/qa/round14-2026-12-01/head-main-publication-final-results.json"
PROMPT = "docs/production-readiness/cursor-agent-13-round14-2026-12-01.md"
LEDGER = "docs/production-readiness/task-ledger.json"
VERDICT = "docs/production-readiness/readiness-verdict.json"
CLOCK = "docs/production-readiness/active-work.json"
PRIOR_INVENTORY = "docs/releases/round13-operator-tools-2026-12-01.json"
IDS = [f"T{i:02}" for i in range(1, 13)]
FALSE_FIELDS = ("applicationReleaseSelected", "hostRolloutAccepted", "operationsReady",
                "productionReady", "productionPromoted", "liveChangesByCoordinator")
CORE_ROLES = {"published-five-image-audit", "main-local-five-image-audit",
              "iam-input-manifest", "iam-source-build-publication", "iam-publication-manifest",
              "native-iam-database-recovery", "private-iam-console", "wordpress-installable-zip"}
MAJOR_ROLES = {"major-experience-browser", "major-account-browser", "major-owner-registry-browser",
               "major-operations-postgresql", "major-deployment-inspection", "major-operator-console"}
ROLES = CORE_ROLES | MAJOR_ROLES
IMAGE_ROLES = {"api", "web", "iam", "iam-gateway", "reference-consumer"}
REQUIRED_NEW_TOOLS = {"infra/operations/inspect_deployment.py",
                      "infra/operations/recover_archive.py", "infra/operations/ops_core.py"}
HEX40 = re.compile(r"[0-9a-f]{40}\Z")
HEX64 = re.compile(r"[0-9a-f]{64}\Z")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}\Z")


def need(value, code="round14_handoff_refused"):
    if not value:
        raise ValueError(code)


def positive(value):
    return type(value) is int and value > 0


def sha(value, pattern=HEX40):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def safe_path(value):
    need(isinstance(value, str) and 0 < len(value) <= 1024
         and re.fullmatch(r"[A-Za-z0-9_./@+\[\]-]+", value) is not None, "unsafe_evidence_path")
    path = PurePosixPath(value)
    need(not path.is_absolute() and ".." not in path.parts and str(path) == value,
         "unsafe_evidence_path")
    return value


def parse(raw):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            need(key not in result, "duplicate_json_key")
            result[key] = value
        return result
    return json.loads(raw, object_pairs_hook=unique,
                      parse_constant=lambda _: (_ for _ in ()).throw(ValueError("nonfinite_json")))


class Repository:
    def __init__(self, root):
        self.root = Path(root).resolve()

    def git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.root), *args], timeout=30)

    @functools.cache
    def tree(self, source):
        need(sha(source), "invalid_source_sha")
        return self.git("rev-parse", source + "^{tree}").decode().strip()

    @functools.cache
    def entry(self, source, path):
        need(sha(source), "invalid_source_sha")
        safe_path(path)
        rows = self.git("--literal-pathspecs", "ls-tree", "-z", source, "--", path).split(b"\0")
        need(len(rows) == 2 and rows[-1] == b"", "missing_or_ambiguous_source_path")
        header, actual = rows[0].split(b"\t", 1)
        need(actual.decode() == path, "source_path_mismatch")
        mode, kind, blob = header.decode().split()
        raw = self.git("show", source + ":" + path) if kind == "blob" else b""
        return mode, kind, blob, raw

    @functools.cache
    def historical(self, path):
        safe_path(path)
        return parse(self.git("show", BASE + ":" + path))

    @functools.cache
    def current_text(self, path):
        safe_path(path)
        current = self.root
        for part in PurePosixPath(path).parts:
            current = current / part
            need(not current.is_symlink(), "symlink_evidence_refused")
        need(current.is_file() and current.stat().st_size <= 16 * 1024 * 1024,
             "required_evidence_missing_or_oversized")
        return current.read_text()

    def document(self, path):
        return parse(self.current_text(path))

    @functools.cache
    def canonical_reader_source(self, source):
        need(sha(source))
        subprocess.check_call(["git", "-C", str(self.root), "merge-base", "--is-ancestor", BASE, source],
                              timeout=30)
        paths = self.git("diff", "--name-only", BASE, source).decode().splitlines()
        need(all(path.startswith("docs/") or path in {"CURRENT-WORK.md", ".github/workflows/readiness-handoff.yml"}
                 for path in paths), "reader_source_must_preserve_canonical_runtime")

    def clean(self):
        need(not self.git("status", "--porcelain", "--untracked-files=normal").strip(),
             "evidence_worktree_must_be_clean")


def check_jobs(group, source, tree):
    need(group["source"] == source and group["sourceTree"] == tree)
    need(positive(group["passedJobCount"]) and isinstance(group["groups"], list) and group["groups"])
    jobs, run_ids = {}, set()
    for run in group["groups"]:
        need(positive(run["runId"]) and run["runId"] not in run_ids
             and isinstance(run["jobs"], list) and run["jobs"])
        run_ids.add(run["runId"])
        for job in run["jobs"]:
            need(positive(job["id"]) and job["id"] not in jobs and job["head_sha"] == source
                 and job["conclusion"] == "success"
                 and isinstance(job["name"], str) and job["name"])
            jobs[job["id"]] = run["runId"]
    need(len(jobs) == group["passedJobCount"])
    return jobs, run_ids


def check_ci(package, proof, ci):
    source, head, tree = package["source"], package["qualifiedHead"], package["tree"]
    paths = [value for value in (package.get("sourceHeadAndMainJobEvidence"),
                                  proof.get("sourceHeadAndMainJobEvidence")) if value is not None]
    need(paths and all(value == CI for value in paths))
    need(ci["source"] == source and ci["qualifiedHead"] == head and ci["tree"] == tree)
    head_jobs, head_ids = check_jobs(ci["headSource"], head, tree)
    main_jobs, main_ids = check_jobs(ci["mainSource"], source, tree)
    count = package["mainSourceJobsPassed"]
    need(positive(count) and len(head_jobs) == len(main_jobs) == ci["exactHeadActionsPassed"] == count
         and type(ci["exactHeadActionsPassed"]) is int)
    need(isinstance(ci["headRuns"], list) and len(ci["headRuns"]) == 3)
    names = set()
    for run in ci["headRuns"]:
        need(positive(run["id"]) and run["id"] in head_ids and run["head_sha"] == head
             and run["conclusion"] == "success" and isinstance(run["name"], str))
        names.add(run["name"])
    need(names == {"CI", "WordPress connector", "Keycloak theme"} and len(head_ids) == 3
         and len(main_ids) == 3 and not head_ids & main_ids)
    head_profiles = {frozenset(job["name"] for job in run["jobs"]) for run in ci["headSource"]["groups"]}
    main_profiles = {frozenset(job["name"] for job in run["jobs"]) for run in ci["mainSource"]["groups"]}
    need(len(head_profiles) == len(main_profiles) == 3 and head_profiles == main_profiles)
    need(positive(package["sourceCiRun"]) and package["sourceCiRun"] in main_ids
         and positive(package["wordpressSourceRun"]) and package["wordpressSourceRun"] in main_ids
         and package["sourceCiRun"] != package["wordpressSourceRun"])
    publisher_jobs = {}
    for key in ("iamPublisher", "appPublisher"):
        published = ci[key]
        need(positive(published["run"]) and published["run"] == package[key]["run"]
             and published["run"] not in head_ids | main_ids
             and isinstance(published["jobs"], list) and published["jobs"])
        for job in published["jobs"]:
            need(positive(job["id"]) and job["id"] not in publisher_jobs
                 and job["id"] not in head_jobs and job["id"] not in main_jobs
                 and job["head_sha"] == source and job["conclusion"] == "success")
            publisher_jobs[job["id"]] = published["run"]
    need(positive(package["publisherJobsPassed"])
         and len(publisher_jobs) == package["publisherJobsPassed"])
    need(package["iamPublisher"]["job"] in publisher_jobs
         and publisher_jobs[package["iamPublisher"]["job"]] == package["iamPublisher"]["run"]
         and package["appPublisher"]["imagesJob"] in publisher_jobs
         and package["appPublisher"]["auditJob"] in publisher_jobs
         and publisher_jobs[package["appPublisher"]["imagesJob"]] == package["appPublisher"]["run"]
         and publisher_jobs[package["appPublisher"]["auditJob"]] == package["appPublisher"]["run"])
    return {**main_jobs, **publisher_jobs}


def check_images(package, proof):
    rows = proof["images"]
    need(isinstance(rows, list) and len(rows) == 5 and {row["role"] for row in rows} == IMAGE_ROLES)
    identities = package["imageIdentities"]
    need(isinstance(identities, list) and len(identities) == 5
         and {row["role"] for row in identities} == IMAGE_ROLES
         and {row["role"]: row for row in identities} == {row["role"]: row for row in rows}
         and package["published"] == {row["role"]: row["publishedReference"] for row in rows})
    for row in rows:
        prefix = "ghcr.io/wb-devworld/accesslobby-" + row["role"] + "@"
        reference = row["publishedReference"]
        need(isinstance(reference, str) and reference.startswith(prefix) and sha(reference[len(prefix):], DIGEST)
             and sha(row["imageId"], DIGEST) and type(row["highCriticalCount"]) is int
             and row["highCriticalCount"] == 0 and type(row["unknownVersionCount"]) is int
             and row["unknownVersionCount"] == 0 and row["vulnerabilityCoverageComplete"] is True)
        manifest = row["manifest"]
        need(manifest["platform"] == "linux/amd64" and sha(manifest["configDigest"], DIGEST))
        if manifest["kind"] == "single-runtime-platform-index":
            child = manifest["platformManifestDigest"]
            need(sha(child, DIGEST))
        else:
            need(manifest["kind"] == "single-manifest")
            child = reference.split("@", 1)[1]
        if row["imageIdModel"] == "containerd-manifest-digest":
            need(row["imageId"] == child and row["runtimeReference"] == prefix + child)
        else:
            need(row["imageIdModel"] == "classic-config-digest"
                 and row["imageId"] == manifest["configDigest"] and row["runtimeReference"] == reference)


def check_inventory(package, inventory, repo):
    head, source, tree = package["qualifiedHead"], package["source"], package["tree"]
    need(inventory["sourceSha"] == head and inventory["sourceTree"] == tree
         and inventory["status"] == "QUALIFIED_SOURCE_AND_PUBLISHED_ARTIFACT_SUCCESSOR_TOOLS"
         and inventory["sourceMustBeExactAndClean"] is True
         and inventory["fetchFilesFromSourceShaNotHistoricalEvidenceCode"] is True)
    files = inventory["files"]
    need(isinstance(files, list) and positive(inventory["fileCount"])
         and len(files) == inventory["fileCount"] == len({item["path"] for item in files}))
    paths = {item["path"] for item in files}
    prior = repo.historical(PRIOR_INVENTORY)
    need({item["path"] for item in prior["files"]} <= paths and REQUIRED_NEW_TOOLS <= paths)
    for item in files:
        path = safe_path(item["path"])
        mode, kind, blob, raw = repo.entry(head, path)
        need(item["mode"] == mode == "100644" and kind == "blob" and item["gitBlobSha1"] == blob
             and sha(blob) and type(item["bytes"]) is int and item["bytes"] == len(raw)
             and sha(item["fileSha256"], HEX64) and item["fileSha256"] == hashlib.sha256(raw).hexdigest()
             and hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest() == blob)
    support = inventory["supportTrees"]
    need(isinstance(support, list) and support and len({item["path"] for item in support}) == len(support)
         and {item["path"] for item in prior["supportTrees"]} <= {item["path"] for item in support})
    for item in support:
        mode, kind, identity, _ = repo.entry(head, safe_path(item["path"]))
        need(mode == "040000" and kind == "tree" and sha(item["gitTreeSha1"])
             and item["gitTreeSha1"] == identity)
    need(all(inventory[key] is False for key in
             ("applicationReleaseSelected", "hostInstallationAccepted", "productionReady", "liveChanges")))
    need(inventory["compiledApiSourceEntriesAreNotStandaloneHostCommands"] is True
         and inventory["compiledApiRuntimeMustRemainExplicitlyPinned"] is True)
    q = inventory["qualification"]
    need(q["pr"] == package["pr"] and type(q["pr"]) is int and q["qualifiedHead"] == head
         and q["mainSource"] == source and q["mainSourceJobsPassed"] == package["mainSourceJobsPassed"]
         and type(q["mainSourceJobsPassed"]) is int
         and q["mainPublisherJobsPassed"] == package["publisherJobsPassed"]
         and type(q["mainPublisherJobsPassed"]) is int and q["sameSourcePublishedAuditPassed"] is True
         and q["currentWholeSourceCI"] == f"PASS_ALL{package['mainSourceJobsPassed']}_AT_EXACT_HEAD_AND_MAIN"
         and q["artifactEvidence"] == PROOF and q["independentlyHashReadArchives"] == len(ROLES)
         and type(q["independentlyHashReadArchives"]) is int)


def check_archives(package, proof, jobs):
    records = proof["records"]
    need(isinstance(records, list) and len(records) == len(ROLES)
         and {item["role"] for item in records} == ROLES
         and len({item["artifactId"] for item in records}) == len(ROLES))
    expected = {role: package["sourceCiRun"] for role in ROLES}
    expected.update({role: package["iamPublisher"]["run"] for role in
                     ("iam-input-manifest", "iam-source-build-publication", "iam-publication-manifest")})
    expected.update({"published-five-image-audit": package["appPublisher"]["run"],
                     "major-deployment-inspection": package["appPublisher"]["run"],
                     "wordpress-installable-zip": package["wordpressSourceRun"]})
    by_role = {}
    for row in records:
        need(positive(row["artifactId"]) and positive(row["runId"]) and row["runId"] == expected[row["role"]]
             and positive(row["jobId"]) and jobs.get(row["jobId"]) == row["runId"]
             and positive(row["bytes"]) and row["source"] == package["source"]
             and row["sourceTree"] == package["tree"] and sha(row["archiveSha256"], HEX64)
             and type(row["memberSha256"]) is dict and row["memberSha256"])
        expected_job = (package["iamPublisher"]["job"] if row["role"] in
                        {"iam-input-manifest", "iam-source-build-publication", "iam-publication-manifest"}
                        else package["appPublisher"]["auditJob"] if row["role"] == "published-five-image-audit"
                        else package["appPublisher"]["auditJob"] if row["role"] == "major-deployment-inspection"
                        else None)
        need(expected_job is None or row["jobId"] == expected_job)
        for path, digest in row["memberSha256"].items():
            safe_path(path)
            need(sha(digest, HEX64))
        metadata = row["apiMetadata"]
        need(type(metadata["id"]) is int and metadata["id"] == row["artifactId"]
             and type(metadata["size_in_bytes"]) is int and metadata["size_in_bytes"] == row["bytes"]
             and metadata["digest"] == "sha256:" + row["archiveSha256"]
             and metadata["workflow_run"]["id"] == row["runId"]
             and type(metadata["workflow_run"]["id"]) is int
             and metadata["workflow_run"]["head_sha"] == package["source"]
             and metadata["expired"] is False and row["apiDigestMatched"] is True
             and row["exactDeclaredSizeMatched"] is True and row["attemptAndJobTimeMatched"] is True)
        by_role[row["role"]] = row
    major = proof["majorWorkflows"]
    need(type(major) is dict and set(major) == MAJOR_ROLES)
    for role, result in major.items():
        need(type(result) is dict and result["passed"] is True
             and type(result["artifactId"]) is int and result["artifactId"] == by_role[role]["artifactId"]
             and type(result["runId"]) is int and result["runId"] == by_role[role]["runId"])
    plugin = proof["wordpressPlugin"]
    need(package["wordpressPlugin"] == plugin and plugin["source"] == package["source"]
         and plugin["sourceFileBytesMatched"] is True and plugin["archiveLayoutSafe"] is True
         and positive(plugin["sourceFileCount"]) and positive(plugin["artifactId"])
         and sha(plugin["archiveSha256"], HEX64) and sha(plugin["packageSha256"], HEX64)
         and plugin["artifactId"] == by_role["wordpress-installable-zip"]["artifactId"]
         and plugin["archiveSha256"] == by_role["wordpress-installable-zip"]["archiveSha256"]
         and plugin["workflowRunId"] == package["wordpressSourceRun"]
         and type(plugin["workflowRunId"]) is int and plugin["installed"] is False
         and plugin["liveChanges"] is False)


def check_reader_execution(package, proof, repo):
    execution = proof["readerExecution"]
    need(execution["environment"] == "local-offline" and execution["sourceCheckout"] == package["source"]
         and execution["archivesIndependentlyHashRead"] is True
         and execution["runtimeExecution"] is False and execution["liveChanges"] is False)
    readers = execution["readers"]
    need(isinstance(readers, list) and readers
         and len({(item["path"], item["sourceCommit"]) for item in readers}) == len(readers))
    for item in readers:
        path, source = safe_path(item["path"]), item["sourceCommit"]
        need(sha(source) and path.startswith("docs/qa/")
             and sha(item["gitBlobSha1"]) and sha(item["sha256"], HEX64)
             and isinstance(item["purpose"], str) and 0 < len(item["purpose"].strip()) <= 500)
        repo.canonical_reader_source(source)
        mode, kind, identity, raw = repo.entry(source, path)
        need(mode == "100644" and kind == "blob" and identity == item["gitBlobSha1"]
             and hashlib.sha256(raw).hexdigest() == item["sha256"]
             and hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest() == identity)


def check_catalog(package, repo):
    need(type(package["majorPackageCount"]) is int and package["majorPackageCount"] == 12
         and package["majorPackageIds"] == IDS and type(package["workLaneCount"]) is int
         and package["workLaneCount"] == 12 and type(package["cursorAgentNumber"]) is int
         and package["cursorAgentNumber"] == 13)
    catalog = package["majorPackages"]
    need(isinstance(catalog, list) and len(catalog) == 12 and [row["id"] for row in catalog] == IDS)
    covered = set()
    for item in catalog:
        need(isinstance(item["name"], str) and 0 < len(item["name"].strip()) <= 300
             and isinstance(item["sourcePaths"], list) and item["sourcePaths"]
             and len(item["sourcePaths"]) == len(set(item["sourcePaths"]))
             and isinstance(item["evidenceRoles"], list) and item["evidenceRoles"]
             and len(item["evidenceRoles"]) == len(set(item["evidenceRoles"]))
             and set(item["evidenceRoles"]) <= ROLES and set(item["evidenceRoles"]) & MAJOR_ROLES)
        covered.update(item["evidenceRoles"])
        for path in item["sourcePaths"]:
            mode, kind, _, _ = repo.entry(package["qualifiedHead"], safe_path(path))
            need(mode in {"100644", "100755"} and kind == "blob")
        local = safe_path(item["localEvidence"])
        need(local.startswith("docs/qa/round14-"))
        mode, kind, _, raw = repo.entry(package["qualifiedHead"], local)
        need(mode in {"100644", "100755"} and kind == "blob" and raw)
    need(MAJOR_ROLES <= covered)


def check_clock(clock, calculated, ledger, decision):
    need(clock["allowance_seconds"] == 259200 and type(clock["allowance_seconds"]) is int
         and isinstance(clock["workers"], list) and clock["workers"]
         and all(item["end"] is not None and item["state"] != "active" for item in clock["workers"]))
    for key in ("as_of", "project_active_seconds", "remaining_seconds", "worker_active_seconds", "allowance_exceeded"):
        need(clock[key] == calculated[key] and type(clock[key]) is type(calculated[key]))
    checkpoint = decision["clockCheckpoint"]
    need(checkpoint["asOf"] == clock["as_of"] and checkpoint["activeSeconds"] == clock["project_active_seconds"]
         and type(checkpoint["activeSeconds"]) is type(clock["project_active_seconds"])
         and checkpoint["remainingSeconds"] == clock["remaining_seconds"]
         and type(checkpoint["remainingSeconds"]) is type(clock["remaining_seconds"])
         and checkpoint["sharedAllowanceSeconds"] == clock["allowance_seconds"]
         and type(checkpoint["sharedAllowanceSeconds"]) is int and checkpoint["allRowsClosed"] is True)
    ids = {item["interval_id"] for item in clock["workers"]}
    need(len(ids) == len(clock["workers"])
         and all(set(item.get("active_worker_interval_ids", [])) <= ids for item in ledger["tasks"]))


def verify(bundle, repo):
    package, inventory, proof, ci = (bundle[key] for key in ("package", "inventory", "proof", "ci"))
    ledger, decision = bundle["ledger"], bundle["decision"]
    source, head, tree = package["source"], package["qualifiedHead"], package["tree"]
    need(sha(source) and sha(head) and sha(tree) and source != head
         and repo.tree(source) == repo.tree(head) == tree and positive(package["pr"])
         and package["status"] in {"SOURCE_AND_PUBLISHED_ARTIFACT_QUALIFIED_MAJOR_SUCCESSOR",
                                   "SOURCE_AND_PUBLISHED_ARTIFACT_QUALIFIED_CORRECTIVE_SUCCESSOR"})
    need(package["evidence"] == PROOF and package["operatorInventory"] == INVENTORY
         and package["operatorInventorySource"] == head and package["operatorInventoryTreeEqualsPackageTree"] is True
         and proof["source"] == source and proof["sourceTree"] == tree
         and all(package[key] is False for key in FALSE_FIELDS))
    need(all(proof[key] is True for key in ("packageQualified", "publishedAuditPassed", "localAuditPassed",
              "nativeRecoveryPassed", "privateConsolePassed", "all16SourceInputsMatched",
              "separateIamPublisherIndependentlyReviewed", "wordpressPluginSourceMatched", "actualEightArchivesHashRead")))
    need(all(proof[key] is False for key in ("applicationReleaseSelected", "liveChangesByCoordinator", "productionReady")))
    jobs = check_ci(package, proof, ci)
    check_images(package, proof)
    check_inventory(package, inventory, repo)
    check_archives(package, proof, jobs)
    check_reader_execution(package, proof, repo)
    check_catalog(package, repo)
    summary = package["qualificationSummary"]
    expected = {"source": source, "head": head, "tree": tree, "pr": package["pr"],
                "workLaneCount": 12, "majorPackageCount": 12, "majorPackageIds": IDS, "cursorAgentNumber": 13,
                "mainSourceJobsPassed": package["mainSourceJobsPassed"],
                "publisherJobsPassed": package["publisherJobsPassed"], "artifactsQualified": True,
                **{key: False for key in FALSE_FIELDS}}
    need(all(summary[key] == value and type(summary[key]) is type(value) for key, value in expected.items())
         and ledger["current_disposition"]["round14"] == summary and decision["latestRound14"] == summary)
    major = decision["currentMajorSource"]
    need(major["source"] == head and major["mergedAs"] == source and major["tree"] == tree
         and type(major["pr"]) is int and major["pr"] == package["pr"]
         and major["qualifiedPackage"] == PACKAGE and major["publicationEvidence"] == PROOF
         and major["wholeSourceCI"] == f"PASS_ALL{package['mainSourceJobsPassed']}_AT_EXACT_HEAD_TREE"
         and major["postMergeMainCI"] == f"PASS_ALL{package['mainSourceJobsPassed']}"
         and major["newPublicationAccepted"] is True and major["publishedArtifactsQualified"] is True
         and major["applicationReleaseSelected"] is False and major["currentCorrectiveSourceHistorical"] is True
         and decision["majorOperatorInventory"] == INVENTORY)
    source_evidence = safe_path(major["sourceEvidence"])
    need(source_evidence.startswith("docs/qa/round14-") and repo.current_text(source_evidence))
    need(decision["currentCorrectiveSource"] == repo.historical(VERDICT)["currentCorrectiveSource"]
         and decision["correctiveOperatorInventory"] == PRIOR_INVENTORY)
    need(decision["currentExecutionBatch"] == ledger["current_disposition"]["current_execution_batch"] == PROMPT)
    rows = {item["id"]: item for item in ledger["tasks"]}
    need(rows["R6.07"]["state"] == "PASS" and rows["R6.07"]["source_ref"] == source
         and decision["verdict"] == "NO_GO_FOR_PRODUCTION_ACCEPTANCE")
    prompt = bundle["prompt"]
    need(all(value in prompt for value in (source, head, tree, PACKAGE, INVENTORY,
                                          proof["wordpressPlugin"]["packageSha256"])))
    check_clock(bundle["clock"], bundle["calculatedClock"], ledger, decision)
    return {"contract": "accesslobby.round14-handoff-check.v1", "passed": True,
            "latestQualifiedSource": source, "qualifiedHead": head, "sourceTree": tree,
            "majorPackagesVerified": 12, "cursorAgent": 13, "archiveRecordsVerified": len(ROLES),
            "latestToolFilesVerified": inventory["fileCount"], "round13CorrectiveHistoryPreserved": True,
            "applicationReleaseSelected": False, "hostAcceptanceInferred": False,
            "productionReady": False, "liveChanges": False}


def negative_controls(bundle):
    """Mutations are applied to actual inputs; no normalization or synthetic qualification."""
    result = []
    def add(name, path, value):
        result.append((name, path, value))
    for key in ("source", "qualifiedHead", "tree"):
        add("package-" + key, ("package", key), None)
    add("pending-status", ("package", "status"), "ROUND14_QUALIFICATION_PENDING")
    add("numeric-boolean-pr", ("package", "pr"), True)
    add("missing-package", ("decision", "currentMajorSource", "qualifiedPackage"), PRIOR_INVENTORY)
    add("stale-major-source", ("decision", "currentMajorSource", "mergedAs"), bundle["package"]["qualifiedHead"])
    add("historical-corrective-relabeled", ("decision", "currentMajorSource", "currentCorrectiveSourceHistorical"), False)
    add("major-count", ("package", "majorPackageCount"), 11)
    add("duplicate-major-ids", ("package", "majorPackageIds"), IDS[:-1] + [IDS[0]])
    add("missing-catalog", ("package", "majorPackages"), bundle["package"]["majorPackages"][:-1])
    add("source-traversal", ("package", "majorPackages", 0, "sourcePaths"), ["../runtime.py"])
    add("unbacked-major", ("package", "majorPackages", 0, "evidenceRoles"), ["main-local-five-image-audit"])
    add("cursor-agent", ("package", "cursorAgentNumber"), 12)
    for key in FALSE_FIELDS:
        add("source-flag-" + key, ("package", key), True)
    add("numeric-false", ("package", "productionReady"), 0)
    add("string-false", ("package", "hostRolloutAccepted"), "false")
    add("summary-diverged", ("decision", "latestRound14", "majorPackageCount"), 11)
    add("ci-main-wrong-sha", ("ci", "mainSource", "groups", 0, "jobs", 0, "head_sha"), bundle["package"]["qualifiedHead"])
    add("ci-head-wrong-sha", ("ci", "headSource", "groups", 0, "jobs", 0, "head_sha"), bundle["package"]["source"])
    add("ci-job-failed", ("ci", "mainSource", "groups", 0, "jobs", 0, "conclusion"), "failure")
    add("ci-count-stale", ("ci", "mainSource", "passedJobCount"), 0)
    add("publisher-failed", ("ci", "appPublisher", "jobs", 0, "conclusion"), "failure")
    add("tool-count-stale", ("inventory", "fileCount"), 0)
    add("tool-missing", ("inventory", "files"), bundle["inventory"]["files"][:-1])
    add("tool-mode", ("inventory", "files", 0, "mode"), "120000")
    add("tool-hash", ("inventory", "files", 0, "fileSha256"), "0" * 63)
    add("support-tree", ("inventory", "supportTrees", 0, "gitTreeSha1"), "0" * 39)
    add("tool-installed", ("inventory", "hostInstallationAccepted"), True)
    add("missing-archive", ("proof", "records"), bundle["proof"]["records"][:-1])
    add("duplicate-archive", ("proof", "records", 1, "artifactId"), bundle["proof"]["records"][0]["artifactId"])
    add("archive-wrong-source", ("proof", "records", 0, "source"), bundle["package"]["qualifiedHead"])
    add("archive-wrong-run", ("proof", "records", 0, "runId"), 0)
    deployment = next(i for i, row in enumerate(bundle["proof"]["records"])
                      if row["role"] == "major-deployment-inspection")
    add("deployment-from-images-job", ("proof", "records", deployment, "jobId"),
        bundle["package"]["appPublisher"]["imagesJob"])
    add("archive-invalid-hash", ("proof", "records", 0, "archiveSha256"), "0" * 63)
    add("archive-api-digest", ("proof", "records", 0, "apiMetadata", "digest"), "sha256:" + "0" * 63)
    add("archive-member-traversal", ("proof", "records", 0, "memberSha256"), {"../report.json": "0" * 64})
    role = sorted(MAJOR_ROLES)[0]
    add("major-reader-failed", ("proof", "majorWorkflows", role, "passed"), False)
    add("major-reader-unbound", ("proof", "majorWorkflows", role, "artifactId"), 0)
    add("reader-archives-unread", ("proof", "readerExecution", "archivesIndependentlyHashRead"), False)
    add("reader-runtime-claim", ("proof", "readerExecution", "runtimeExecution"), True)
    add("reader-source-checkout", ("proof", "readerExecution", "sourceCheckout"), bundle["package"]["qualifiedHead"])
    add("reader-code-hash", ("proof", "readerExecution", "readers", 0, "sha256"), "0" * 63)
    add("plugin-unread", ("proof", "wordpressPlugin", "sourceFileBytesMatched"), False)
    add("plugin-installed", ("proof", "wordpressPlugin", "installed"), True)
    add("moving-image", ("proof", "images", 0, "publishedReference"), "ghcr.io/wb-devworld/accesslobby-api:main")
    add("image-wrong-platform", ("proof", "images", 0, "manifest", "platform"), "linux/arm64")
    add("image-runtime-mismatch", ("proof", "images", 0, "runtimeReference"), "ghcr.io/wb-devworld/accesslobby-api:main")
    add("incomplete-coverage", ("proof", "images", 0, "vulnerabilityCoverageComplete"), False)
    add("missing-prompt", ("prompt",), "pending handoff")
    add("stale-batch", ("decision", "currentExecutionBatch"), "docs/production-readiness/cursor-agent-13-2026-12-01.md")
    add("clock-open", ("clock", "workers", 0, "end"), None)
    add("clock-checkpoint-stale", ("decision", "clockCheckpoint", "activeSeconds"), -1)
    add("clock-total-stale", ("clock", "project_active_seconds"), -1)
    task = next(i for i, row in enumerate(bundle["ledger"]["tasks"]) if row["id"] == "R6.07")
    add("latest-source-task", ("ledger", "tasks", task, "source_ref"), bundle["package"]["qualifiedHead"])
    add("production-verdict", ("decision", "verdict"), "GO")
    return result


def refuse_contradictions(bundle, repo):
    verify(bundle, repo)
    cases = negative_controls(bundle)
    for name, path, value in cases:
        candidate = copy.deepcopy(bundle)
        parent = candidate
        for key in path[:-1]:
            parent = parent[key]
        parent[path[-1]] = value
        # Keep copies internally consistent so these cases exercise semantic
        # image/plugin checks rather than only the duplicated-proof equality.
        if path[:2] == ("proof", "images"):
            candidate["package"]["imageIdentities"] = copy.deepcopy(candidate["proof"]["images"])
            candidate["package"]["published"] = {
                row["role"]: row["publishedReference"] for row in candidate["proof"]["images"]}
        if path[:2] == ("proof", "wordpressPlugin"):
            candidate["package"]["wordpressPlugin"] = copy.deepcopy(candidate["proof"]["wordpressPlugin"])
        try:
            verify(candidate, repo)
        except (ValueError, KeyError, TypeError, IndexError, subprocess.CalledProcessError):
            continue
        raise ValueError("contradiction_accepted:" + name)
    return len(cases)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path.cwd())
    args = parser.parse_args()
    repo = Repository(args.root)
    repo.clean()
    bundle = {key: repo.document(path) for key, path in
              (("package", PACKAGE), ("inventory", INVENTORY), ("proof", PROOF), ("ci", CI),
               ("ledger", LEDGER), ("decision", VERDICT), ("clock", CLOCK))}
    bundle["prompt"] = repo.current_text(PROMPT)
    need(bundle["package"].get("syntheticTemplate") is not True
         and bundle["package"].get("qualificationClaimed") is not False, "synthetic_fixture_is_not_qualification")
    bundle["calculatedClock"] = parse(subprocess.check_output(
        ["python3", str(repo.root / "infra/scripts/project_active_clock.py"), str(repo.root / CLOCK), "report"],
        timeout=30))
    result = verify(bundle, repo)
    result["contradictoryMajorCasesRefused"] = refuse_contradictions(bundle, repo)
    repo.clean()
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
