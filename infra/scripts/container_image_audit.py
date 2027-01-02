#!/usr/bin/env python3
"""Fixed, fail-closed image qualification for a disposable GitHub-hosted runner.

No command-line options or scanner/environment overrides are accepted. The workflow
builds the pinned scanner outside the candidate checkout. Raw reports never enter
the uploaded artifact tree. Source-only tests do not establish image qualification.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
from datetime import date, datetime, timedelta, timezone
from urllib.parse import urlsplit
import uuid


SCANNER_COMMIT = "3f6334d223b52188324af3b9923b4249cd206652"
SCANNER_VERSION = "0.76.2"
SCANNER_GO_MOD_SHA256 = "fd931d9b670a0173e962fef43268ac8ff8b6bbf22bd600d9617e61abae8f1897"
NODE_VERSION = "24.24.0"
# The Dockerfiles install security rebuilds from this Alpine release, so the base must match it.
NODE_ALPINE = "3.24"
NGINX_VERSION = "1.31.11"
KEYCLOAK_VERSION = "26.8.4"
ROLES = ("api", "web", "iam", "iam-gateway", "reference-consumer")
DOCKER = "/usr/bin/docker"
GIT = "/usr/bin/git"
DIGEST = re.compile(r"sha256:[0-9a-f]{64}\Z")
COMMIT = re.compile(r"[0-9a-f]{40}\Z")
TOKEN = re.compile(r"[A-Za-z0-9@][A-Za-z0-9._+~:@/!#-]{0,255}\Z")
SEVERITIES = ("UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL")
REPORT_FIELDS = frozenset({"unknown", "os_family", "os_version", "result_type", "package_name",
    "package_version", "vulnerability_id", "vulnerability_package", "installed_version", "fixed_version",
    "expected_dependency_version"})
# Pinned native JSON reports include comparison ranges such as >= 2.1.0.
# Permit equals ONLY as part of < or > comparison operators, never assignments.
FIXED_VERSION = re.compile(r"(?:[A-Za-z0-9._+~:@/!#,* -]|[<>]=?)*\Z")
MAX_JSON = 256 * 1024 * 1024
# Reviewed, expiring scanner exceptions (owner decision, 11 December 2026).
# Every entry names one finding in one image role and package version, carries
# a justification and review state, and lapses after at most 30 days. Missing,
# malformed, duplicate or expired entries fail the audit; HIGH/CRITICAL
# findings without a matching entry still fail it.
EXCEPTIONS_PATH = "infra/security/image-audit-exceptions.json"
EXCEPTIONS_CONTRACT = "accesslobby.image-audit-exceptions.v1"
EXCEPTION_FIELDS = frozenset({"id", "package", "installedVersion", "role", "severity",
                              "justification", "reviewer", "recorded", "expires"})
EXCEPTION_ID = re.compile(r"(?:CVE-[0-9]{4}-[0-9]{4,7}|GHSA(?:-[23456789cfghjmpqrvwx]{4}){3})\Z")
EXCEPTION_DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}\Z")
REVIEW_PENDING = "owner approval pending"
REVIEW_APPROVED = re.compile(r"owner approved ([0-9]{4}-[0-9]{2}-[0-9]{2})\Z")
MAX_EXCEPTION_DAYS = 30
MAX_EXCEPTIONS = 200


class Refusal(Exception):
    """Only fixed categorical codes may cross the CLI boundary."""


class ReportFieldRefusal(Refusal):
    """Retain only bounded field metadata; the rejected value is never retained."""

    def __init__(self, field, value):
        super().__init__("report_field_invalid")
        self.field = field if isinstance(field, str) and field in REPORT_FIELDS else "unknown"
        self.kind = ("string" if isinstance(value, str) else "null" if value is None else
                     "boolean" if type(value) is bool else "number" if type(value) in {int, float} else
                     "array" if isinstance(value, list) else "object" if isinstance(value, dict) else "other")
        self.length = min(len(value), MAX_JSON + 1) if isinstance(value, str) else None
        self.package_context = None

    def diagnostic(self):
        result = {"field": self.field, "kind": self.kind, "stringLength": self.length}
        if self.package_context is not None:
            result.update(self.package_context)
        return result


def require(condition, code):
    if not condition:
        raise Refusal(code)


def utcnow():
    return datetime.now(timezone.utc)


def timestamp(value):
    require(isinstance(value, str) and len(value) <= 40, "metadata_timestamp_invalid")
    try:
        result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise Refusal("metadata_timestamp_invalid") from None
    require(result.tzinfo is not None and result.utcoffset() == timedelta(0),
            "metadata_timestamp_invalid")
    return result


def pairs(items):
    result = {}
    for key, value in items:
        require(key not in result, "json_duplicate_key")
        result[key] = value
    return result


def parse_json(raw):
    require(len(raw) <= MAX_JSON, "report_too_large")
    try:
        return json.loads(raw, object_pairs_hook=pairs,
                          parse_constant=lambda _: (_ for _ in ()).throw(Refusal("json_invalid")))
    except (ValueError, UnicodeError, RecursionError):
        raise Refusal("json_invalid") from None


def regular(path, *, executable=False):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid()
            and info.st_nlink == 1 and not info.st_mode & 0o022, "file_boundary_invalid")
    if executable:
        require(bool(info.st_mode & stat.S_IXUSR), "scanner_not_executable")
    return info


def read_json(path):
    require(regular(path).st_size <= MAX_JSON, "report_too_large")
    return parse_json(path.read_bytes())


def sha256(path):
    regular(path)
    result = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def text(value, code="report_field_invalid", *, field="unknown"):
    if not isinstance(value, str) or TOKEN.fullmatch(value) is None:
        if code == "report_field_invalid":
            raise ReportFieldRefusal(field, value)
        raise Refusal(code)
    return value


def build_info(raw):
    """Project only Go/VCS identity, never paths, module replacements or flags."""
    lines = raw.splitlines()
    require(bool(lines), "scanner_build_invalid")
    match = re.search(r": go(\d+)\.(\d+)(?:\.\d+)?\Z", lines[0])
    require(match is not None and tuple(map(int, match.groups())) >= (1, 27),
            "scanner_toolchain_invalid")
    fields = {}
    path = None
    module = None
    for line in lines[1:]:
        parts = line.strip().split("\t")
        if parts[0] == "path" and len(parts) == 2:
            path = parts[1]
        elif parts[0] == "mod" and len(parts) >= 3:
            module = parts[1]
        elif parts[0] == "build" and len(parts) == 2 and "=" in parts[1]:
            key, value = parts[1].split("=", 1)
            require(key not in fields, "scanner_build_invalid")
            fields[key] = value
    require(path == "github.com/aquasecurity/trivy/cmd/trivy"
            and module == "github.com/aquasecurity/trivy"
            and fields.get("vcs.revision") == SCANNER_COMMIT
            and fields.get("vcs.modified") == "false"
            and fields.get("GOOS") == "linux"
            and fields.get("GOARCH") in {"amd64", "arm64"}, "scanner_build_invalid")
    return {"goVersion": lines[0].rsplit(": ", 1)[1], "sourceCommit": SCANNER_COMMIT,
            "sourceModified": False, "os": "linux", "arch": fields["GOARCH"]}


# DEP-004: Trivy published no database after 31 December 2026. Until this date, and for
# databases published from 31 December on, age and NextUpdate alone are not refused.
STALE_DATABASE_FROM = datetime(2026, 12, 31, tzinfo=timezone.utc)
STALE_DATABASE_UNTIL = datetime(2027, 1, 6, tzinfo=timezone.utc)


def database_metadata(raw, now, started):
    require(isinstance(raw, dict) and raw.get("Version") == SCANNER_VERSION,
            "scanner_version_invalid")
    result = {}
    for key, schema, age in (("VulnerabilityDB", 2, timedelta(hours=24)),
                             ("JavaDB", 1, timedelta(hours=72))):
        item = raw.get(key)
        require(isinstance(item, dict) and type(item.get("Version")) is int
                and item["Version"] == schema, "database_metadata_missing")
        updated, next_update, downloaded = (timestamp(item.get(x))
                                            for x in ("UpdatedAt", "NextUpdate", "DownloadedAt"))
        stale_allowed = now < STALE_DATABASE_UNTIL and updated >= STALE_DATABASE_FROM
        require(updated <= now + timedelta(minutes=5)
                and updated < next_update <= updated + timedelta(days=7)
                and (stale_allowed or (now - age <= updated and next_update > now))
                and started - timedelta(seconds=60) <= downloaded <= now + timedelta(minutes=5)
                and updated <= downloaded + timedelta(minutes=5), "database_not_fresh")
        result[key] = {"schema": schema, "updatedAt": updated.isoformat(),
                       "nextUpdate": next_update.isoformat(), "downloadedAt": downloaded.isoformat()}
    return result


def primary_url(value):
    if not isinstance(value, str) or len(value) > 512:
        return None
    try:
        url = urlsplit(value)
        allowed = {"avd.aquasec.com", "nvd.nist.gov", "github.com", "access.redhat.com",
                   "security-tracker.debian.org", "ubuntu.com", "www.cve.org", "cve.mitre.org",
                   "security.alpinelinux.org", "errata.almalinux.org", "alas.aws.amazon.com"}
        if (url.scheme == "https" and url.hostname in allowed and url.port is None
                and url.username is None and url.password is None and not url.query
                and not url.fragment and all(32 < ord(c) < 127 for c in value)):
            return value
    except ValueError:
        pass
    return None


def package_version(package, category, kind):
    """A refusal identifies native shape without exporting a package value/path."""
    value = package.get("Version")
    try:
        return text(value, field="package_version")
    except ReportFieldRefusal as error:
        relationship = package.get("Relationship", "absent")
        error.package_context = {
            "resultClass": category if category in {"os-pkgs", "lang-pkgs"} else "other",
            "resultType": kind if kind in {"alpine", "debian", "ubuntu", "redhat", "jar", "node-pkg", "gobinary"} else "other",
            "relationship": relationship if isinstance(relationship, str) and
                relationship in {"root", "workspace", "direct", "indirect", "unknown", "absent"} else "other",
            "versionPresence": ("absent" if "Version" not in package else "null" if value is None else
                                "empty" if value == "" else "present")}
        raise


def native_unknown_go_root(package, packages, category, kind):
    """Recognize only the pinned parser's unversioned Go main-module graph.

    Native Go reports retain this root when build metadata has no main version;
    its Version string is omitted by JSON. Keep the unknown in inventory, but
    never infer a version, satisfy coverage or pass final qualification with it.
    """
    require(category == "lang-pkgs" and kind == "gobinary" and "Version" not in package
            and package.get("Relationship") == "root", "native_go_graph_invalid")
    name = text(package.get("Name"), field="package_name")
    require(package.get("ID") == name, "native_go_graph_invalid")
    dependency_ids, stdlib_count = [], 0
    for dependency in packages:
        if dependency is package:
            continue
        require(isinstance(dependency, dict), "report_package_invalid")
        dependency_name = text(dependency.get("Name"), field="package_name")
        version = package_version(dependency, category, kind)
        normalized = version if version.startswith("v") else "v" + version
        identity = dependency_name + "@" + normalized
        require(dependency.get("ID") == identity and dependency_name != name,
                "native_go_graph_invalid")
        dependency_ids.append(identity)
        if dependency_name == "stdlib":
            require(dependency.get("Relationship") == "direct"
                    and re.fullmatch(r"v1\.[0-9]+(?:\.[0-9]+)?(?:rc[0-9]+|beta[0-9]+)?", version),
                    "native_go_graph_invalid")
            stdlib_count += 1
    require(stdlib_count == 1 and len(dependency_ids) == len(set(dependency_ids))
            and package.get("DependsOn") == sorted(dependency_ids), "native_go_graph_invalid")
    return {"name": name, "version": None, "versionStatus": "unknown_native_go_main"}


def sanitize_report(raw, role, image_id, expected, now, started):
    require(isinstance(raw, dict) and type(raw.get("SchemaVersion")) is int
            and raw["SchemaVersion"] == 2
            and raw.get("ArtifactType") == "container_image", "report_schema_invalid")
    require(isinstance(raw.get("Trivy"), dict)
            and raw["Trivy"].get("Version") == SCANNER_VERSION, "scanner_version_invalid")
    meta = raw.get("Metadata")
    require(isinstance(meta, dict) and meta.get("ImageID") == image_id
            and raw.get("ArtifactName") == image_id, "scanned_image_mismatch")
    created = timestamp(raw.get("CreatedAt"))
    require(started - timedelta(seconds=60) <= created <= now + timedelta(minutes=5),
            "report_timestamp_invalid")
    os_meta = meta.get("OS")
    require(isinstance(os_meta, dict) and os_meta.get("EOSL", False) is False, "os_coverage_missing")
    family, name = (text(os_meta.get("Family"), field="os_family"),
                    text(os_meta.get("Name"), field="os_version"))
    results = raw.get("Results")
    require(isinstance(results, list) and 0 < len(results) <= 20000, "package_coverage_missing")
    output, discovered, os_count, language_count, severe, unknown_versions = [], set(), 0, 0, 0, 0
    for result in results:
        require(isinstance(result, dict) and result.get("Class") in {"os-pkgs", "lang-pkgs"},
                "report_result_invalid")
        kind, category = text(result.get("Type"), field="result_type"), result["Class"]
        packages = result.get("Packages", [])
        vulnerabilities = result.get("Vulnerabilities", [])
        if vulnerabilities is None:
            vulnerabilities = []
        require(isinstance(packages, list) and isinstance(vulnerabilities, list)
                and len(packages) <= 200000 and len(vulnerabilities) <= 200000, "report_result_invalid")
        safe_packages, safe_vulnerabilities, result_unknown_versions = [], [], 0
        for package in packages:
            require(isinstance(package, dict), "report_package_invalid")
            package_name = text(package.get("Name"), field="package_name")
            if "Version" not in package and category == "lang-pkgs" and kind == "gobinary":
                safe_packages.append(native_unknown_go_root(package, packages, category, kind))
                result_unknown_versions += 1
                unknown_versions += 1
                continue
            version = package_version(package, category, kind)
            safe_packages.append({"name": package_name, "version": version})
            if (role == "iam" and category == "lang-pkgs" and kind == "jar") or (
                    role not in {"iam", "iam-gateway"} and category == "lang-pkgs" and kind == "node-pkg"):
                discovered.add((package_name, version))
                language_count += 1
        if category == "os-pkgs" and kind == family:
            os_count += len(safe_packages)
        for vulnerability in vulnerabilities:
            require(isinstance(vulnerability, dict), "report_vulnerability_invalid")
            severity = vulnerability.get("Severity")
            require(severity in SEVERITIES, "report_severity_invalid")
            fixed = vulnerability.get("FixedVersion", "")
            if (not isinstance(fixed, str) or len(fixed) > 512
                    or FIXED_VERSION.fullmatch(fixed) is None):
                raise ReportFieldRefusal("fixed_version", fixed)
            item = {"id": text(vulnerability.get("VulnerabilityID"), field="vulnerability_id"),
                    "package": text(vulnerability.get("PkgName"), field="vulnerability_package"),
                    "installedVersion": text(vulnerability.get("InstalledVersion"), field="installed_version"),
                    "fixedVersion": fixed, "severity": severity}
            url = primary_url(vulnerability.get("PrimaryURL"))
            if url:
                item["primaryUrl"] = url
            safe_vulnerabilities.append(item)
            severe += severity in {"HIGH", "CRITICAL"}
        output.append({"class": category, "type": kind,
                       "packages": sorted(safe_packages, key=lambda p: (p["name"], p["version"] or "")),
                       "unknownVersionPackageCount": result_unknown_versions,
                       "vulnerabilities": safe_vulnerabilities})
    require(os_count > 0, "os_coverage_missing")
    require(expected <= discovered, "language_coverage_missing")
    require(role == "iam-gateway" or language_count > 0, "language_coverage_missing")
    return {"role": role, "imageId": image_id, "createdAt": created.isoformat(),
            "os": {"family": family, "version": name}, "osPackageCount": os_count,
            "languagePackageCount": language_count, "highCriticalCount": severe,
            "unknownVersionCount": unknown_versions,
            "vulnerabilityCoverageComplete": unknown_versions == 0, "results": output}


def exception_date(value):
    require(isinstance(value, str) and EXCEPTION_DATE.fullmatch(value) is not None,
            "image_audit_exceptions_invalid")
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise Refusal("image_audit_exceptions_invalid") from None


def load_exceptions(raw, today):
    """Validate the complete committed list; one bad or lapsed entry refuses all."""
    require(isinstance(raw, dict) and set(raw) == {"contract", "exceptions"}
            and raw["contract"] == EXCEPTIONS_CONTRACT and isinstance(raw["exceptions"], list)
            and len(raw["exceptions"]) <= MAX_EXCEPTIONS, "image_audit_exceptions_invalid")
    result, seen = [], set()
    for entry in raw["exceptions"]:
        require(isinstance(entry, dict) and set(entry) == EXCEPTION_FIELDS,
                "image_audit_exceptions_invalid")
        require(isinstance(entry["id"], str) and EXCEPTION_ID.fullmatch(entry["id"]) is not None
                and entry["role"] in ROLES and entry["severity"] in {"HIGH", "CRITICAL"}
                and all(isinstance(entry[key], str) and TOKEN.fullmatch(entry[key]) is not None
                        for key in ("package", "installedVersion")), "image_audit_exceptions_invalid")
        justification = entry["justification"]
        require(isinstance(justification, str) and 40 <= len(justification) <= 2000
                and all(32 <= ord(c) < 127 for c in justification), "image_audit_exceptions_invalid")
        recorded, expires = exception_date(entry["recorded"]), exception_date(entry["expires"])
        require(recorded <= today and timedelta(days=1) <= expires - recorded
                <= timedelta(days=MAX_EXCEPTION_DAYS), "image_audit_exceptions_invalid")
        reviewer = entry["reviewer"]
        approved = REVIEW_APPROVED.fullmatch(reviewer) if isinstance(reviewer, str) else None
        require(reviewer == REVIEW_PENDING or (approved is not None
                and recorded <= exception_date(approved[1]) <= today), "image_audit_exceptions_invalid")
        key = (entry["role"], entry["id"], entry["package"], entry["installedVersion"])
        require(key not in seen, "image_audit_exceptions_invalid")
        seen.add(key)
        require(today < expires, "image_audit_exception_expired")
        result.append({field: entry[field] for field in sorted(EXCEPTION_FIELDS)})
    return result


def apply_exceptions(images, exceptions):
    """Mark exactly matching HIGH/CRITICAL findings; return the unwaived count and summary."""
    index = {(e["role"], e["id"], e["package"], e["installedVersion"]): e for e in exceptions}
    used, unwaived = set(), 0
    for image in images:
        remaining = 0
        for result in image["results"]:
            for finding in result["vulnerabilities"]:
                if finding["severity"] not in {"HIGH", "CRITICAL"}:
                    continue
                key = (image["role"], finding["id"], finding["package"], finding["installedVersion"])
                entry = index.get(key)
                if entry is not None and entry["severity"] == finding["severity"]:
                    finding["exception"] = {"expires": entry["expires"], "reviewer": entry["reviewer"]}
                    used.add(key)
                else:
                    remaining += 1
        image["unwaivedHighCriticalCount"] = remaining
        unwaived += remaining
    def project(entry):
        return {"role": entry["role"], "id": entry["id"], "package": entry["package"],
                "installedVersion": entry["installedVersion"], "severity": entry["severity"],
                "expires": entry["expires"], "reviewer": entry["reviewer"],
                "ownerApproved": entry["reviewer"] != REVIEW_PENDING}
    applied = [project(index[key]) for key in sorted(used)]
    summary = {"source": EXCEPTIONS_PATH, "applied": applied,
               "unused": [project(index[key]) for key in sorted(set(index) - used)],
               "ownerApprovalPending": any(not item["ownerApproved"] for item in applied)}
    return unwaived, summary


def ci_profile(env, root):
    require(all(env.get(k) == v for k, v in {"GITHUB_ACTIONS": "true", "CI": "true",
            "RUNNER_ENVIRONMENT": "github-hosted", "RUNNER_OS": "Linux"}.items()),
            "disposable_github_ci_required")
    require(env.get("GITHUB_WORKSPACE") == str(root), "candidate_workspace_invalid")
    require(COMMIT.fullmatch(env.get("GITHUB_SHA", "")) is not None, "candidate_source_invalid")
    temp = Path(env.get("RUNNER_TEMP", ""))
    require(temp.is_absolute() and temp.is_dir() and temp.resolve() == temp,
            "temporary_boundary_invalid")
    require(not temp.is_relative_to(root) and not root.is_relative_to(temp),
            "temporary_boundary_invalid")
    return temp


COMMAND_PHASES = frozenset({"source_provenance", "vulnerability_database", "java_database",
    "database_metadata", "image_identity", "image_scan", "report_validation", "runtime", "final_provenance"})
KNOWN_SCAN_FLAGS = frozenset({"cache-dir", "config", "image-src", "scanners", "pkg-types",
    "list-all-pkgs", "include-dev-deps", "ignore-unfixed", "severity", "ignorefile", "db-repository",
    "java-db-repository", "disable-telemetry", "skip-version-check", "timeout", "format", "output",
    "download-db-only", "download-java-db-only"})


def command_diagnostic(phase, role, code, stderr):
    """Allowlisted context only; never copy an argument, path, or raw stderr."""
    phase = phase if phase in COMMAND_PHASES else "unknown"
    role = role if role in ROLES else None
    code = code if type(code) is int and -128 <= code <= 255 else None
    category, flag = "other", None
    if isinstance(stderr, bytes):
        match = re.search(rb"(?:unknown flag: --|flag provided but not defined: -)([a-z0-9-]+)(?=[\s,:;.]|$)", stderr, re.I)
        if match:
            category = "unsupported_cli_flag"
            candidate = match[1].decode("ascii").lower()
            flag = candidate if candidate in KNOWN_SCAN_FLAGS else None
        elif b"permission denied" in stderr.lower():
            category = "permission_denied"
    return {"phase": phase, "role": role, "exitCode": code, "category": category, "knownFlag": flag}


def runtime_from_lines(document):
    """Limit the reviewed source form without parsing general Dockerfile bodies.

    BuildKit joins escaped newlines before instruction dispatch. Refuse split
    instruction keywords and escape directives rather than overlooking a hidden
    FROM; ordinary RUN/COPY argument continuations remain supported.
    """
    require(isinstance(document, str) and len(document) <= 65536
            and not document.startswith("\ufeff"), "runtime_source_version_invalid")
    lines = document.splitlines()
    require(not any(re.match(r"(?i)^\s*#\s*escape\s*=", line)
                    or re.match(r"^\s*[A-Za-z]+\\", line) for line in lines),
            "runtime_source_version_invalid")
    return lines, [line for line in lines if re.match(r"(?i)^\s*FROM(?:\s|$)", line)]


def validate_node_dockerfile(document):
    """Check every actual FROM line without consuming the following newline.

    All supported Node stages use the exact reviewed version and an immutable base. Unexpected
    final bases/options refuse too; selecting only matching Node lines would
    leave another FROM instruction unchecked.
    """
    _, stages = runtime_from_lines(document)
    expected = (r"FROM[ \t]+node:" + re.escape(NODE_VERSION) +
                r"-alpine" + re.escape(NODE_ALPINE) + r"@sha256:[0-9a-f]{64}(?:[ \t]+AS[ \t]+[A-Za-z_][A-Za-z0-9_.-]*)?[ \t]*")
    require(stages and all(re.fullmatch(expected, line) for line in stages), "runtime_source_version_invalid")


def validate_gateway_dockerfile(document):
    """Require the one fixed-version immutable gateway base, without extra stages."""
    lines, stages = runtime_from_lines(document)
    expected = (r"FROM[ \t]+nginx:" + re.escape(NGINX_VERSION) +
                r"-alpine-slim@sha256:[0-9a-f]{64}[ \t]*")
    require(lines and len(stages) == 1 and stages[0] == lines[0]
            and re.fullmatch(expected, stages[0]) is not None, "runtime_source_version_invalid")


def validate_iam_dockerfile(document):
    """Exactly three stages: builder, package removal and final.

    Builder and final are one digest-pinned official release. The removal stage
    only edits the RPM package list and is a digest-pinned official Red Hat image.
    """
    _, stages = runtime_from_lines(document)
    require(len(stages) == 3, "runtime_source_version_invalid")
    reference = (r"(quay\.io/keycloak/keycloak:" + re.escape(KEYCLOAK_VERSION) +
                 r"(?:-[0-9]{1,3})?@sha256:[0-9a-f]{64})")
    builder = re.fullmatch(r"FROM[ \t]+" + reference + r"[ \t]+AS[ \t]+builder[ \t]*", stages[0])
    packages = re.fullmatch(r"FROM[ \t]+registry\.access\.redhat\.com/ubi9/ubi:9\.[0-9]{1,2}-[0-9]{10}"
                            r"@sha256:[0-9a-f]{64}[ \t]+AS[ \t]+packages[ \t]*", stages[1])
    final = re.fullmatch(r"FROM[ \t]+" + reference + r"[ \t]*", stages[2])
    require(builder is not None and packages is not None and final is not None and builder[1] == final[1],
            "runtime_source_version_invalid")


def runtime_source_inputs(root, report=None):
    """Validate every candidate runtime Dockerfile and bind the complete input set."""
    paths = ("pnpm-lock.yaml", "apps/api/package.json", "apps/web/package.json",
             "examples/reference-consumer/package.json", "apps/api/Dockerfile", "apps/web/Dockerfile",
             "examples/reference-consumer/Dockerfile", "infra/iam-gateway/Dockerfile",
             "infra/keycloak/Dockerfile", "infra/scripts/container_image_audit.py", EXCEPTIONS_PATH)
    inputs = {path: sha256(root / path) for path in paths}
    if report is not None:
        report["inputSha256"] = inputs
    for path in ("apps/api/Dockerfile", "apps/web/Dockerfile", "examples/reference-consumer/Dockerfile"):
        validate_node_dockerfile((root / path).read_text())
    validate_gateway_dockerfile((root / "infra/iam-gateway/Dockerfile").read_text())
    validate_iam_dockerfile((root / "infra/keycloak/Dockerfile").read_text())
    return inputs


# Official image probe: the build user, both Keycloak CLIs and the theme exist,
# then the image's own Java reports its version. Bash builtins only besides java.
IAM_RUNTIME_PROBE = ('set -eu; test "$EUID" = 1000; test -x /opt/keycloak/bin/kc.sh; '
                     'test -x /opt/keycloak/bin/kcadm.sh; '
                     'test -f /opt/keycloak/themes/accesslobby/login/theme.properties; '
                     # The scanner reads the package list; check the removed files too.
                     'for lib in libnss3.so libnspr4.so libsoftokn3.so libsqlite3.so.0; do test ! -e /usr/lib64/$lib; done; '
                     'exec "${JAVA_HOME:+$JAVA_HOME/bin/}java" -version 2>&1')
JAVA_VERSION_LINE = re.compile(r'openjdk version "(21\.[0-9]+\.[0-9]+(?:\.[0-9]+)*)" [0-9]{4}-[0-9]{2}-[0-9]{2}(?: LTS)?\Z')
JAVA_RUNTIME_LINE = re.compile(r"OpenJDK Runtime Environment [A-Za-z0-9_.+() -]{0,200}\(build (21\.[0-9A-Za-z.+-]{1,60})\)\Z")


def official_iam_runtime(out, err):
    """Parse only the fixed java -version shape; refuse anything else."""
    require(err == b"" and 0 < len(out) <= 1024, "iam_runtime_invalid")
    try:
        lines = out.decode("ascii").splitlines()
    except UnicodeError:
        raise Refusal("iam_runtime_invalid") from None
    version = JAVA_VERSION_LINE.fullmatch(lines[0]) if lines else None
    build = JAVA_RUNTIME_LINE.fullmatch(lines[1]) if len(lines) >= 2 else None
    require(version is not None and build is not None and len(lines) == 3
            and lines[2].startswith("OpenJDK 64-Bit Server VM "), "iam_runtime_invalid")
    return version[1], build[1]


class Audit:
    def __init__(self, root, runner_temp, source):
        self.root, self.source, self.started = root, source, utcnow()
        self.tool = runner_temp / "accesslobby-image-audit-tool"
        require(self.tool.is_dir() and self.tool.resolve() == self.tool
                and self.tool.stat().st_uid == os.getuid() and not self.tool.stat().st_mode & 0o077,
                "temporary_boundary_invalid")
        self.scanner = self.tool / "bin/trivy"
        self.private = Path(tempfile.mkdtemp(prefix="run-", dir=self.tool))
        for name in ("docker", "tmp", "cache"):
            (self.private / name).mkdir(mode=0o700)
        (self.private / "config.yaml").write_text("{}\n")
        (self.private / "ignore").write_text("")
        self.env = {"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", "TZ": "UTC",
                    "DOCKER_HOST": "unix:///var/run/docker.sock",
                    "DOCKER_CONFIG": str(self.private / "docker"),
                    "TMPDIR": str(self.private / "tmp"), "GIT_CONFIG_NOSYSTEM": "1",
                    "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_TERMINAL_PROMPT": "0"}
        self.report = {"contract": "accesslobby.container-image-audit.v1", "passed": False,
                       "startedAt": self.started.isoformat(), "sourceCommit": source,
                       "scope": "five locally built CI images; no deployed-image approval",
                       "images": [], "failures": []}

    def command(self, args, *, timeout=30, allow_failure=False):
        """Bound output and time without forwarding raw stdout/stderr or environment."""
        with tempfile.TemporaryFile(dir=self.private) as out, tempfile.TemporaryFile(dir=self.private) as err:
            try:
                process = subprocess.Popen(args, cwd=self.private, env=self.env, stdin=subprocess.DEVNULL,
                                           stdout=out, stderr=err, start_new_session=True)
                try:
                    code = process.wait(timeout=timeout)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait()
                    raise Refusal("command_timeout") from None
            except OSError:
                raise Refusal("command_unavailable") from None
            require(out.tell() <= 4 * 1024 * 1024 and err.tell() <= 4 * 1024 * 1024,
                    "command_output_too_large")
            out.seek(0)
            err.seek(0)
            if code != 0 and not allow_failure:
                notes = self.report.setdefault("commandDiagnostics", [])
                if len(notes) < 32:
                    notes.append(command_diagnostic(getattr(self, "phase", None),
                        getattr(self, "role", None), code, err.read()))
                raise Refusal("command_failed")
            return code, out.read(), err.read()

    def git(self, folder, *args):
        return self.command([GIT, "-c", "core.fsmonitor=false", "-C", str(folder), *args])[1]

    def docker(self, *args, **kwargs):
        return self.command([DOCKER, "--host", "unix:///var/run/docker.sock", "--config",
                             str(self.private / "docker"), *args], **kwargs)

    def scanner_command(self, *args, timeout=360):
        return self.command([str(self.scanner), "--cache-dir", str(self.private / "cache"),
                             "--config", str(self.private / "config.yaml"), *args], timeout=timeout)

    def provenance(self):
        require(self.git(self.root, "rev-parse", "HEAD").decode().strip() == self.source,
                "candidate_source_invalid")
        require(not self.git(self.root, "status", "--porcelain", "--untracked-files=normal"),
                "candidate_checkout_dirty")
        source = self.tool / "source"
        require(source.resolve() == source and not source.is_relative_to(self.root),
                "scanner_source_invalid")
        require(self.git(source, "rev-parse", "HEAD").decode().strip() == SCANNER_COMMIT
                and not self.git(source, "status", "--porcelain", "--untracked-files=all"),
                "scanner_source_invalid")
        require(sha256(source / "go.mod") == SCANNER_GO_MOD_SHA256, "scanner_source_invalid")
        regular(self.scanner, executable=True)
        info_path = self.tool / "build-info.txt"
        require(regular(info_path).st_size < 1024 * 1024, "scanner_build_invalid")
        tool = build_info(info_path.read_text())
        tool.update({"version": SCANNER_VERSION, "binarySha256": sha256(self.scanner),
                     "goModSha256": SCANNER_GO_MOD_SHA256})
        self.report["scanner"] = tool
        runtime_source_inputs(self.root, report=self.report)

    def databases(self):
        value = parse_json(self.scanner_command("version", "--format", "json", timeout=30)[1])
        result = database_metadata(value, utcnow(), self.started)
        for key, path in (("VulnerabilityDB", "db/trivy.db"), ("JavaDB", "java-db/trivy-java.db")):
            result[key]["sha256"] = sha256(self.private / "cache" / path)
        return result

    def expected_packages(self, role):
        if role == "iam-gateway":
            return set()
        if role == "iam":
            # Trivy's Maven coordinate, not an arbitrary jar's presence.
            return {("org.keycloak:keycloak-core", "26.8.4")}
        folder = {"api": "apps/api", "web": "apps/web", "reference-consumer": "examples/reference-consumer"}[role]
        dependencies = read_json(self.root / folder / "package.json")["dependencies"]
        names = {"api": ("@nestjs/core", "pg", "jose"), "web": ("next", "react"),
                 "reference-consumer": ("jose",)}[role]
        return {(name, text(dependencies.get(name), field="expected_dependency_version")) for name in names}

    def image_id(self, role):
        value = self.docker("image", "inspect", "--format", "{{.Id}}", "accesslobby-" + role + ":ci")[1]
        require(len(value) == 72 and value.endswith(b"\n"), "image_identity_invalid")
        result = value.decode("ascii").strip()
        require(DIGEST.fullmatch(result) is not None, "image_identity_invalid")
        return result

    def runtime(self, role, image_id):
        name = "accesslobby-image-audit-" + role + "-" + uuid.uuid4().hex[:12]
        executable, args = (("/bin/bash", ("-c", IAM_RUNTIME_PROBE))
                            if role == "iam" else ("nginx", ("-v",)) if role == "iam-gateway" else ("node", ("--version",)))
        try:
            _, out, err = self.docker("run", "--rm", "--pull", "never", "--name", name,
                "--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt",
                "no-new-privileges", "--pids-limit", "32", "--memory", "128m", "--cpus", "0.5",
                "--user", "1000:0" if role == "iam" else "65534:65534", "--entrypoint", executable, image_id, *args, timeout=20)
            if role == "iam":
                version, build = official_iam_runtime(out, err)
                return {"name": "java", "version": version, "build": build,
                        "imageId": image_id, "network": "none", "readOnly": True,
                        "checks": ["uid_1000", "kc_sh", "kcadm_sh", "accesslobby_theme", "nss_absent"],
                        "scope": "official-image JVM and Keycloak tools present; engine/native/TLS/SMTP gates remain required"}
            expected = (b"nginx version: nginx/" + NGINX_VERSION.encode() + b"\n"
                        if role == "iam-gateway" else b"v" + NODE_VERSION.encode() + b"\n")
            require((err == expected and out == b"") if role == "iam-gateway" else
                    (out == expected and err == b""), "runtime_version_mismatch")
            return {"name": executable, "version": NGINX_VERSION if role == "iam-gateway" else NODE_VERSION,
                    "imageId": image_id, "network": "none", "readOnly": True}
        finally:
            self.docker("container", "rm", "--force", name, allow_failure=True)
            remaining = self.docker("container", "ls", "--all", "--filter", "name=^/" + name + "$",
                                    "--format", "{{.ID}}")[1]
            require(remaining == b"", "runtime_container_cleanup_failed")

    def audit_exceptions(self):
        try:
            raw = read_json(self.root / EXCEPTIONS_PATH)
        except OSError:
            raise Refusal("image_audit_exceptions_invalid") from None
        except Refusal as error:
            raise Refusal("image_audit_exceptions_invalid" if error.args[0] in
                          {"json_invalid", "json_duplicate_key", "file_boundary_invalid", "report_too_large"}
                          else error.args[0]) from None
        return load_exceptions(raw, utcnow().date())

    def run(self):
        self.phase, self.role = "source_provenance", None
        self.provenance()
        self.exceptions = self.audit_exceptions()
        self.phase = "vulnerability_database"
        self.scanner_command("image", "--download-db-only", "--db-repository", "ghcr.io/aquasecurity/trivy-db:2")
        self.phase = "java_database"
        self.scanner_command("image", "--download-java-db-only", "--java-db-repository",
                             "ghcr.io/aquasecurity/trivy-java-db:1")
        self.phase = "database_metadata"
        self.report["databases"] = self.databases()
        for role in ROLES:
            self.phase, self.role = "image_identity", role
            image_id = self.image_id(role)
            raw = self.private / (role + ".json")
            self.phase = "image_scan"
            # Pinned Trivy's image command disables --include-dev-deps. It
            # scans installed individual Node/JAR packages, not lockfile dev
            # relationships; retain OS/library/list-all and every severity.
            self.scanner_command("image", "--image-src", "docker", "--scanners", "vuln",
                "--pkg-types", "os,library", "--list-all-pkgs",
                "--ignore-unfixed=false", "--severity", ",".join(SEVERITIES),
                "--ignorefile", str(self.private / "ignore"), "--db-repository",
                "ghcr.io/aquasecurity/trivy-db:2", "--java-db-repository",
                "ghcr.io/aquasecurity/trivy-java-db:1", "--disable-telemetry", "--skip-version-check",
                "--timeout", "5m", "--format", "json", "--output", str(raw), image_id)
            self.phase = "report_validation"
            try:
                item = sanitize_report(read_json(raw), role, image_id, self.expected_packages(role),
                                       utcnow(), self.started)
            except ReportFieldRefusal as error:
                # Only the known role/phase plus fixed field/type/length metadata.
                # Raw rejected values, paths and scanner reports stay private.
                self.report.setdefault("reportDiagnostics", []).append({
                    "phase": "report_validation", "role": role, **error.diagnostic()})
                raise
            self.phase = "database_metadata"
            item["databases"] = self.databases()
            self.phase = "runtime"
            item["runtime"] = self.runtime(role, image_id)
            self.phase = "image_identity"
            require(self.image_id(role) == image_id, "image_tag_changed")
            self.report["images"].append(item)
        self.phase, self.role = "final_provenance", None
        require(sha256(self.scanner) == self.report["scanner"]["binarySha256"], "scanner_changed")
        require(not self.git(self.root, "status", "--porcelain", "--untracked-files=normal"),
                "candidate_checkout_dirty")
        self.report["vulnerabilityCoverageComplete"] = not any(
            item["unknownVersionCount"] for item in self.report["images"])
        unwaived, self.report["auditExceptions"] = apply_exceptions(self.report["images"], self.exceptions)
        require(unwaived == 0, "high_critical_vulnerability")
        require(self.report["vulnerabilityCoverageComplete"], "unknown_runtime_package_version")
        self.report["passed"] = True

    def save(self):
        self.report["completedAt"] = utcnow().isoformat()
        for folder in (self.root / "artifacts", self.root / "artifacts/container-image-audit"):
            folder.mkdir(mode=0o700, exist_ok=True)
            require(folder.resolve() == folder and folder.is_dir(), "artifact_boundary_invalid")
        target = self.root / "artifacts/container-image-audit/report.json"
        descriptor = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(descriptor, "w") as output:
            json.dump(self.report, output, indent=2, sort_keys=True, allow_nan=False)
            output.write("\n")

    def cleanup(self):
        shutil.rmtree(self.private)


def main():
    audit = None
    reason = "unexpected_internal_failure"
    try:
        require(len(sys.argv) == 1, "arguments_not_allowed")
        root = Path(__file__).resolve().parents[2]
        runner_temp = ci_profile(os.environ, root)
        audit = Audit(root, runner_temp, os.environ["GITHUB_SHA"])
        audit.run()
    except Refusal as error:
        reason = error.args[0]
    except Exception:
        pass
    finally:
        if audit is not None:
            if not audit.report["passed"]:
                audit.report["failures"].append(reason)
            try:
                audit.cleanup()
                audit.report["rawTemporaryDataRemoved"] = not audit.private.exists()
                require(audit.report["rawTemporaryDataRemoved"], "raw_cleanup_failed")
            except Exception:
                audit.report["passed"] = False
                reason = "raw_cleanup_failed"
                audit.report["failures"].append(reason)
            try:
                audit.save()
            except Exception:
                audit.report["passed"] = False
                reason = "artifact_write_failed"
        passed = audit is not None and audit.report["passed"]
    print(json.dumps({"contract": "accesslobby.container-image-audit-result.v1", "passed": passed,
                      "reason": "qualified_local_ci_images" if passed else reason}))
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
