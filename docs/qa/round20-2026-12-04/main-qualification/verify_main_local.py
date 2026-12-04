#!/usr/bin/env python3
"""Read-only actual-main qualification; requires final original metadata and audit.

This checks hosted actual-main status plus exact local-image evidence. It accepts no
published image, installation, live host, full unseen native archive or production.
"""
from collections import Counter
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import zipfile

SOURCE = 'ebb70ac2826baac072d079d354ac571eeb3c90dd'
PR = SOURCE
HEAD = '52fcabbfc9945dce58f28974f2991c82d2fc92ba'
TREE = '2b203863de042f50feb84f7e4276d10d2d38e8bc'
BASE = '2ef8d757799d0f64acb7ce8b6209649fc17104ce'
PREVIOUS = 'b20afa7c47212dd8e99328963b3a560eaeaec79b'
ROLES = {"api", "web", "iam", "iam-gateway", "reference-consumer"}
INPUTS = {
    "apps/api/Dockerfile", "apps/api/package.json", "apps/web/Dockerfile", "apps/web/package.json",
    "examples/reference-consumer/Dockerfile", "examples/reference-consumer/package.json",
    "infra/iam-gateway/Dockerfile", "infra/keycloak/Dockerfile",
    "infra/keycloak/runtime/RuntimeFence.java", "infra/keycloak/runtime/packages.lock.json",
    "infra/keycloak/runtime/runtime-inputs.json", "infra/keycloak/source-build/BuildSource.java",
    "infra/keycloak/source-build/pins.json", "infra/scripts/container_image_audit.py",
    "infra/scripts/iam_archive_runtime.py", "pnpm-lock.yaml",
}
JOBS = {'final-main-ci-jobs.json': (47322021558, {145003631942, 145003631434, 145003632038}), 'final-main-operator-jobs.json': (47322021360, {145003630672, 145003630817, 145003630418, 145003630851, 145003630738, 145003630941}), 'final-main-theme-jobs.json': (47322021484, {145003630814})}


def require(test, message):
    if not test:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def verify(repository, evidence=None):
    repository = Path(repository).resolve()
    evidence = Path(evidence or Path(__file__).parent).resolve()
    hashes = {}

    def read(name):
        data = (evidence / name).read_bytes()
        hashes[name] = sha(data)
        return data

    def document(name):
        return json.loads(read(name))

    def git(*args):
        return subprocess.check_output(["git", "-C", str(repository), *args], stderr=subprocess.PIPE).decode().strip()

    require(git("show", "-s", "--format=%P", HEAD).split() == [PREVIOUS], "reviewed head direct parent")
    require(git("show", "-s", "--format=%P", SOURCE).split() == [BASE, HEAD], "actual-main parents")
    require(git("rev-parse", SOURCE + "^{tree}") == git("rev-parse", HEAD + "^{tree}") == TREE, "exact actual-main/reviewed-head tree")
    require(git("show", "-s", "--format=%P", PREVIOUS).split() == [BASE], "preserved failed-source direct parent")
    require(git("rev-parse", SOURCE + ":integrations/wordpress") == git("rev-parse", BASE + ":integrations/wordpress"), "WordPress complete source tree unchanged")
    require(git("rev-parse", SOURCE + ":.github/workflows/wordpress.yml") == git("rev-parse", BASE + ":.github/workflows/wordpress.yml"), "WordPress workflow bytes unchanged")
    runs = document("final-main-runs.json")["workflow_runs"]
    require({r["id"] for r in runs} == {r for r, _ in JOBS.values()} and len(runs) == 3, "three source-filtered head runs")
    require(all(r["status"] == "completed" and r["conclusion"] == "success" for r in runs), "all head runs complete success")
    jobs = []
    for name, (run, ids) in JOBS.items():
        group = document(name)["jobs"]
        require({j["id"] for j in group} == ids and len(group) == len(ids), "complete job IDs " + name)
        require(all(j["run_id"] == run and j["status"] == "completed" and j["conclusion"] == "success" for j in group), "successful jobs " + name)
        require(all(s["conclusion"] in ("success", "skipped") for j in group for s in j["steps"]), "no failed steps " + name)
        jobs.extend(group)
    require(len(jobs) == 10, "ten complete applicable actual-main jobs")
    verify_job = next(j for j in jobs if j["id"] == 145003632038)
    audit_step = next(s for s in verify_job["steps"] if s["name"] == "Audit immutable local images, coverage, DB freshness and actual runtimes")
    require(audit_step["conclusion"] == "success", "actual image audit step ran successfully")

    artifacts = document("main-local-audit-metadata.json")["artifacts"]
    require(len(artifacts) == 1, "one exact audit artifact")
    artifact = artifacts[0]
    require(artifact["name"] == "accesslobby-container-image-audit" and artifact["workflow_run"]["id"] == 47322021558 and artifact["workflow_run"]["head_sha"] == SOURCE, "artifact run/head binding")
    archive = read("archives/main-local-image-audit.zip")
    require(len(archive) == artifact["size_in_bytes"] and "sha256:" + sha(archive) == artifact["digest"], "exact archive byte length and SHA256")
    import io
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        require(z.namelist() == ["report.json"], "exact original audit member")
        member = z.read("report.json")
    require(member == read("originals/main-local-image-audit-report.json"), "original report is exact ZIP member")
    report = json.loads(member)
    require(report["contract"] == "accesslobby.container-image-audit.v1" and report["sourceCommit"] == PR, "actual audit source is exact main")
    require(report["passed"] is True and report["vulnerabilityCoverageComplete"] is True and report["rawTemporaryDataRemoved"] is True and report["failures"] == [], "complete successful audit and cleanup")
    inputs = report["inputSha256"]
    require(set(inputs) == INPUTS, "sixteen exact source inputs")
    for path, digest in inputs.items():
        blob = subprocess.check_output(["git", "-C", str(repository), "show", SOURCE + ":" + path])
        require(sha(blob) == digest, "exact source input " + path)
    scanner = report["scanner"]
    require(scanner["version"] == "0.76.2" and scanner["sourceCommit"] == "3f6334d223b52188324af3b9923b4249cd206652" and scanner["sourceModified"] is False, "reviewed unmodified scanner")
    require((scanner["os"], scanner["arch"]) == ("linux", "amd64"), "scanner platform")
    for key in ("binarySha256", "goModSha256"):
        require(re.fullmatch(r"[0-9a-f]{64}", scanner[key]), "full scanner digest")
    completed = datetime.fromisoformat(report["completedAt"])
    require(datetime.fromisoformat(report["startedAt"]) <= completed, "audit interval")
    for name, schema in (("JavaDB", 1), ("VulnerabilityDB", 2)):
        db = report["databases"][name]
        require(db["schema"] == schema and re.fullmatch(r"[0-9a-f]{64}", db["sha256"]), "database digest/schema")
        require(datetime.fromisoformat(db["updatedAt"]) <= datetime.fromisoformat(db["downloadedAt"]) <= completed < datetime.fromisoformat(db["nextUpdate"]), "fresh database at audit time " + name)
    images = report["images"]
    require(len(images) == 5 and {i["role"] for i in images} == ROLES, "complete unique five-role coverage")
    coverage = {}
    for image in images:
        role = image["role"]
        runtime = image["runtime"]
        require(image["vulnerabilityCoverageComplete"] is True and image["unknownVersionCount"] == 0 and image["highCriticalCount"] == 0, "zero high/critical and unknowns " + role)
        require(image["databases"] == report["databases"], "per-image database coverage " + role)
        results = image["results"]
        require(sum(r["unknownVersionPackageCount"] for r in results) == 0, "result-level known versions " + role)
        require(all(p.get("version") not in (None, "", "unknown", "UNKNOWN") for r in results for p in r["packages"]), "actual inventoried versions " + role)
        counts = Counter(v["severity"] for r in results for v in r["vulnerabilities"])
        require(counts["HIGH"] == counts["CRITICAL"] == 0, "actual vulnerability severity counts " + role)
        for cls, key in (("os-pkgs", "osPackageCount"), ("lang-pkgs", "languagePackageCount")):
            require(sum(len(r["packages"]) for r in results if r["class"] == cls) == image[key], "package coverage counts " + role)
        require(image["osPackageCount"] > 0 and re.fullmatch(r"sha256:[0-9a-f]{64}", image["imageId"]), "OS coverage/immutable local ID " + role)
        require(runtime["imageId"] == image["imageId"] and runtime["network"] == "none" and runtime["readOnly"] is True, "actual immutable inert runtime " + role)
        if role in ("api", "web", "reference-consumer"):
            require((runtime["name"], runtime["version"]) == ("node", "24.22.3"), "Node runtime " + role)
        elif role == "iam-gateway":
            require((runtime["name"], runtime["version"]) == ("nginx", "1.31.10"), "gateway runtime")
        else:
            require((runtime["name"], runtime["version"], runtime["vendor"]) == ("java", "21.0.13.1+2-LTS", "Eclipse Adoptium"), "separate JVM runtime")
            core = runtime["archiveRuntimeProof"]
            require(all(core[k] is True for k in ("passed", "distrustedRootsAbsent", "rsaAesHmacRoundTrip", "tls12And13Available")) and core["defaultCaCount"] == 117, "owned separate JVM core proof")
        coverage[role] = {"imageId": image["imageId"], "osPackages": image["osPackageCount"], "languagePackages": image["languagePackageCount"], "unknownVersions": 0, "highCritical": 0, "lowerFindings": dict(sorted(counts.items())), "runtime": runtime["version"]}
    return {"contract": "accesslobby.round20-main-final-verification.v1", "passed": True, "source": SOURCE, "sourceTree": TREE, "actualAuditSource": PR, "sourceParents": [BASE, HEAD], "reviewedHead": HEAD, "reviewedHeadParent": PREVIOUS, "equalTreeVerified": True, "mainJobsPassed": 10, "artifactId": artifact["id"], "archiveSha256": sha(archive), "originalReportSha256": sha(member), "sourceInputsSha256": inputs, "coverage": coverage, "scanner": scanner, "databases": report["databases"], "auditStartedAt": report["startedAt"], "auditCompletedAt": report["completedAt"], "rawTemporaryDataRemoved": True, "mainQualified": True, "publishedImagesQualified": False, "allNativeArchivesIndependentlyAccepted": False, "hostInstallationAccepted": False, "productionReady": False, "liveChanges": False, "scope": "Exact ten applicable hosted actual-main jobs (CI3, theme1, private-operator6) and five locally built CI images; unchanged WordPress did not trigger, and separate JVM core only. No published-image or installed-host acceptance, and not every native archive independently read.", "evidenceSha256": hashes}


if __name__ == "__main__":
    result = verify(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None)
    print(json.dumps(result, indent=2))
