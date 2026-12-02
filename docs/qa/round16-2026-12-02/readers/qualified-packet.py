"""Proposed offline corrected-main packet guard; not evidence of qualification by itself.

Copy under docs/qa/round16-2026-12-02/readers/ only after actual proof exists.
Existing canonical reader outputs are retained and hash-bound; this file checks
their provenance joins and release scope, not their thousands of inner checks.
"""
from datetime import datetime
from functools import lru_cache
from pathlib import Path, PurePosixPath
import copy
import hashlib
import json
import re
import subprocess

SOURCE = "PENDING_ACTUAL_MAIN_COMMIT"
HEAD = "d8e44e9cb04d4e5cd9e250044850f64a29195483"
TREE = "efd835e37d0cf9a19c384f99f674cef321654752"
OLD = "d4c361a5e39594f293c1c5ff0f996964772a7865"
OLD_TREE = "78c058e372b3b5b6a1b17497ecece22ac98b606d"
MANIFEST = "docs/releases/round16-qualified-2026-12-02.json"
SELECTION_PATH = "docs/qa/round16-2026-12-02/readers/corrected-main-selection.json"
HISTORICAL_EVIDENCE = "2d50e7dc2f87e459fdb4650ed3bcd24cb5bd1c1f"
_SELECTION = None
_SELECTION_RAW = None
_SELECTION_FILE = None
FALSE = ("applicationReleaseSelected", "operatorToolsSelectedForInstallation",
         "hostRolloutAccepted", "stagingAccepted", "operationsReady",
         "productionReady", "productionPromoted", "liveChanges")
RUNS = {"ci": ("PENDING", "CI", "push", SOURCE),
        "theme": ("PENDING", "Keycloak theme", "push", SOURCE),
        "wordpress": (46942544015, "WordPress connector", "push", OLD),
        "iam": ("PENDING", "Publish immutable IAM image", "workflow_run", SOURCE),
        "app": ("PENDING", "Publish immutable images", "workflow_run", SOURCE)}
WORKFLOW_PATHS = {"ci": ".github/workflows/ci.yml", "theme": ".github/workflows/keycloak-theme.yml",
                  "wordpress": ".github/workflows/wordpress.yml", "iam": ".github/workflows/publish-iam.yml",
                  "app": ".github/workflows/publish.yml"}
# role: run key, producing job name, reader-output key
ROLES = {
    "localFiveImageAudit": ("ci", "verify", "localImageAudit"),
    "nativeRecovery": ("ci", "iam-smoke", "nativeRecoveryAndConsole"),
    "privateConsole": ("ci", "private-iam-console", "nativeRecoveryAndConsole"),
    "privilegedMfa": ("ci", "iam-smoke", "privilegedMfa"),
    "nativeHumanRecovery": ("ci", "iam-smoke", "nativeHumanRecovery"),
    "nativeSmtpTls": ("ci", "iam-smoke", "nativeSmtpTls"),
    "iamPublisherInputs": ("iam", "iam-image", "iamPublication"),
    "iamPublisherSourceBuild": ("iam", "iam-image", "iamPublication"),
    "iamPublicationManifest": ("iam", "iam-image", "iamPublication"),
    "wordpressInstallablePackage": ("wordpress", "PHP 8.3 protocol and package", "wordpressPackage"),
    "publishedFiveImageAudit": ("app", "published-image-audit", "publishedImageAudit"),
    "deploymentInspectionFixture": ("app", "published-image-audit", "deploymentInspection"),
}
OUTPUT_CONTRACTS = {
    "localImageAudit": "accesslobby.round13-offline-audit-evidence-read.v1",
    "publishedImageAudit": "accesslobby.round13-offline-audit-evidence-read.v1",
    "nativeRecoveryAndConsole": "accesslobby.offline-native-semantics.v1",
    "iamPublication": "accesslobby.round13-offline-iam-publisher-read.v1",
    "wordpressPackage": "accesslobby.round13-wordpress-package-read.v1",
    "privilegedMfa": "accesslobby.privileged-mfa-api-native.v1",
    "nativeHumanRecovery": "accesslobby.iam-human-recovery-native.v1",
    "nativeSmtpTls": "accesslobby.native-smtp-tls.v1",
    "deploymentInspection": "accesslobby.deployment-inspection-ci.v1",
}
SUPPORT = {"infra/private-iam", "infra/operations", "apps/api/src",
           "apps/api/migrations", "infra/iam-gateway"}
WP_COMPONENTS = {"integrations/wordpress", "apps/api", "apps/web", "infra/keycloak",
                 "infra/iam-gateway", "examples/reference-consumer"}
IMAGE_ROLES = {"api", "web", "iam", "iam-gateway", "reference-consumer"}
EXPECTED_MEMBERS = {role: {"report.json"} for role in ROLES}
EXPECTED_MEMBERS.update({
    "nativeRecovery": {"report.json", "baseline.json"},
    "iamPublisherInputs": {"accesslobby-iam-source-input-manifest.json"},
    "iamPublicationManifest": {"iam-publication.json"},
    "wordpressInstallablePackage": {"accesslobby-sso-0.1.0-alpha.9.zip", "accesslobby-sso-0.1.0-alpha.9.zip.sha256"},
    "iamPublisherSourceBuild": set("baseline-dependency-trees.log baseline-deployment-dependencies.txt "
        "baseline-deployment-effective-pom.log baseline-deployment-effective-pom.xml "
        "baseline-runtime-dependencies.txt baseline-runtime-effective-pom.log baseline-runtime-effective-pom.xml "
        "extract-source.log patched-dependency-trees.log patched-deployment-dependencies.txt "
        "patched-deployment-effective-pom.log patched-deployment-effective-pom.xml patched-runtime-dependencies.txt "
        "patched-runtime-effective-pom.log patched-runtime-effective-pom.xml server-build-tests-enabled.log "
        "source-build.properties upstream-extensions.xml upstream-root-pom.xml wrapper-version.log provenance.json".split()),
})
CANONICAL_READERS = {
    "image-audit.py": "bb1c2088f7ba59e90a253e507409658a2443bd4551c790652f946e1c0b28ae26",
    "iam-publication.py": "9dd7c0c2ae58e14e3d7924377f736da774f45fb0a50835b35359901e3cbffa60",
    "native-recovery-console.py": "23d5d64d220133b02c5ebba6fe219653b38c224ef66e39ef981d410ab4849278",
    "wordpress-package.py": "b2d6c802a5ee60f9da292aeecf84a0323e78f7a6363ae72458ee7dbd00cd6005",
}
ARTIFACT_NAMES = {
    "localFiveImageAudit": "accesslobby-container-image-audit",
    "nativeRecovery": "accesslobby-iam-database-recovery",
    "privateConsole": "accesslobby-private-iam-console",
    "privilegedMfa": "accesslobby-iam-privileged-mfa",
    "nativeHumanRecovery": "accesslobby-iam-human-recovery",
    "nativeSmtpTls": "accesslobby-iam-smtp-tls",
    "iamPublisherInputs": "accesslobby-iam-inputs-iam-image",
    "iamPublisherSourceBuild": "accesslobby-iam-source-build-publication-{attempt}",
    "iamPublicationManifest": "accesslobby-iam-publication-{attempt}",
    "wordpressInstallablePackage": "accesslobby-wordpress-pilot-php-8.3",
    "publishedFiveImageAudit": "accesslobby-published-container-image-audit",
    "deploymentInspectionFixture": "accesslobby-round14-deployment-inspection",
}
OUTPUT_FALSE = {
    "localImageAudit": ("applicationReleaseSelected", "productionReady"),
    "publishedImageAudit": ("applicationReleaseSelected", "productionReady"),
    "nativeRecoveryAndConsole": ("actualOffhostAccepted", "liveDatabaseUpgradeAccepted", "productionRtoAccepted",
                                  "applicationReleaseSelected", "productionReady", "liveChanges"),
    "iamPublication": ("applicationReleaseSelected", "liveChanges", "productionReady"),
    "wordpressPackage": ("installed", "liveChanges"),
    "privilegedMfa": ("humanEnrollmentPerformed", "independentProductionRecoveryTested", "productionQualified"),
    "nativeHumanRecovery": ("deployedMailProviderTested", "protectedPilotRecoveryTested", "stagingQualified", "productionQualified"),
    "nativeSmtpTls": ("actualLiveMailProviderTested", "actualMailboxDeliveryTested", "jreDefaultTrustBundleQualified",
                      "stagingQualified", "productionQualified"),
    "deploymentInspection": ("configBytesReadBack", "applicationProgramBehaviorVerified", "durableStateReadbackAccepted",
                             "hostRolloutAccepted", "liveChanges", "productionReady"),
}

def need(value, reason):
    if not value:
        raise ValueError("round16_qualified_packet_refused:" + reason)

def exact(value, keys, why):
    need(type(value) is dict and set(value) == set(keys), why + "_keys")

def integer(value):
    return type(value) is int and value > 0

def digest(value, length=64):
    return type(value) is str and re.fullmatch("[0-9a-f]{%d}" % length, value) is not None

def sha(raw):
    return hashlib.sha256(raw).hexdigest()

def unique(pairs):
    result = {}
    for key, value in pairs:
        need(key not in result, "duplicate_json_key")
        result[key] = value
    return result

def parse(raw):
    return json.loads(raw, object_pairs_hook=unique,
                      parse_constant=lambda _: need(False, "nonfinite_json"))

def stamp(value):
    need(type(value) is str and value.endswith("Z"), "utc_timestamp")
    return datetime.fromisoformat(value.removesuffix("Z") + "+00:00")

def safe_path(value):
    need(type(value) is str and "\\" not in value, "path")
    path = PurePosixPath(value)
    need(not path.is_absolute() and ".." not in path.parts and str(path) == value
         and value.startswith("docs/"), "docs_relative_path")
    return path

def read(root, path):
    relative = safe_path(path)
    target = Path(root)
    for piece in relative.parts:
        target /= piece
        need(not target.is_symlink(), "symlink")
    need(target.is_file() and 0 < target.stat().st_size < 16 * 1024 * 1024, "file_size")
    return target.read_bytes()

def bound_json(root, descriptor):
    exact(descriptor, ("path", "bytes", "sha256"), "file_descriptor")
    need(integer(descriptor["bytes"]) and digest(descriptor["sha256"]), "file_identity")
    raw = read(root, descriptor["path"])
    need(len(raw) == descriptor["bytes"] and sha(raw) == descriptor["sha256"], "file_bytes")
    return parse(raw)

@lru_cache(maxsize=None)
def git(root, *args):
    return subprocess.check_output(["git", "-C", str(root), *args], timeout=30)

def check_scope(value):
    need(all(value[key] is False for key in FALSE), "scope_false_flags")


def require_selection_ready(path=None):
    """No PENDING selection, guessed run or prior F5 run can qualify a packet."""
    global SOURCE, RUNS, _SELECTION, _SELECTION_RAW, _SELECTION_FILE
    path = Path(path) if path is not None else (_SELECTION_FILE or Path(__file__).with_name("corrected-main-selection.json"))
    need(path.is_file() and not path.is_symlink() and 0 < path.stat().st_size < 65536, "selection_file")
    raw = path.read_bytes()
    selected = parse(raw)
    exact(selected, ("contract", "status", "source", "head", "tree", "pr", "runs",
                     "historicalInventoryPublishedCommit"), "selection")
    need(selected["contract"] == "accesslobby.round16-corrected-main-selection.v1"
         and selected["status"] == "EXACT_ACTUAL_MAIN_AND_COMPLETED_RUNS_BOUND"
         and digest(selected["source"], 40)
         and selected["source"] not in {HEAD, OLD, "f5c86cfbea3b36bca16be7e75dd076d540cfe9cb"}
         and selected["head"] == HEAD and selected["tree"] == TREE
         and type(selected["pr"]) is int and selected["pr"] == 115
         and selected["historicalInventoryPublishedCommit"] == HISTORICAL_EVIDENCE,
         "actual_main_selection_pending_or_wrong")
    exact(selected["runs"], RUNS, "selection_runs")
    for key, row in selected["runs"].items():
        exact(row, ("id", "attempt"), "selected_run")
        need(integer(row["id"]) and integer(row["attempt"]), "selected_run_pending")
    need(selected["runs"]["wordpress"] == {"id": 46942544015, "attempt": 1}, "retained_wordpress_selection")
    SOURCE = selected["source"]
    RUNS = {key: (selected["runs"][key]["id"], name, event, OLD if key == "wordpress" else SOURCE)
            for key, (_, name, event, _) in RUNS.items()}
    _SELECTION, _SELECTION_RAW = selected, raw
    _SELECTION_FILE = path
    return selected


def bind_template_selection(release, proof):
    need(_SELECTION is not None, "selection_not_ready")
    for item in (release, proof):
        need(item["head"] == HEAD and item["tree"] == TREE
             and item["source"] in {"PENDING_ACTUAL_MAIN_COMMIT", SOURCE}, "template_candidate_identity")
        item["source"] = SOURCE
    for row in proof["records"]:
        if row["runKey"] != "wordpress":
            need(row["source"] in {"PENDING_ACTUAL_MAIN_COMMIT", SOURCE} and row["tree"] == TREE,
                 "template_artifact_source")
            row["source"] = SOURCE
    need(proof["wordpress"]["currentSource"] in {"PENDING_ACTUAL_MAIN_COMMIT", SOURCE}, "template_wp_source")
    proof["wordpress"]["currentSource"] = SOURCE


def check_runs(api, release):
    need(digest(SOURCE, 40) and _SELECTION is not None, "actual_main_selection_pending")
    exact(api, ("repository", "runs", "jobs", "artifacts"), "api_snapshot")
    need(api["repository"]["full_name"] == "WB-DevWorld/AccessLobby"
         and integer(api["repository"]["id"]), "repository")
    exact(api["runs"], RUNS, "runs")
    for key, (fixed, name, event, source) in RUNS.items():
        run = api["runs"][key]
        need(integer(run["id"]) and (fixed is None or run["id"] == fixed)
             and run["id"] == release["runs"][key]["id"]
             and integer(run["run_attempt"]) and run["run_attempt"] == release["runs"][key]["attempt"]
             and run["run_attempt"] == _SELECTION["runs"][key]["attempt"]
             and run["name"] == name and run["event"] == event and run["head_branch"] == "main"
             and run["path"] == WORKFLOW_PATHS[key]
             and run["head_sha"] == source and run["status"] == "completed"
             and run["conclusion"] == "success"
             and run["repository"]["id"] == run["head_repository"]["id"] == api["repository"]["id"], "run_identity")
    need(release["publisherUpstreams"] == {"iam": release["runs"]["theme"],
                                           "app": release["runs"]["ci"]}, "publisher_upstreams")

def check_records(proof, api):
    rows = proof["records"]
    need(type(rows) is list and len(rows) == 12 and {r["role"] for r in rows} == set(ROLES)
         and len({r["artifactId"] for r in rows}) == 12, "artifact_role_set")
    artifacts = {row["id"]: row for row in api["artifacts"]}
    jobs = {row["id"]: row for row in api["jobs"]}
    need(len(artifacts) == len(api["artifacts"]) and len(jobs) == len(api["jobs"]), "api_unique_ids")
    for row in rows:
        exact(row, ("role", "artifactId", "source", "tree", "runKey", "jobId", "zipBytes",
                    "zipSha256", "members", "readerOutput"), "artifact_record")
        run_key, job_name, output = ROLES[row["role"]]
        source = OLD if run_key == "wordpress" else SOURCE
        tree = OLD_TREE if run_key == "wordpress" else TREE
        run = api["runs"][run_key]
        need(integer(row["artifactId"]) and integer(row["jobId"]), "artifact_ids")
        artifact, job = artifacts[row["artifactId"]], jobs[row["jobId"]]
        need(row["source"] == source and row["tree"] == tree and row["runKey"] == run_key
             and row["readerOutput"] == output, "artifact_source_role")
        need(integer(row["zipBytes"]) and digest(row["zipSha256"])
             and artifact["name"] == ARTIFACT_NAMES[row["role"]].format(attempt=run["run_attempt"])
             and type(artifact["size_in_bytes"]) is int and artifact["size_in_bytes"] == row["zipBytes"]
             and artifact["digest"] == "sha256:" + row["zipSha256"]
             and artifact["expired"] is False
             and artifact["workflow_run"]["id"] == run["id"]
             and artifact["workflow_run"]["head_sha"] == source
             and artifact["workflow_run"]["head_branch"] == "main"
             and artifact["workflow_run"]["repository_id"] == api["repository"]["id"]
             and artifact["workflow_run"]["head_repository_id"] == api["repository"]["id"], "archive_api_identity")
        need(job["name"] == job_name and job["run_id"] == run["id"] and integer(job["run_attempt"])
             and job["run_attempt"] == run["run_attempt"] and job["head_sha"] == source
             and job["status"] == "completed" and job["conclusion"] == "success"
             and stamp(job["started_at"]) <= stamp(artifact["created_at"]) <= stamp(job["completed_at"])
             and stamp(artifact["created_at"]) < stamp(artifact["expires_at"]), "artifact_producer")
        need(type(row["members"]) is dict and set(row["members"]) == EXPECTED_MEMBERS[row["role"]], "archive_members")
        for member, item in row["members"].items():
            path = PurePosixPath(member)
            need(not path.is_absolute() and ".." not in path.parts and "\\" not in member
                 and str(path) == member, "member_path")
            exact(item, ("bytes", "sha256"), "member_identity")
            need(type(item["bytes"]) is int and item["bytes"] >= 0 and digest(item["sha256"]), "member_identity_values")

def check_images(release, proof):
    images = proof["images"]
    need(type(images) is list and len(images) == 5 and {r["role"] for r in images} == IMAGE_ROLES
         and set(release["published"]) == IMAGE_ROLES, "five_image_roles")
    for item in images:
        exact(item, ("role", "publishedReference", "runtimeReference", "imageId", "imageIdModel", "manifest",
                     "highCriticalCount", "unknownVersionCount", "coverageComplete"), "image")
        prefix = "ghcr.io/wb-devworld/accesslobby-" + item["role"] + "@"
        need(re.fullmatch(re.escape(prefix) + r"sha256:[0-9a-f]{64}", item["publishedReference"]) is not None
             and release["published"][item["role"]] == item["publishedReference"]
             and re.fullmatch(r"sha256:[0-9a-f]{64}", item["imageId"]) is not None, "immutable_image_graph")
        manifest = item["manifest"]
        need(type(manifest) is dict and manifest["platform"] == "linux/amd64"
             and re.fullmatch(r"sha256:[0-9a-f]{64}", manifest["configDigest"]) is not None, "image_config")
        if manifest["kind"] == "single-runtime-platform-index":
            exact(manifest, ("kind", "platform", "configDigest", "platformManifestDigest", "attestationDescriptors"), "platform_index")
            need(re.fullmatch(r"sha256:[0-9a-f]{64}", manifest["platformManifestDigest"]) is not None
                 and type(manifest["attestationDescriptors"]) is int and 0 <= manifest["attestationDescriptors"] <= 7,
                 "image_platform_manifest")
            child = manifest["platformManifestDigest"]
        else:
            exact(manifest, ("kind", "platform", "configDigest"), "single_manifest")
            need(manifest["kind"] == "single-manifest", "image_manifest_kind")
            child = item["publishedReference"][len(prefix):]
        if item["imageIdModel"] == "containerd-manifest-digest":
            need(item["imageId"] == child and item["runtimeReference"] == prefix + child, "containerd_identity")
        else:
            need(item["imageIdModel"] == "classic-config-digest" and item["imageId"] == manifest["configDigest"]
                 and item["runtimeReference"] == item["publishedReference"], "classic_identity")
        need(type(item["highCriticalCount"]) is int and item["highCriticalCount"] == 0
             and type(item["unknownVersionCount"]) is int and item["unknownVersionCount"] == 0
             and item["coverageComplete"] is True, "image_findings")

def check_wordpress(root, proof):
    wp = proof["wordpress"]
    exact(wp, ("basis", "currentSource", "artifactSource", "packageSha256", "componentTrees", "files"), "wordpress")
    need(wp["basis"] == "UNCHANGED_COMPONENT_SOURCE_AND_PACKAGE_BYTES" and wp["currentSource"] == SOURCE
         and wp["artifactSource"] == OLD
         and wp["packageSha256"] == "6808564677bda4fb4d998bb26e20db18e861afe52906f7e8e972014df7e529ad"
         and set(wp["componentTrees"]) == WP_COMPONENTS, "wordpress_component_exception")
    for path, tree in wp["componentTrees"].items():
        need(digest(tree, 40) and git(root, "rev-parse", SOURCE + ":" + path).decode().strip()
             == git(root, "rev-parse", OLD + ":" + path).decode().strip() == tree, "component_tree_bytes")
    need(type(wp["files"]) is list and len(wp["files"]) == len({r["path"] for r in wp["files"]}) == 50,
         "wordpress_file_set")
    for item in wp["files"]:
        exact(item, ("path", "bytes", "sha256"), "wordpress_file")
        need(item["path"].startswith("integrations/wordpress/") and ".." not in PurePosixPath(item["path"]).parts,
             "wordpress_file_path")
        raw = git(root, "show", SOURCE + ":" + item["path"])
        need(raw == git(root, "show", OLD + ":" + item["path"]) and integer(item["bytes"])
             and len(raw) == item["bytes"] and sha(raw) == item["sha256"], "wordpress_file_bytes")

def check_inventory(root, inventory, historical_api_proof=None):
    need(inventory["contract"] == "accesslobby.round16-operator-tool-custody.v1"
         and inventory["status"] == "SOURCE_CUSTODY_AND_HOSTED_ARTIFACTS_VERIFIED_HOST_SELECTION_PENDING"
         and inventory["sourceSha"] == SOURCE and inventory["sourceTree"] == TREE
         and inventory["fileCount"] == 75 and type(inventory["fileCount"]) is int
         and inventory["allSourceEntryCount"] == 158 and type(inventory["allSourceEntryCount"]) is int,
         "inventory_identity")
    qualification = {key: "PASS" for key in ("actualMainSourceCI", "actualMainNativeIAM", "actualMainTheme",
        "sameSourceAppPublisher", "sameSourceIamPublisher", "fiveImageAuditAndInspection", "independentArchiveVerification")}
    qualification.update(actualMainWordPress="UNCHANGED_COMPONENT_SOURCE_AND_PACKAGE_BYTES_AT_D4",
        completeCurrentQualifiedToolSelection="NOT_SELECTED",
        hostCompatibilityAndInstalledBytes="PENDING_AUTHENTICATED_BASELINE_AND_DELIBERATE_SELECTION")
    need(inventory["qualification"] == qualification, "inventory_qualification_boundary")
    need(all(inventory[k] is False for k in ("operatorToolsSelectedForInstallation", "applicationReleaseSelected",
             "hostInstallationAccepted", "productionReady", "productionPromoted", "liveChanges")), "inventory_scope")
    check_inventory_bytes(root, inventory, historical_api_proof)

def check_inventory_bytes(root, inventory, historical_api_proof=None):
    """Exact source-byte custody only, also callable before hosted qualification."""
    need(inventory["sourceSha"] == SOURCE and inventory["sourceTree"] == TREE, "inventory_byte_source")
    rows = inventory["allSourceEntries"]
    need(len(rows) == len({r["path"] for r in rows}) == 158 and len(inventory["files"]) == 75
         and len({r["path"] for r in inventory["files"]}) == 75, "inventory_counts")
    for item in rows:
        path = PurePosixPath(item["path"])
        need(not path.is_absolute() and ".." not in path.parts and item["mode"] in {"100644", "100755"}
             and item["sourceSha"] == SOURCE, "inventory_entry")
        raw = git(root, "show", SOURCE + ":" + str(path))
        mode, kind, blob = git(root, "ls-tree", SOURCE, "--", str(path)).decode().split("\t", 1)[0].split()
        need(mode == item["mode"] and kind == "blob" and blob == item["gitBlobSha1"]
             and integer(item["bytes"]) and len(raw) == item["bytes"] and sha(raw) == item["fileSha256"], "inventory_bytes")
    by_path = {r["path"]: r for r in rows}
    need(all(by_path[r["path"]] == r for r in inventory["files"]), "primary_union_bytes")
    trees = inventory["supportTrees"]
    need(len(trees) == 5 and {r["path"] for r in trees} == SUPPORT, "support_tree_set")
    support_files = set()
    for item in trees:
        tracked = git(root, "ls-tree", "-r", "--name-only", SOURCE, "--", item["path"]).decode().splitlines()
        need(git(root, "rev-parse", SOURCE + ":" + item["path"]).decode().strip() == item["gitTreeSha1"]
             and item["sourceSha"] == SOURCE and tracked == item["filePaths"]
             and len(tracked) == item["recursiveFileCount"] and set(tracked) <= set(by_path), "support_tree_completeness")
        support_files.update(tracked)
    need(len(support_files) == 110, "support_union_count")
    historical = inventory["historicalInventory"]
    need(historical["evidenceCheckoutSha"] == HISTORICAL_EVIDENCE
         and historical.get("publishedCommitObjectReadLocally") is True
         and historical.get("publishedApiReceiptVerified") is True
         and historical.get("pointerQualification") == "PUBLISHED_API_AND_EXACT_LOCAL_GIT_BLOB_VERIFIED"
         and historical.get("localContentProofCommit") == HISTORICAL_EVIDENCE,
         "historical_public_pointer_pending")
    historical_path = "docs/releases/round13-operator-tools-2026-12-01.json"
    need(historical["path"] == historical_path, "historical_inventory_path")
    if historical_api_proof is None:
        receipt = bound_json(root, historical["publishedApiProof"])
    else:
        descriptor = historical["publishedApiProof"]
        exact(descriptor, ("path", "bytes", "sha256"), "historical_api_descriptor")
        safe_path(descriptor["path"])
        need(type(historical_api_proof) is bytes and len(historical_api_proof) == descriptor["bytes"]
             and sha(historical_api_proof) == descriptor["sha256"], "historical_api_bytes")
        receipt = parse(historical_api_proof)
    need(receipt["contract"] == "accesslobby.published-historical-inventory-read.v1"
         and receipt["publishedCommit"] == HISTORICAL_EVIDENCE
         and receipt["publishedTree"] == historical["localContentProofTree"] == "337d0a6127fb65d2a780372a47d20952916979cc"
         and receipt["path"] == historical_path and receipt["gitBlobSha1"] == historical["gitBlobSha1"]
         == "43c6968a2820be15b76c65555dfc8989d249142a"
         and type(receipt["bytes"]) is int and receipt["bytes"] == historical["bytes"] == 17450
         and receipt["sha256"] == historical["fileSha256"]
         == "a3ac09af813dbfef71428d44dc90dfc0d650491547347b0e0a83733d60e7c307"
         and receipt["source"] == "COORDINATOR_AUTHORIZED_CONNECTOR_READ_OF_SINGLE_PUBLIC_FILE"
         and receipt["agentNetworkUsed"] is False,
         "historical_published_blob")
    # Bind the actual published commit object as well as the retained API read.
    # An unpublished same-tree predecessor is not this historical pointer.
    commit = git(root, "cat-file", "commit", HISTORICAL_EVIDENCE)
    need(hashlib.sha1(b"commit " + str(len(commit)).encode() + b"\0" + commit).hexdigest()
         == HISTORICAL_EVIDENCE
         and git(root, "rev-parse", HISTORICAL_EVIDENCE + "^{tree}").decode().strip()
         == historical["localContentProofTree"] == receipt["publishedTree"], "historical_published_commit")
    mode, kind, blob = git(root, "ls-tree", HISTORICAL_EVIDENCE, "--", historical_path).decode().split("\t", 1)[0].split()
    content = git(root, "show", HISTORICAL_EVIDENCE + ":" + historical_path)
    need(mode == "100644" and kind == "blob" and blob == historical["gitBlobSha1"] == receipt["gitBlobSha1"]
         and len(content) == historical["bytes"] == receipt["bytes"]
         and sha(content) == historical["fileSha256"] == receipt["sha256"], "historical_published_file")


def check_deployment_components(positive, images, source, tree):
    """Require the actual per-container child when its Image is an index."""
    need(positive["contract"] == "accesslobby.deployment-inspection.v1"
         and positive["passed"] is True and positive["failures"] == [] and positive["readOnly"] is True
         and positive["candidateSource"] == source and positive["candidateTree"] == tree,
         "deployment_positive_identity")
    need(all(positive[key] is False for key in ("observationsAtomic", "configBytesReadBack",
        "durableStateReadbackAccepted", "releaseProvenanceIndependentlyVerified", "sourceSelectionMade",
        "deploymentAccepted", "hostRolloutAccepted", "liveChanges", "productionReady"))
         and positive["durableProvenance"] == "operator-supplied-private-file", "deployment_positive_boundary")
    rows = positive["components"]
    need(type(rows) is list and len(rows) == 5 and {r["role"] for r in rows} == IMAGE_ROLES,
         "deployment_component_roles")
    graphs = {item["role"]: item for item in images}
    need(set(graphs) == IMAGE_ROLES, "deployment_qualified_graph_roles")
    for row in rows:
        role = row["role"]
        image = graphs[role]
        ref, manifest = image["publishedReference"], image["manifest"]
        index = ref.split("@", 1)[1]
        child = manifest["platformManifestDigest"] if manifest["kind"] == "single-runtime-platform-index" else index
        descriptor = (row["observedManifestDigest"], row["observedManifestOs"], row["observedManifestArchitecture"])
        missing, matching = descriptor == (None, None, None), descriptor == (child, "linux", "amd64")
        model = row["imageIdModel"]
        need(row["selection"] == "candidate" and row["passed"] is True and row["failures"] == []
             and row["candidateRuntimeIdentityMatched"] is True and row["qualifiedManifestConfigBindingSupplied"] is True
             and row["expectedReference"] == row["observedReference"] == ref
             and row["observedSource"] == (source if role in {"api", "web"} else None)
             and all(row[key] is False for key in ("preservedPinMatched", "preservedRegistryDigestPinned",
                                                    "preservedRuntimeIdentityVerified")), "deployment_component_binding")
        if model == "classic-config-digest":
            need(row["observedImageId"] == manifest["configDigest"] and (missing or matching), "deployment_classic_identity")
        elif model == "containerd-manifest-digest":
            need(row["observedImageId"] == child and (missing or matching), "deployment_child_identity")
        else:
            need(model == "containerd-index-with-resolved-manifest"
                 and manifest["kind"] == "single-runtime-platform-index"
                 and row["observedImageId"] == index and matching, "deployment_index_resolved_identity")
        need(row["configDigestObservedAsImageId"] is (model == "classic-config-digest")
             and row["platformDigestObservedAsImageId"] is (model == "containerd-manifest-digest")
             and row["indexDigestObservedWithResolvedManifest"] is (model == "containerd-index-with-resolved-manifest"),
             "deployment_model_flags")


def check_deployment_inspection(release, proof, inspection):
    need(inspection["contract"] == "accesslobby.deployment-inspection-ci.v1"
         and inspection["source"] == SOURCE and inspection["tree"] == TREE and inspection["passed"] is True,
         "deployment_fixture_identity")
    need(all(inspection[key] is True for key in ("positiveComparisonPassed", "durableDriftRefused",
        "runtimeIdentityDriftRefused", "wrongPlatformManifestRefused", "wrongRolePublicationRefused",
        "preservedScopeRemainsUnqualified")), "deployment_fixture_six_controls")
    need(all(inspection[key] is False for key in OUTPUT_FALSE["deploymentInspection"]), "deployment_fixture_boundary")
    cleanup = inspection["cleanup"]
    need(cleanup["passed"] is True and type(cleanup["containersRemoved"]) is int and cleanup["containersRemoved"] == 5
         and type(cleanup["newImageReferencesRemoved"]) is int and cleanup["newImageReferencesRemoved"] == 5
         and cleanup["privateInputsRemoved"] is True and cleanup["privateInputsCleanupFailed"] is False,
         "deployment_fixture_cleanup")
    check_deployment_components(inspection["positive"], proof["images"], SOURCE, TREE)

def check_output_links(release, proof, outputs, publication_report, api):
    records = {r["role"]: r for r in proof["records"]}
    for key, role in (("localImageAudit", "localFiveImageAudit"),
                      ("publishedImageAudit", "publishedFiveImageAudit")):
        need(outputs[key]["reportSha256"] == records[role]["members"]["report.json"]["sha256"], "audit_reader_member")
    for key in ("privilegedMfa", "nativeHumanRecovery", "nativeSmtpTls", "deploymentInspection"):
        role = {"privilegedMfa": "privilegedMfa", "nativeHumanRecovery": "nativeHumanRecovery",
                "nativeSmtpTls": "nativeSmtpTls", "deploymentInspection": "deploymentInspectionFixture"}[key]
        need(proof["readerOutputs"][key]["sha256"] == records[role]["members"]["report.json"]["sha256"],
             "native_original_report_binding")
    wp = outputs["wordpressPackage"]
    need(wp["artifactId"] == records["wordpressInstallablePackage"]["artifactId"]
         and wp["archiveSha256"] == records["wordpressInstallablePackage"]["zipSha256"]
         and wp["workflowRunId"] == release["runs"]["wordpress"]["id"], "wordpress_reader_archive")
    native_records = outputs["nativeRecoveryAndConsole"]["artifactRecords"]
    need(len(native_records) == 2 and {r["artifactId"] for r in native_records}
         == {records[k]["artifactId"] for k in ("nativeRecovery", "privateConsole")}, "native_reader_archives")
    for item in native_records:
        row = next(r for r in records.values() if r["artifactId"] == item["artifactId"])
        need(item["archiveSha256"] == row["zipSha256"] and item["archiveBytes"] == row["zipBytes"]
             and item["apiDigestAndSizeMatched"] is True and item["workflowRunAndSourceMatched"] is True
             and item["reportMemberSha256"] == {k: v["sha256"] for k, v in row["members"].items()}, "native_reader_archive_bytes")
    iam = outputs["iamPublication"]
    need(iam["actualThreeArchivesHashRead"] is True and iam["publisher"]["runId"] == release["runs"]["iam"]["id"]
         and iam["publisher"]["attempt"] == release["runs"]["iam"]["attempt"]
         and iam["upstreamTheme"]["runId"] == release["runs"]["theme"]["id"]
         and iam["upstreamTheme"]["attempt"] == release["runs"]["theme"]["attempt"], "iam_reader_run_joins")
    need(len(iam["records"]) == 3, "iam_reader_archive_count")
    for item in iam["records"]:
        role = {"inputs": "iamPublisherInputs", "build": "iamPublisherSourceBuild",
                "publication": "iamPublicationManifest"}[item["kind"]]
        need(item["artifactId"] == records[role]["artifactId"]
             and item["archiveSha256"] == records[role]["zipSha256"], "iam_reader_archive_bytes")
    need(proof["publicationReport"]["sha256"] == records["publishedFiveImageAudit"]["members"]["report.json"]["sha256"]
         and publication_report["sourceCommit"] == SOURCE and publication_report["passed"] is True, "original_publication_report")
    publication = publication_report["publication"]
    need(publication["repository"] == "WB-DevWorld/AccessLobby" and publication["sourceSha"] == SOURCE, "publication_repository")
    for selected, observed in (("ci", "upstreamCI"), ("iam", "iamPublisher"), ("app", "appPublisher")):
        need(publication[observed]["runId"] == release["runs"][selected]["id"]
             and publication[observed]["attempt"] == release["runs"][selected]["attempt"], "publication_run_join")
    need(publication["iamPublisher"]["upstreamThemeRunId"] == release["runs"]["theme"]["id"]
         and publication["iamPublisher"]["upstreamThemeAttempt"] == release["runs"]["theme"]["attempt"], "publication_theme_join")
    images_job = next(r for r in api["jobs"] if r["id"] == publication["appPublisher"]["imagesJobId"])
    need(images_job["name"] == "images" and images_job["run_id"] == release["runs"]["app"]["id"]
         and images_job["run_attempt"] == release["runs"]["app"]["attempt"]
         and images_job["head_sha"] == SOURCE and images_job["status"] == "completed"
         and images_job["conclusion"] == "success", "images_job")
    actual_images = []
    for item in outputs["publishedImageAudit"]["images"]:
        actual_images.append({"role": item["role"], "publishedReference": item["publishedReference"],
            "runtimeReference": item["runtimeReference"], "imageId": item["imageId"],
            "imageIdModel": item["imageIdModel"], "manifest": item["manifest"],
            "highCriticalCount": item["highCriticalCount"], "unknownVersionCount": item["unknownVersionCount"],
            "coverageComplete": item["vulnerabilityCoverageComplete"]})
    need(sorted(actual_images, key=lambda x: x["role"]) == sorted(proof["images"], key=lambda x: x["role"]),
         "reader_image_graph")
    check_deployment_inspection(release, proof, outputs["deploymentInspection"])

def summary(release):
    return {"source": SOURCE, "head": HEAD, "tree": TREE, "pr": 115,
            "manifest": MANIFEST, "proof": release["proof"], "tools": release["tools"], "selection": release["selection"],
            "sourceArtifactsQualified": True, "independentlyVerifiedArchiveCount": 12,
            "primaryToolFiles": 75, "uniqueToolFiles": 158, **{key: False for key in FALSE}}

def check_summary(value, release):
    expected = summary(release)
    exact(value, expected, "qualified_summary")
    check_scope(value)
    need(value == expected and value["sourceArtifactsQualified"] is True
         and all(type(value[key]) is int for key in ("pr", "independentlyVerifiedArchiveCount", "primaryToolFiles", "uniqueToolFiles")),
         "qualified_summary_values")

def check_output_scope(name, output):
    need(all(output[key] is False for key in OUTPUT_FALSE[name]), "reader_scope_" + name)

def verify(root, tasks, verdict):
    require_selection_ready()
    root = str(Path(root).resolve())
    for name, expected in CANONICAL_READERS.items():
        need(sha(read(root, "docs/qa/round13-2026-12-01/readers/" + name)) == expected, "canonical_reader_bytes")
    release = parse(read(root, MANIFEST))
    exact(release, ("contract", "status", "source", "head", "tree", "pr", "runs", "publisherUpstreams",
                    "published", "apiMetadata", "proof", "tools", "selection", *FALSE), "release")
    need(release["contract"] == "accesslobby.round16-qualified-packet.v1"
         and release["status"] == "SOURCE_AND_PUBLISHED_ARTIFACT_QUALIFIED_HOST_ACCEPTANCE_PENDING"
         and release["source"] == SOURCE and release["head"] == HEAD and release["tree"] == TREE
         and type(release["pr"]) is int and release["pr"] == 115, "release_identity")
    need(git(root, "rev-parse", SOURCE + "^{tree}").decode().strip() == TREE
         == git(root, "rev-parse", HEAD + "^{tree}").decode().strip(), "source_tree")
    check_scope(release)
    exact(release["runs"], RUNS, "release_runs")
    for row in release["runs"].values():
        exact(row, ("id", "attempt"), "run_selection")
        need(integer(row["id"]) and integer(row["attempt"]), "run_selection_values")
    need(bound_json(root, release["selection"]) == _SELECTION, "selection_file_binding")
    api = bound_json(root, release["apiMetadata"])
    proof = bound_json(root, release["proof"])
    inventory = bound_json(root, release["tools"])
    exact(proof, ("contract", "source", "head", "tree", "passed", "records", "readerOutputs",
                  "images", "wordpress", "publicationReport", "priorFailureRetained", *FALSE), "proof")
    need(proof["contract"] == "accesslobby.round16-main-publication-proof.v1"
         and proof["source"] == SOURCE and proof["head"] == HEAD and proof["tree"] == TREE
         and proof["passed"] is True and proof["priorFailureRetained"] is True, "proof_identity")
    check_scope(proof)
    check_runs(api, release)
    check_records(proof, api)
    check_images(release, proof)
    check_wordpress(root, proof)
    check_inventory(root, inventory)
    exact(proof["readerOutputs"], OUTPUT_CONTRACTS, "reader_outputs")
    outputs = {}
    for name, descriptor in proof["readerOutputs"].items():
        output = outputs[name] = bound_json(root, descriptor)
        check_output_scope(name, output)
        source = OLD if name == "wordpressPackage" else SOURCE
        need(OUTPUT_CONTRACTS[name] is not None and output["contract"] == OUTPUT_CONTRACTS[name]
             and output["source"] == source, "reader_output_identity")
        if name == "wordpressPackage":
            need(output["sourceFileBytesMatched"] is True and output["archiveLayoutSafe"] is True
                 and output["files"] == proof["wordpress"]["files"]
                 and output["packageSha256"] == proof["wordpress"]["packageSha256"], "wordpress_reader")
        else:
            need(output["passed"] is True, "reader_output_failed")
    need(outputs["localImageAudit"]["mode"] == "local" and outputs["publishedImageAudit"]["mode"] == "published"
         and outputs["nativeRecoveryAndConsole"]["archivesIndependentlyVerified"] is True
         and outputs["nativeRecoveryAndConsole"]["calibrationOnly"] is False, "reader_modes")
    publication_report = bound_json(root, proof["publicationReport"])
    check_output_links(release, proof, outputs, publication_report, api)
    wanted = summary(release)
    check_summary(tasks["current_disposition"]["latestRound16Qualified"], release)
    check_summary(verdict["latestRound16Qualified"], release)
    need(tasks["current_disposition"]["latestRound16Qualified"] == verdict["latestRound16Qualified"] == wanted,
         "mirrored_qualified_summary")
    need(verdict["verdict"] == "NO_GO_FOR_PRODUCTION_ACCEPTANCE"
         and verdict["rolloutHoldForCorrectiveSuccessor"] is True
         and all(verdict[key] is False for key in ("operationsReady", "stagingAccepted", "productionReady",
                  "productionPromoted", "liveChangesByCoordinator")), "retained_production_boundary")
    refused = negative_controls(root, release, proof, api, inventory, outputs, publication_report)
    return {"contract": "accesslobby.round16-qualified-packet-guard.v1", "passed": True,
            "source": SOURCE, "tree": TREE, "archiveCount": 12, "primaryToolFiles": 75,
            "uniqueToolFiles": 158, "newContradictionsRefused": refused,
            "historicalControlsModifiedByThisGuard": False, "hostAccepted": False, "productionReady": False}

def negative_controls(root, release, proof, api, inventory, outputs, publication_report):
    """Mutate semantic projections, not just a now-stale enclosing file hash."""
    cases = []
    def add(label, validate, original, mutate):
        changed = copy.deepcopy(original)
        mutate(changed)
        cases.append((label, validate, changed))
    records = lambda item: check_records(item, api)
    add("missing_archive", records, proof, lambda p: p["records"].pop())
    add("duplicate_artifact", records, proof, lambda p: p["records"][1].update(artifactId=p["records"][0]["artifactId"]))
    add("wrong_artifact_source", records, proof, lambda p: p["records"][0].update(source=OLD))
    add("wrong_zip_digest", records, proof, lambda p: p["records"][0].update(zipSha256="0" * 64))
    add("bool_zip_length", records, proof, lambda p: p["records"][0].update(zipBytes=True))
    add("wrong_producing_job", records, proof, lambda p: p["records"][0].update(jobId=1))
    add("wordpress_forged_f5", records, proof, lambda p: next(r for r in p["records"] if r["role"] == "wordpressInstallablePackage").update(source=SOURCE))
    add("missing_member", records, proof, lambda p: p["records"][0]["members"].pop("report.json"))
    add("bool_member_size", records, proof, lambda p: p["records"][0]["members"]["report.json"].update(bytes=False))
    add("negative_member_size", records, proof, lambda p: p["records"][0]["members"]["report.json"].update(bytes=-1))
    api_records = lambda item: check_records(proof, item)
    artifact_id = proof["records"][0]["artifactId"]
    job_id = proof["records"][0]["jobId"]
    add("expired_artifact", api_records, api, lambda p: next(r for r in p["artifacts"] if r["id"] == artifact_id).update(expired=True))
    add("wrong_artifact_name", api_records, api, lambda p: next(r for r in p["artifacts"] if r["id"] == artifact_id).update(name="wrong-artifact"))
    add("wrong_job_attempt", api_records, api, lambda p: next(r for r in p["jobs"] if r["id"] == job_id).update(run_attempt=999))
    add("bool_job_attempt", api_records, api, lambda p: next(r for r in p["jobs"] if r["id"] == job_id).update(run_attempt=True))
    run_api = lambda item: check_runs(item, release)
    add("wrong_main_source", run_api, api, lambda p: p["runs"]["ci"].update(head_sha=OLD))
    add("wrong_publisher_workflow", run_api, api, lambda p: p["runs"]["app"].update(path=".github/workflows/other.yml"))
    add("wrong_iam_upstream", lambda p: check_runs(api, p), release, lambda p: p["publisherUpstreams"]["iam"].update(id=1))
    add("wrong_original_app_attempt", lambda p: check_output_links(release, proof, outputs, p, api), publication_report,
        lambda p: p["publication"]["appPublisher"].update(attempt=999))
    add("wrong_reader_report_hash", lambda p: check_output_links(release, proof, p, publication_report, api), outputs,
        lambda p: p["localImageAudit"].update(reportSha256="0" * 64))
    for flag in FALSE:
        add("scope_" + flag, check_scope, release, lambda p, f=flag: p.update({f: True}))
    add("false_not_integer", check_scope, release, lambda p: p.update(hostRolloutAccepted=0))
    add("mirror_false_not_integer", lambda p: check_summary(p, release), summary(release), lambda p: p.update(hostRolloutAccepted=0))
    add("mirror_wrong_source", lambda p: check_summary(p, release), summary(release), lambda p: p.update(source=OLD))
    images = lambda item: check_images(release, item)
    add("missing_image", images, proof, lambda p: p["images"].pop())
    add("moving_image_tag", images, proof, lambda p: p["images"][0].update(publishedReference="ghcr.io/wb-devworld/accesslobby-api:main"))
    add("unknown_image_version", images, proof, lambda p: p["images"][0].update(unknownVersionCount=1))
    add("bool_finding_count", images, proof, lambda p: p["images"][0].update(highCriticalCount=False))
    add("coverage_missing", images, proof, lambda p: p["images"][0].update(coverageComplete=False))
    add("runtime_manifest_mismatch", images, proof, lambda p: p["images"][0].update(runtimeReference=p["images"][0]["runtimeReference"] + "0"))
    wp = lambda item: check_wordpress(root, item)
    add("wordpress_missing_component", wp, proof, lambda p: p["wordpress"]["componentTrees"].pop("apps/api"))
    add("wordpress_fewer_files", wp, proof, lambda p: p["wordpress"]["files"].pop())
    add("wordpress_changed_file", wp, proof, lambda p: p["wordpress"]["files"][0].update(sha256="0" * 64))
    tools = lambda item: check_inventory(root, item)
    add("tool_install_selected", tools, inventory, lambda p: p.update(operatorToolsSelectedForInstallation=True))
    add("tool_missing_file", tools, inventory, lambda p: p["allSourceEntries"].pop())
    add("tool_blob_changed", tools, inventory, lambda p: p["allSourceEntries"][0].update(gitBlobSha1="0" * 40))
    add("support_tree_incomplete", tools, inventory, lambda p: p["supportTrees"][0]["filePaths"].pop())
    for name in OUTPUT_FALSE:
        flag = OUTPUT_FALSE[name][0]
        add("reader_scope_" + name, lambda p, n=name: check_output_scope(n, p), outputs[name],
            lambda p, f=flag: p.update({f: True}))
    # These four additional controls exercise only an actual qualified index
    # graph. The original52 controls above retain their definitions and order.
    indexed = next((item for item in proof["images"] if item["manifest"]["kind"] == "single-runtime-platform-index"), None)
    if indexed is not None:
        role = indexed["role"]
        def index_change(positive, change):
            row = next(item for item in positive["components"] if item["role"] == role)
            row.update(imageIdModel="containerd-index-with-resolved-manifest",
                       observedImageId=indexed["publishedReference"].split("@", 1)[1],
                       observedManifestDigest=indexed["manifest"]["platformManifestDigest"],
                       observedManifestOs="linux", observedManifestArchitecture="amd64",
                       configDigestObservedAsImageId=False, platformDigestObservedAsImageId=False,
                       indexDigestObservedWithResolvedManifest=True)
            row.update(change)
        validate = lambda item: check_deployment_components(item, proof["images"], SOURCE, TREE)
        for label, change in (
            ("deployment_bare_index", {"observedManifestDigest": None, "observedManifestOs": None, "observedManifestArchitecture": None}),
            ("deployment_wrong_resolved_child", {"observedManifestDigest": "sha256:" + "0" * 64}),
            ("deployment_wrong_resolved_os", {"observedManifestOs": "windows"}),
            ("deployment_wrong_resolved_architecture", {"observedManifestArchitecture": "arm64"})):
            add(label, validate, outputs["deploymentInspection"]["positive"], lambda p, c=change: index_change(p, c))
    for label, validate, changed in cases:
        try:
            validate(changed)
        except (ValueError, KeyError, TypeError, IndexError):
            continue
        raise ValueError("round16_negative_control_accepted:" + label)
    return len(cases)
