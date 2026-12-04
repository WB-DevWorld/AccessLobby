#!/usr/bin/env python3
"""Offline verification of six retained public CI archives, never a host gate.

verify(repository_root, evidence_directory=None) returns the deterministic publication-verification receipt.
The exact source Git objects must be present; the checkout need not be that source.
This module does not contact GitHub, a registry, an IAM engine, or a live host.
"""
from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import subprocess
import zipfile

SOURCE = 'ebb70ac2826baac072d079d354ac571eeb3c90dd'
HEAD = '52fcabbfc9945dce58f28974f2991c82d2fc92ba'
TREE = '2b203863de042f50feb84f7e4276d10d2d38e8bc'
REPOSITORY = "WB-DevWorld/AccessLobby"
BASE = Path(".")
MANIFEST = Path("publication-manifest.json")
ROLES = ("api", "web", "iam", "iam-gateway", "reference-consumer")
# Independently downloaded current-source archive bytes and GitHub metadata on 4 December 2026; app attempt2, independent IAM attempt1.
# Tuple: artifact ID, byte count, SHA256, run, job.
ARCHIVES = {'published-audit': (15837754589, 13964, '5611f2999b62f1713a5ac664616e5461e3726f1b74fc08b85b666cc4e089a7b0', 47325299909, 145025174136), 'deployment-inspection': (15838014205, 1566, 'c75e376303b09d20ce3babb240c67a7eb765b1dd5f415bae941bbdd8aefc1ed1', 47325299909, 145025174136), 'iam-manifest': (15837321807, 664, '6988f7fa780cb6ff23de75cc5a011a2377a31c374cb6bcfdb809a50ecdfbdb6c', 47323321724, 145008051531), 'iam-source-build': (15837271762, 211257, 'd435d15da846f9024eac43ff0b1d2171fd86b9e82523c1a95eb369a5fbe8f581', 47323321724, 145008051531), 'iam-inputs': (15835361221, 13924, '7594c2b4051bf182bc8cef79a045ca2b809ce177314680d789048e4d0a0f2096', 47323321724, 145008051531), 'main-local-audit': (15834743416, 12643, '90a30f2911c7a144be45d8bef94a3f8c29c3b3fa2708a181abbe83b53ef76d62', 47322021558, 145003632038)}

JOB_GROUPS = {'main-jobs': (47322021558, {145003631942, 145003631434, 145003632038}), 'operator-jobs': (47322021360, {145003630672, 145003630817, 145003630418, 145003630851, 145003630738, 145003630941}), 'theme-jobs': (47322021484, {145003630814}), 'app-jobs': (47325299909, {145025174136, 145024250583}), 'iam-jobs': (47323321724, {145008051531})}
FALSE_GATES = (
    "applicationReleaseSelected", "operatorToolsSelectedForInstallation", "iamImageSelected",
    "sourceSelectionMade", "hostInstallationAccepted", "stagingAccepted", "operationsReady",
    "productionReady", "productionPromoted", "liveChanges", "productionPreflightPassed",
    "allNativeArchivesIndependentlyAccepted",
)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def git(root, *args):
    return subprocess.check_output(["git", "-C", str(root), *args], stderr=subprocess.PIPE)


def source_bytes(root, path):
    return git(root, "show", f"{SOURCE}:{path}")


def descriptor_bytes(root, descriptor, *, path_key="path", size_key="bytes", hash_key="sha256"):
    path = Path(descriptor[path_key])
    require(not path.is_absolute() and ".." not in path.parts, "unsafe evidence path")
    require(path.is_relative_to(BASE), f"evidence outside owned publication directory: {path}")
    data = (root / path).read_bytes()
    if size_key in descriptor:
        require(type(descriptor[size_key]) is int and len(data) == descriptor[size_key], f"byte count: {path}")
    require(sha(data) == descriptor[hash_key], f"SHA256: {path}")
    return data


def keyed(items, field, expected):
    require(len(items) == len(expected), f"{field} item count")
    result = {item[field]: item for item in items}
    require(len(result) == len(items) and set(result) == set(expected), f"unique complete {field} set")
    return result


def false_fields(value, names, context):
    for name in names:
        require(value.get(name) is False, f"{context}.{name} must remain false")


def true_fields(value, names, context):
    for name in names:
        require(value.get(name) is True, f"{context}.{name} must be true")


def verify(repository: Path, evidence: Path | None = None, *, check_receipt=True) -> dict:
    repository = Path(repository).resolve()
    root = Path(evidence or Path(__file__).parent).resolve()
    manifest = json.loads((root / MANIFEST).read_bytes())
    require(manifest["contract"] == "accesslobby.round20-published-image-qualification.v1", "manifest contract")
    require((manifest["source"], manifest["sourceHead"], manifest["sourceTree"]) == (SOURCE, HEAD, TREE), "manifest source identity")
    require(manifest["repository"] == REPOSITORY, "manifest repository")
    require(manifest["status"] == "SOURCE_AND_PUBLISHED_IMAGES_QUALIFIED_HOST_SELECTION_PENDING", "qualification scope")
    require(manifest["sourceAndArtifactQualified"] is True, "source/artifact gate")
    require(manifest["appPublisherAttempt"] == 2 and manifest["iamPublisherAttempt"] == 1, "declared publisher attempts")
    require(manifest["firstAppAttemptFailed"] is True and manifest["firstAppFailureCauseEstablished"] is False, "original failure remains unresolved history")
    require(manifest["boundedAdditionalPublisherAttemptsUsed"] == 1 and manifest["furtherAutomaticRepeatAuthorized"] is False, "single bounded repeat exhausted")
    repeat = json.loads(descriptor_bytes(root, manifest["boundedRepeatRequest"]))
    require(repeat["contract"] == "accesslobby.round20-bounded-publication-repeat.v1" and repeat["source"] == SOURCE and repeat["run"] == 47325299909, "bounded repeat exact source/run")
    require(repeat["maxAdditionalPublisherAttempts"] == 1 and repeat["requestedJobAndDependents"] is True and repeat["codeOrGuardsChanged"] is False and repeat["originalCauseEstablished"] is False and repeat["realMonitoringSendAuthorized"] is False, "bounded repeat preserves source/cause and no monitoring authority")
    false_fields(manifest, FALSE_GATES, "manifest")
    require(git(repository, "rev-parse", f"{SOURCE}^{{tree}}").decode().strip() == TREE, "main source tree")
    require(git(repository, "rev-parse", f"{HEAD}^{{tree}}").decode().strip() == TREE, "reviewed head tree")
    require(len(manifest["limits"]) == 4 and all(manifest["limits"]), "explicit acceptance limits")

    metadata = json.loads(descriptor_bytes(root, manifest["metadata"]))
    queries = manifest["observation"]["sourceFilteredQueries"]
    require(queries == [{"commit": SOURCE, "event": "push", "responseKey": "main-runs"}, {"commit": SOURCE, "event": "workflow_run", "responseKey": "publisher-runs"}], "source-filtered query context")
    # The connector returns source-filtered run summaries, without repeating head_sha.
    # Query context is retained separately; artifact records repeat the actual head_sha.
    for key, expected in [("main-runs", {47322021558, 47322021360, 47322021484}), ("publisher-runs", {47325299909, 47323321724})]:
        runs = metadata[key]["workflow_runs"]
        require({r["id"] for r in runs} == expected and len(runs) == len(expected), f"source-filtered {key}")
        require(all(r["status"] == "completed" and r["conclusion"] == "success" for r in runs), f"completed successful {key}")
    for key, (run, ids) in JOB_GROUPS.items():
        jobs = metadata[key]["jobs"]
        require({j["id"] for j in jobs} == ids and len(jobs) == len(ids), f"complete jobs {key}")
        require(all(j["run_id"] == run and j["status"] == "completed" and j["conclusion"] == "success" for j in jobs), f"job success/run link {key}")
        require(all(s["conclusion"] in ("success", "skipped") for j in jobs for s in j["steps"]), f"no failed job steps {key}")

    artifact_metadata = {a["id"]: a for k in ("app-artifacts", "iam-artifacts") for a in metadata[k]["artifacts"]}
    artifact_metadata[metadata["main-local-audit-artifact"]["id"]] = metadata["main-local-audit-artifact"]
    descriptors = keyed(manifest["archives"], "key", ARCHIVES)
    archives = {}
    inventories = {}
    for key, expected in ARCHIVES.items():
        d = descriptors[key]
        actual = (d["id"], d["archiveBytes"], d["archiveSha256"], d["run"], d["job"])
        require(actual == expected and d["source"] == SOURCE, f"fixed downloaded archive identity: {key}")
        archive_bytes = descriptor_bytes(root, d, path_key="archivePath", size_key="archiveBytes", hash_key="archiveSha256")
        a = artifact_metadata[d["id"]]
        require((a["size_in_bytes"], a["digest"], a["name"]) == (d["archiveBytes"], "sha256:" + d["archiveSha256"], d["name"]), f"GitHub archive metadata: {key}")
        require(a["workflow_run"]["id"] == d["run"] and a["workflow_run"]["head_sha"] == SOURCE and a["workflow_run"]["head_branch"] == "main", f"artifact exact source/run: {key}")
        require(any(j["id"] == d["job"] and j["run_id"] == d["run"] for group in JOB_GROUPS for j in metadata[group]["jobs"]), f"artifact declared job exists: {key}")
        import io
        with zipfile.ZipFile(io.BytesIO(archive_bytes)) as z:
            require(len(z.namelist()) == len(set(z.namelist())), f"duplicate ZIP members: {key}")
            require(set(z.namelist()) == {m["name"] for m in d["members"]}, f"complete ZIP inventory: {key}")
            archives[key] = {name: z.read(name) for name in z.namelist()}
        for m in d["members"]:
            data = archives[key][m["name"]]
            require(len(data) == m["bytes"] and sha(data) == m["sha256"], f"archive member: {key}/{m['name']}")
            if "originalPath" in m:
                raw = descriptor_bytes(root, {"path": m["originalPath"], "bytes": m["bytes"], "sha256": m["sha256"]})
                require(raw == data, f"exact original member: {key}/{m['name']}")
        inventories[key] = {"artifactId": d["id"], "archiveSha256": d["archiveSha256"], "memberCount": len(d["members"]), "membersVerified": True}

    published = json.loads(archives["published-audit"]["report.json"])
    local = json.loads(archives["main-local-audit"]["report.json"])
    require(published["contract"] == "accesslobby.published-container-image-audit.v1" and local["contract"] == "accesslobby.container-image-audit.v1", "audit contracts")
    for report in (published, local):
        require(report["sourceCommit"] == SOURCE and report["failures"] == [], "audit source/failures")
        true_fields(report, ("passed", "vulnerabilityCoverageComplete", "rawTemporaryDataRemoved"), "audit")
    true_fields(published, ("ownedImagesRemoved",), "published audit")
    for observed in (published, local):
        started, completed = datetime.fromisoformat(observed["startedAt"]), datetime.fromisoformat(observed["completedAt"])
        require(started <= completed, "audit observed interval")
        for db_name, schema in (("JavaDB", 1), ("VulnerabilityDB", 2)):
            database = observed["databases"][db_name]
            require(database["schema"] == schema and re.fullmatch(r"[0-9a-f]{64}", database["sha256"]), "audit database schema/digest")
            require(datetime.fromisoformat(database["updatedAt"]) <= datetime.fromisoformat(database["downloadedAt"]) <= completed < datetime.fromisoformat(database["nextUpdate"]), "fresh database independently at each audit completion")
    false_fields(published, ("liveIamSelected", "promotionAuthorized"), "published audit")
    require(published["inputSha256"] == local["inputSha256"] == manifest["sourceInputsSha256"] and len(published["inputSha256"]) == 16, "sixteen shared source hashes")
    for path, digest in published["inputSha256"].items():
        require(sha(source_bytes(repository, path)) == digest, f"exact Git source input: {path}")
    require(published["scanner"] == local["scanner"] and published["scanner"]["sourceModified"] is False, "same unmodified scanner")
    for database in ("JavaDB", "VulnerabilityDB"):
        for field in ("schema", "sha256", "updatedAt"):
            require(published["databases"][database][field] == local["databases"][database][field], f"same database {database}/{field}")

    mapping = keyed(published["publishedImageMapping"], "role", ROLES)
    images = keyed(published["images"], "role", ROLES)
    local_images = keyed(local["images"], "role", ROLES)
    require(manifest["imageIdentities"] == published["publishedImageMapping"], "manifest exact five identity graphs")
    published_refs = {role: mapping[role]["publishedReference"] for role in ROLES}
    require(manifest["published"] == published_refs, "manifest exact five published references")
    summaries = {}
    for role in ROLES:
        m = mapping[role]
        im = images[role]
        runtime = im["runtime"]
        prefix = "ghcr.io/wb-devworld/accesslobby-" + role + "@"
        require(m["publishedReference"].startswith(prefix) and re.fullmatch(r"sha256:[0-9a-f]{64}", m["publishedReference"][len(prefix):]), f"immutable role reference {role}")
        graph = m["manifest"]
        require(graph["kind"] == "single-runtime-platform-index" and graph["platform"] == "linux/amd64" and graph["attestationDescriptors"] == 1, f"single runtime platform {role}")
        for digest in (graph["platformManifestDigest"], graph["configDigest"]):
            require(re.fullmatch(r"sha256:[0-9a-f]{64}", digest), f"full child/config digest {role}")
        require(m["imageIdModel"] == "containerd-manifest-digest" and m["imageId"] == graph["platformManifestDigest"] == im["imageId"] == runtime["imageId"], f"runtime child identity {role}")
        require(m["runtimeReference"] == prefix + graph["platformManifestDigest"], f"child reference {role}")
        require(runtime["network"] == "none" and runtime["readOnly"] is True, f"inert runtime probe {role}")
        require(im["results"] == local_images[role]["results"], f"same local/published package and vulnerability evidence {role}")
        counts = Counter(v["severity"] for result in im["results"] for v in result["vulnerabilities"])
        require(im["highCriticalCount"] == counts["HIGH"] + counts["CRITICAL"] == 0, f"zero high/critical {role}")
        unknown = sum(result["unknownVersionPackageCount"] for result in im["results"])
        require(im["unknownVersionCount"] == unknown == 0 and im["vulnerabilityCoverageComplete"] is True, f"complete known-version coverage {role}")
        require(all(p.get("version") not in (None, "", "unknown", "UNKNOWN") for result in im["results"] for p in result["packages"]), f"all inventoried versions {role}")
        for cls, field in [("os-pkgs", "osPackageCount"), ("lang-pkgs", "languagePackageCount")]:
            require(sum(len(r["packages"]) for r in im["results"] if r["class"] == cls) == im[field], f"coverage package count {role}/{cls}")
        require(im["osPackageCount"] > 0 and im["databases"] == published["databases"], f"OS and DB coverage {role}")
        if role in ("api", "web", "reference-consumer"):
            require((runtime["name"], runtime["version"]) == ("node", "24.22.3"), f"node runtime {role}")
        elif role == "iam-gateway":
            require((runtime["name"], runtime["version"]) == ("nginx", "1.31.10"), "gateway runtime")
        else:
            require((runtime["name"], runtime["version"], runtime["vendor"]) == ("java", "21.0.13.1+2-LTS", "Eclipse Adoptium"), "IAM separate JVM version")
            proof = runtime["archiveRuntimeProof"]
            true_fields(proof, ("passed", "rsaAesHmacRoundTrip", "tls12And13Available", "distrustedRootsAbsent"), "IAM JVM core proof")
            require(proof["contract"] == "accesslobby.owned-jre-core.v1" and proof["defaultCaCount"] == 117, "IAM core proof scope")
        summaries[role] = {"osPackages": im["osPackageCount"], "languagePackages": im["languagePackageCount"], "unknownVersions": unknown, "highCritical": 0, "lowerFindings": dict(sorted(counts.items())), "runtime": runtime["version"]}

    inspection = json.loads(archives["deployment-inspection"]["report.json"])
    require(inspection["contract"] == "accesslobby.deployment-inspection-ci.v1" and (inspection["source"], inspection["tree"]) == (SOURCE, TREE), "inspection source/contract")
    controls = ("passed", "positiveComparisonPassed", "durableDriftRefused", "runtimeIdentityDriftRefused", "wrongPlatformManifestRefused", "wrongRolePublicationRefused", "preservedScopeRemainsUnqualified")
    true_fields(inspection, controls, "inspection")
    false_fields(inspection, ("applicationProgramBehaviorVerified", "configBytesReadBack", "durableStateReadbackAccepted", "hostRolloutAccepted", "liveChanges", "productionReady"), "inspection")
    cleanup = inspection["cleanup"]
    require(cleanup == {"containersRemoved": 5, "newImageReferencesRemoved": 5, "passed": True, "privateInputsCleanupFailed": False, "privateInputsRemoved": True}, "all five owned fixtures/references and private inputs cleaned")
    positive = inspection["positive"]
    require(positive["contract"] == "accesslobby.deployment-inspection.v1" and (positive["candidateSource"], positive["candidateTree"]) == (SOURCE, TREE), "inspection positive candidate")
    true_fields(positive, ("passed", "readOnly"), "positive inspection")
    require(positive["failures"] == [], "positive inspection no failures")
    false_fields(positive, ("configBytesReadBack", "deploymentAccepted", "durableStateReadbackAccepted", "hostRolloutAccepted", "liveChanges", "observationsAtomic", "productionReady", "releaseProvenanceIndependentlyVerified", "sourceSelectionMade"), "positive inspection")
    components = keyed(positive["components"], "role", ROLES)
    for role, c in components.items():
        m = mapping[role]
        true_fields(c, ("passed", "candidateRuntimeIdentityMatched", "indexDigestObservedWithResolvedManifest", "qualifiedManifestConfigBindingSupplied"), "inspection " + role)
        require(c["failures"] == [] and c["selection"] == "candidate", "inspection candidate only")
        require(c["expectedReference"] == c["observedReference"] == m["publishedReference"], f"inspection index/reference join {role}")
        require(c["observedImageId"] == m["publishedReference"].split("@", 1)[1] and c["observedManifestDigest"] == m["manifest"]["platformManifestDigest"], f"inspection index/child join {role}")
        require((c["observedManifestOs"], c["observedManifestArchitecture"]) == ("linux", "amd64"), "inspection platform")
        require(c["imageIdModel"] == "containerd-index-with-resolved-manifest", "inspection index identity model")
        require(c["observedSource"] == (SOURCE if role in ("api", "web") else None), "source label observation remains scoped")
        false_fields(c, ("configDigestObservedAsImageId", "platformDigestObservedAsImageId", "preservedPinMatched", "preservedRegistryDigestPinned", "preservedRuntimeIdentityVerified"), "inspection " + role)

    iam = json.loads(archives["iam-manifest"]["iam-publication.json"])
    require(iam["contract"] == "accesslobby.iam-publication.v1" and (iam["sourceSha"], iam["sourceTree"]) == (SOURCE, TREE) and iam["repository"] == REPOSITORY, "IAM manifest exact source")
    require(iam["image"]["role"] == "iam" and iam["image"]["repository"] + "@" + iam["image"]["digest"] == published_refs["iam"], "separate IAM publication digest")
    require(iam["dockerfileSha256"] == sha(source_bytes(repository, "infra/keycloak/Dockerfile")), "IAM manifest Dockerfile source")
    require(iam["publisherWorkflowSha256"] == sha(source_bytes(repository, ".github/workflows/publish-iam.yml")), "IAM publisher workflow source")
    false_fields(iam, ("liveIamSelected",), "IAM manifest")
    require(iam["publisher"] == {"attempt": 1, "job": "iam-image", "runId": 47323321724, "workflowPath": ".github/workflows/publish-iam.yml"}, "IAM separate publisher identity")
    require(iam["upstream"] == {"attempt": 1, "branch": "main", "event": "push", "runId": 47322021484, "workflow": "Keycloak theme"}, "IAM theme predecessor")
    publication = published["publication"]
    require(publication["sourceSha"] == SOURCE and publication["repository"] == REPOSITORY, "published audit source")
    require(publication["appPublisher"]["attempt"] == 2 and publication["iamPublisher"]["attempt"] == 1 and publication["upstreamCI"]["attempt"] == 1, "fresh app attempt2 and independent same-source IAM/CI attempt1")
    require(publication["appPublisher"]["runId"] == 47325299909 and publication["appPublisher"]["imagesJobId"] == 145024250583 and publication["appPublisher"]["sourceSha"] == SOURCE, "app publisher identity")
    require(publication["upstreamCI"]["runId"] == 47322021558 and publication["upstreamCI"]["sourceSha"] == SOURCE, "app CI predecessor")
    ip = publication["iamPublisher"]
    require(ip["runId"] == 47323321724 and ip["jobId"] == 145008051531 and ip["sourceSha"] == SOURCE and ip["upstreamThemeRunId"] == 47322021484, "published audit separate IAM predecessor")
    require(ip["artifactId"] == ARCHIVES["iam-manifest"][0] and ip["artifactArchiveDigest"] == "sha256:" + ARCHIVES["iam-manifest"][2] and ip["manifestSha256"] == sha(archives["iam-manifest"]["iam-publication.json"]), "IAM manifest member/archive binding")
    require(ip["rootSeparatePublisherReviewRequired"] is True and ip["liveIamSelected"] is False, "IAM separate-review/live-scope controls")

    proof_members = archives["iam-source-build"]
    provenance = json.loads(proof_members["provenance.json"])
    require(provenance["_type"] == "https://in-toto.io/Statement/v1" and provenance["predicateType"] == "https://slsa.dev/provenance/v1", "source build provenance types")
    subjects = keyed(provenance["subject"], "name", set(proof_members) - {"provenance.json"})
    require(len(subjects) == 20, "twenty source proof subjects")
    for name, subject in subjects.items():
        require(subject["digest"] == {"sha256": sha(proof_members[name])}, f"source proof subject bytes {name}")
    build = provenance["predicate"]["buildDefinition"]
    external = build["externalParameters"]["request"]
    args = external["root"]["request"]["args"]
    require(args["vcs:revision"] == SOURCE and args["vcs:source"] == "https://github.com/" + REPOSITORY, "source build VCS identity")
    for values in (args, external["args"]):
        require(values["context:source_build_inputs"] == "local:source_build_inputs" and values["target"] == "keycloak_source_proof", "source proof named context/target")
    internal = build["internalParameters"]
    require(internal["github_run_id"] == "47323321724" and internal["github_run_attempt"] == "1" and internal["github_job"] == "iam-image" and internal["github_workflow_sha"] == SOURCE and internal["github_repository"] == REPOSITORY, "source proof actual publisher context")
    pins = json.loads(source_bytes(repository, "infra/keycloak/source-build/pins.json"))
    inputs = json.loads(archives["iam-inputs"]["accesslobby-iam-source-input-manifest.json"])
    require(inputs["contract"] == "accesslobby.keycloak-builder-inputs.v2" and inputs["actualBuildAccepted"] is False, "input report remains acquisition-only")
    require(inputs["builderImage"] == pins["builder"]["image"], "builder image pinned")
    files = keyed(inputs["files"], "name", {f["name"] for f in inputs["files"]})
    require(len(files) == 125 and all(type(f["bytes"]) is int and f["bytes"] > 0 and re.fullmatch(r"[0-9a-f]{64}", f["sha256"]) for f in files.values()), "125 unique public input metadata descriptors")
    for key, path in [("builderDriverSha256", "infra/keycloak/source-build/BuildSource.java"), ("builderBoundaryChecksSha256", "infra/keycloak/source-build/BuildSourceBoundaryChecks.java"), ("sourceBuildPinsSha256", "infra/keycloak/source-build/pins.json")]:
        require(inputs[key] == sha(source_bytes(repository, path)), f"builder metadata Git source hash {path}")
    builder_digest = pins["builder"]["image"].split("@sha256:")[1]
    require(any(d["digest"] == {"sha256": builder_digest} for d in build["resolvedDependencies"]), "provenance resolved builder digest")
    steps = internal["buildConfig"]["llbDefinition"]
    named_sources = [st["op"]["Op"]["source"] for st in steps if st["op"]["Op"].get("source", {}).get("identifier") == "local://source_build_inputs"]
    context_names = {n for s in named_sources for n in json.loads(s["attrs"]["local.followpaths"])}
    expected_names = {"builder-debs/libicu78_78.2-2ubuntu1_amd64.deb", "build-inputs.properties", "dependency-management.xml", "extensions.cold.xml", pins["source"]["filename"], pins["mavenArchive"]["filename"]}
    require(context_names == expected_names and context_names <= files.keys(), "source proof named input context membership")
    commands = "\n".join(" ".join(st["op"]["Op"]["exec"]["meta"]["args"]) for st in steps if "exec" in st["op"]["Op"])
    require(inputs["builderDriverSha256"] in commands and inputs["builderBoundaryChecksSha256"] in commands and "BuildSourceBoundaryChecks" in commands and "java /build/BuildSource.java /build/inputs/build-inputs.properties /build/work" in commands, "executed source driver/hash/boundary checks")
    package_report = inputs["packageAcquisition"]
    acquired = package_report["inputs"]
    require((package_report["runtimeCount"], package_report["builderCount"], len(acquired), package_report["totalBytes"]) == (117, 1, 118, sum(p["bytes"] for p in acquired)), "package acquisition metadata counts/bytes")
    false_fields(package_report, ("tlsVerificationDisabled", "redirectsAllowed", "originalBuildFailureCauseEstablished"), "package acquisition")
    for item in acquired:
        name = ("runtime-debs/" if item["role"] == "runtime" else "builder-debs/") + item["filename"]
        require(name in files and files[name]["sha256"] == item["sha256"] and files[name]["bytes"] == item["bytes"], "package metadata/file descriptor join")

    properties = dict(line.split("=", 1) for line in proof_members["source-build.properties"].decode().splitlines() if line and not line.startswith("#"))
    require(properties["contract"] == "accesslobby.keycloak-owned-source-build.v1", "source properties contract")
    require(pins["upstreamVersion"] == "26.8.2" and properties["derivativeVersion"] == pins["derivativeVersion"] == "26.8.2-accesslobby.guava1", "separate IAM source version")
    for prop, expected in {
        "upstreamCommit": pins["source"]["commit"], "sourceArchiveSha256": pins["source"]["sha256"],
        "baselinePomSha256": pins["source"]["rootPomSha256"], "patchedPomSha256": pins["source"]["patchedRootPomSha256"],
        "upstreamRuntimePomSha256": pins["source"]["runtimePomSha256"], "guavaSha256": pins["runtimeDependencies"][0]["sha256"],
        "managedTestFailureaccessSha256": pins["managedTestDependencies"][0]["sha256"], "mavenArchiveSha256": pins["mavenArchive"]["sha256"],
        "extensions.upstream.sha256": pins["coldBuild"]["upstreamExtensionsSha256"], "extensions.cold.sha256": pins["coldBuild"]["coldExtensionsSha256"],
    }.items():
        require(properties[prop] == expected, f"source properties pinned value {prop}")
    require(files[pins["source"]["filename"]]["sha256"] == properties["sourceArchiveSha256"] and files[pins["mavenArchive"]["filename"]]["sha256"] == properties["mavenArchiveSha256"], "source/Maven input metadata pins")
    require(sha(proof_members["upstream-root-pom.xml"]) == properties["baselinePomSha256"] and sha(proof_members["upstream-extensions.xml"]) == properties["extensions.upstream.sha256"], "original POM/extension bytes")
    exits = {key: value for key, value in properties.items() if key.endswith(".exit")}
    require(len(exits) == 9 and set(exits.values()) == {"0"}, "nine successful source-build commands")
    for key in exits:
        stem = key.removesuffix(".exit")
        require(sha(proof_members[stem + ".log"]) == properties[stem + ".logSha256"], f"source command log bytes {stem}")
    for variant in ("baseline", "patched"):
        for module in ("deployment", "runtime"):
            for label, filename in [("dependencyTreeSha256", f"{variant}-{module}-dependencies.txt"), ("effectivePomSha256", f"{variant}-{module}-effective-pom.xml")]:
                require(properties[f"{variant}.{module}.{label}"] == sha(proof_members[filename]), f"source dependency proof bytes {filename}")
    require("org.keycloak:keycloak-quarkus-server:jar:26.8.2" in proof_members["patched-runtime-dependencies.txt"].decode(), "26.8.2 runtime dependency tree")
    require("com.google.guava:guava:jar:33.7.2-jre:compile" in proof_members["patched-runtime-dependencies.txt"].decode(), "patched runtime Guava")
    require("com.google.guava:failureaccess:jar:1.0.3:test" in proof_members["patched-deployment-dependencies.txt"].decode(), "managed deployment test-only failureaccess")
    require(properties["managedTestFailureaccessScope"] == "test@quarkus/deployment" and properties["packagedFailureaccessCount"] == "0", "test-only dependency not packaged report")
    require(properties["phase"] == "distribution_built_and_packaged_dependencies_verified_runtime_unaccepted" and properties["runtimeAccepted"] == properties["vulnerabilityScanAccepted"] == "false", "source build acceptance scope remains limited")
    require(re.fullmatch(r"[0-9a-f]{64}", properties["distributionSha256"]), "reported distribution digest")
    require(manifest["iam"]["upstreamVersion"] == pins["upstreamVersion"] and manifest["iam"]["derivativeVersion"] == properties["derivativeVersion"], "manifest IAM version")
    false_fields(manifest["iam"], ("engineRuntimeAcceptedByThisReader", "installedCompatibilityAccepted"), "manifest IAM")
    require(manifest["iam"]["backupAndIsolatedRestoreBeforeTransitionRequired"] is True, "IAM transition recovery prerequisite")

    result = {
        "contract": "accesslobby.round20-publication-verification.v1", "passed": True,
        "mainQualified": True, "publishedImagesQualified": True, "ownedPublishedInspectionQualified": True,
        "appPublisherAttempt": 2, "iamPublisherAttempt": 1, "boundedAdditionalAttemptsUsed": 1, "firstFailedAttemptCauseEstablished": False,
        "source": SOURCE, "sourceHead": HEAD, "sourceTree": TREE,
        "published": published_refs, "imageIdentities": published["publishedImageMapping"],
        "sourceInputsSha256": published["inputSha256"],
        "checks": {
            "sourceTreeAndReviewedHead": {"passed": True},
            "sourceFilteredMainJobs": {"passed": True, "count": 10, "archiveContentAcceptance": False},
            "publisherJobs": {"passed": True, "count": 3},
            "downloadedArchives": {"passed": True, "count": 6, "items": inventories},
            "sourceInputs": {"passed": True, "count": 16, "checkedAgainstGitObject": SOURCE},
            "publishedImageCoverage": {"passed": True, "roles": summaries, "scanner": published["scanner"], "databases": published["databases"]},
            "ownedInspection": {"passed": True, "scope": inspection["scope"], "controls": {key: inspection[key] for key in controls}, "cleanup": cleanup, "sourceLabelsObservedOnly": ["api", "web"], "applicationProgramBehaviorVerified": False, "hostRolloutAccepted": False, "productionReady": False},
            "separateIamManifest": {"passed": True, "run": 47323321724, "upstreamThemeRun": 47322021484, "manifestSha256": sha(archives["iam-manifest"]["iam-publication.json"]), "liveIamSelected": False},
            "iamSourceBuild": {"passed": True, "provenanceSubjectsVerified": 20, "successfulCommands": 9, "namedContextInputs": sorted(context_names), "inputMetadataDescriptors": 125, "packageMetadataDescriptors": 118, "binaryInputsReacquired": False, "upstreamVersion": pins["upstreamVersion"], "derivativeVersion": properties["derivativeVersion"], "upstreamCommit": properties["upstreamCommit"], "reportedDistributionSha256": properties["distributionSha256"], "runtimeAccepted": False},
        },
        "scope": manifest["scope"], "limits": manifest["limits"],
        **{key: False for key in FALSE_GATES},
    }
    if check_receipt:
        descriptor_bytes(root, manifest["verifier"])
        receipt = json.loads(descriptor_bytes(root, manifest["verification"]))
        require(receipt == result, "deterministic receipt equals current independent checks")
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--evidence", type=Path, default=Path(__file__).resolve().parent)
    options = parser.parse_args()
    receipt = verify(options.root, options.evidence)
    print(json.dumps({"passed": receipt["passed"], "source": receipt["source"], "checks": len(receipt["checks"]), "hostInstallationAccepted": receipt["hostInstallationAccepted"], "productionReady": receipt["productionReady"]}, indent=2))
