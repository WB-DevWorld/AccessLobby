"""Source-only adversarial tests. These never download or execute a scanner."""
from contextlib import redirect_stdout
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import io
import json
import os
import re
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from infra.scripts import container_image_audit as audit


NOW = datetime(2026, 11, 28, 20, 0, tzinfo=timezone.utc)
IMAGE = "sha256:" + "a" * 64
PRIVATE = "SESSION_SECRET=never-export-image-config-or-provider-values"


def db_metadata():
    def database(schema):
        return {"Version": schema, "UpdatedAt": (NOW - timedelta(hours=1)).isoformat(),
                "NextUpdate": (NOW + timedelta(hours=5)).isoformat(), "DownloadedAt": NOW.isoformat()}
    return {"Version": audit.SCANNER_VERSION, "VulnerabilityDB": database(2), "JavaDB": database(1),
            "ImageConfig": PRIVATE}


def report(*, role="api", severity=None, fixed=""):
    package = {"Name": "org.keycloak:keycloak-core", "Version": "26.8.4"} if role == "iam" else {
        "Name": "jose", "Version": "6.2.12"}
    package.update({"Path": PRIVATE, "Layer": {"DiffID": PRIVATE}})
    result = {"SchemaVersion": 2, "Trivy": {"Version": audit.SCANNER_VERSION},
              "CreatedAt": NOW.isoformat(), "ArtifactType": "container_image", "ArtifactName": IMAGE,
              "Metadata": {"ImageID": IMAGE, "OS": {"Family": "alpine", "Name": "3.24.0"},
                           "ImageConfig": {"config": {"Env": [PRIVATE]}}, "RepoTags": [PRIVATE]},
              "Results": [{"Class": "os-pkgs", "Type": "alpine", "Target": PRIVATE,
                           "Packages": [{"Name": "musl", "Version": "1.2.5-r10", "FilePath": PRIVATE}]},
                          {"Class": "lang-pkgs", "Type": "jar" if role == "iam" else "node-pkg",
                           "Target": PRIVATE, "Packages": [package]}]}
    if severity:
        result["Results"][1]["Vulnerabilities"] = [{"VulnerabilityID": "CVE-2026-12345",
            "PkgName": package["Name"], "InstalledVersion": package["Version"], "Severity": severity,
            "FixedVersion": fixed, "Description": PRIVATE, "PkgPath": PRIVATE,
            "PrimaryURL": "https://nvd.nist.gov/vuln/detail/CVE-2026-12345"}]
    return result


def native_unknown_go_result():
    # Exact native Go parser semantics: parse_test.go TestParse retains a root
    # Version=""; Package.Version JSON omitempty drops it. The parser builds
    # the root graph over every versioned dependency, including Go stdlib.
    return {"Class": "lang-pkgs", "Type": "gobinary", "Target": PRIVATE,
            "Packages": [{"ID": "github.com/aquasecurity/test", "Name": "github.com/aquasecurity/test",
                          "Relationship": "root", "DependsOn": ["example.com/dependency@v1.2.3", "stdlib@v1.23.12"]},
                         {"ID": "stdlib@v1.23.12", "Name": "stdlib", "Version": "v1.23.12", "Relationship": "direct"},
                         {"ID": "example.com/dependency@v1.2.3", "Name": "example.com/dependency", "Version": "v1.2.3"}]}


def build_text(**overrides):
    fields = {"GOOS": "linux", "GOARCH": "amd64", "vcs.revision": audit.SCANNER_COMMIT,
              "vcs.modified": "false"}
    fields.update(overrides)
    return ("/private/path/trivy: go1.27.1\n\tpath\tgithub.com/aquasecurity/trivy/cmd/trivy\n"
            "\tmod\tgithub.com/aquasecurity/trivy\t(devel)\n" +
            "".join("\tbuild\t" + key + "=" + value + "\n" for key, value in fields.items()))


class RuntimeSourceTests(unittest.TestCase):
    def test_complete_runtime_source_path_refuses_escaped_instruction_keywords(self):
        root = Path(__file__).resolve().parents[2]
        inputs = audit.runtime_source_inputs(root)
        targets = ("apps/api/Dockerfile", "apps/web/Dockerfile",
                   "examples/reference-consumer/Dockerfile", "infra/iam-gateway/Dockerfile",
                   "infra/keycloak/Dockerfile")
        with tempfile.TemporaryDirectory() as folder:
            candidate = Path(folder)
            for name in inputs:
                target = candidate / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes((root / name).read_bytes())
            for name in targets:
                target = candidate / name
                original = target.read_text()
                # BuildKit joins these bytes before dispatching the instruction.
                for hidden in ("FRO\\\nM nginx:latest", "F\\\nR\\\nOM nginx:latest",
                               "FRO\\ \t\nM nginx:latest", "FRO\\\r\nM nginx:latest",
                               "fRo\\\nM nginx:latest"):
                    with self.subTest(path=name, hidden=hidden):
                        target.write_text(original + "\n" + hidden + "\n")
                        observed = {}
                        with self.assertRaisesRegex(audit.Refusal, "runtime_source_version_invalid"):
                            audit.runtime_source_inputs(candidate, report=observed)
                        self.assertEqual(observed["inputSha256"],
                                         {path: audit.sha256(candidate / path) for path in inputs})
                target.write_text(original)
                for prefix in ("#escape=`\n", "  # EsCaPe = `\n", "#escape=\\\n", "\ufeff"):
                    with self.subTest(path=name, directive=prefix):
                        target.write_text(prefix + original)
                        observed = {}
                        with self.assertRaisesRegex(audit.Refusal, "runtime_source_version_invalid"):
                            audit.runtime_source_inputs(candidate, report=observed)
                        self.assertEqual(observed["inputSha256"],
                                         {path: audit.sha256(candidate / path) for path in inputs})
                target.write_text(original)
                audit.runtime_source_inputs(candidate)

    def test_complete_actual_repository_runtime_source_path_and_dependency_versions(self):
        root = Path(__file__).resolve().parents[2]
        inputs = audit.runtime_source_inputs(root)
        expected = {
            "pnpm-lock.yaml", "apps/api/package.json", "apps/web/package.json",
            "examples/reference-consumer/package.json", "apps/api/Dockerfile", "apps/web/Dockerfile",
            "examples/reference-consumer/Dockerfile", "infra/iam-gateway/Dockerfile",
            "infra/keycloak/Dockerfile", "infra/scripts/container_image_audit.py",
            "infra/security/image-audit-exceptions.json",
        }
        self.assertEqual(set(inputs), expected)
        self.assertEqual(inputs, {name: audit.sha256(root / name) for name in expected})
        instance = object.__new__(audit.Audit)
        instance.root = root
        # Exact versions come from each package.json, so a dependency update needs no edit here.
        for role, names in {"api": {"@nestjs/core", "pg", "jose"}, "web": {"next", "react"},
                            "reference-consumer": {"jose"}}.items():
            packages = instance.expected_packages(role)
            self.assertEqual({name for name, _ in packages}, names)
            for name, version in packages:
                self.assertRegex(version, r"\A[0-9]+\.[0-9]+\.[0-9]+\Z", name)
        self.assertEqual(instance.expected_packages("iam"), {("org.keycloak:keycloak-core", "26.8.4")})
        self.assertEqual(instance.expected_packages("iam-gateway"), set())

    def test_complete_runtime_source_path_rejects_unpinned_changed_or_hidden_gateway_bases(self):
        root = Path(__file__).resolve().parents[2]
        inputs = audit.runtime_source_inputs(root)
        original = (root / "infra/iam-gateway/Dockerfile").read_text()
        good = original.splitlines()[0]
        digest = "a" * 64
        invalid = [
            "FROM nginx:" + audit.NGINX_VERSION + "-alpine-slim",
            "FROM nginx:" + audit.NGINX_VERSION + "-alpine-slim@sha256:" + "a" * 63,
            "FROM nginx:" + audit.NGINX_VERSION + "-alpine-slim@sha256:" + "A" * 64,
            "FROM nginx:1.31.9-alpine-slim@sha256:" + digest,
            "FROM nginx:latest@sha256:" + digest,
            "FROM --platform=linux/amd64 nginx:" + audit.NGINX_VERSION + "-alpine-slim@sha256:" + digest,
            good + " AS unreviewed",
            "ARG BASE=nginx:" + audit.NGINX_VERSION + "-alpine-slim\nFROM $BASE",
            "# " + good,
            good + "\nFROM scratch",
            good + "\n from nginx:latest",
        ]
        with tempfile.TemporaryDirectory() as folder:
            candidate = Path(folder)
            for name in inputs:
                target = candidate / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes((root / name).read_bytes())
            gateway = candidate / "infra/iam-gateway/Dockerfile"
            self.assertEqual(audit.runtime_source_inputs(candidate), inputs)
            for header in invalid:
                with self.subTest(header=header):
                    gateway.write_text(original.replace(good, header, 1))
                    observed = {}
                    with self.assertRaisesRegex(audit.Refusal, "runtime_source_version_invalid"):
                        audit.runtime_source_inputs(candidate, report=observed)
                    self.assertEqual(observed["inputSha256"],
                                     {name: audit.sha256(candidate / name) for name in inputs})
            gateway.write_text(original.rstrip("\n"))
            audit.runtime_source_inputs(candidate)

    def test_exact_actual_node_dockerfiles_and_each_terminal_newline(self):
        root = Path(__file__).resolve().parents[2]
        for name in ("apps/api/Dockerfile", "apps/web/Dockerfile", "examples/reference-consumer/Dockerfile"):
            document = (root / name).read_text()
            with self.subTest(path=name):
                audit.validate_node_dockerfile(document)
                audit.validate_node_dockerfile(document.rstrip("\n"))
                releases = re.findall(r"https://dl-cdn\.alpinelinux\.org/alpine/v([0-9.]+)/", document)
                self.assertEqual(set(releases), {audit.NODE_ALPINE})
        audit.validate_node_dockerfile("FROM node:" + audit.NODE_VERSION + "-alpine" + audit.NODE_ALPINE + "@sha256:" + "a" * 64 + " AS build\nRUN true\nFROM node:" + audit.NODE_VERSION + "-alpine" + audit.NODE_ALPINE + "@sha256:" + "b" * 64 + "\nENV NODE_ENV=production\n")

    def test_every_from_is_checked_and_version_or_options_cannot_hide(self):
        valid = "FROM node:" + audit.NODE_VERSION + "-alpine" + audit.NODE_ALPINE + "@sha256:" + "a" * 64 + "\n"
        for document in ("", "# " + valid, "FROM node:" + audit.NODE_VERSION + "-alpine\n",
                         "FROM node:" + audit.NODE_VERSION + "-alpine" + audit.NODE_ALPINE + "@sha256:" + "a" * 63 + "\n",
                         "FROM node:" + audit.NODE_VERSION + "-alpine" + audit.NODE_ALPINE + "@sha256:" + "A" * 64 + "\n", "FROM node:24.22.2-alpine\n",
                         "FROM node:" + audit.NODE_VERSION + "-alpine@sha256:" + "a" * 64 + "\n",
                         "FROM node:" + audit.NODE_VERSION + "-alpine3.25@sha256:" + "a" * 64 + "\n", valid + "FROM ubuntu:latest\n",
                         "FROM --platform=linux/amd64 node:" + audit.NODE_VERSION + "-alpine\n",
                         valid + "FROM node:" + audit.NODE_VERSION + "-alpine-unreviewed\n",
                         valid + "FROM node:24.22.2-alpine AS final\n", valid + " FROM ubuntu:latest\n"):
            with self.subTest(document=document), self.assertRaisesRegex(audit.Refusal, "runtime_source_version_invalid"):
                audit.validate_node_dockerfile(document)


    def test_iam_dockerfile_is_one_pinned_official_release_and_a_pinned_removal_stage(self):
        root = Path(__file__).resolve().parents[2]
        document = (root / "infra/keycloak/Dockerfile").read_text()
        audit.validate_iam_dockerfile(document)
        audit.validate_iam_dockerfile(document.rstrip("\n"))
        stages = [line for line in document.splitlines() if line.startswith("FROM ")]
        self.assertEqual(len(stages), 3)
        builder, packages, final = stages
        reference = final.split()[1]
        other = reference[:-64] + ("b" * 64 if reference[-64:] != "b" * 64 else "c" * 64)
        replacements = [
            (builder, "FROM quay.io/keycloak/keycloak:26.8.4 AS builder"),
            (final, "FROM quay.io/keycloak/keycloak:26.8.4"),
            (final, "FROM quay.io/keycloak/keycloak:latest@sha256:" + "a" * 64),
            (final, "FROM quay.io/keycloak/keycloak:26.7.4@sha256:" + "a" * 64),
            (final, "FROM docker.io/keycloak/keycloak:26.8.4@sha256:" + "a" * 64),
            (final, "FROM " + reference[:-1] + "A"),
            (final, "FROM " + other),
            (final, "FROM " + reference + " AS final"),
            (builder, "FROM --platform=linux/amd64 " + reference + " AS builder"),
            (builder, "FROM " + reference),
            (final, final + "\nFROM scratch"),
            (packages, "# " + packages),
            (packages, packages.replace("registry.access.redhat.com", "docker.io")),
            (packages, packages.split("@")[0] + " AS packages"),
            (packages, "FROM ubuntu:latest AS packages"),
            (packages, packages.removesuffix(" AS packages")),
            (final, "# " + final),
        ]
        for old, new in replacements:
            with self.subTest(new=new), self.assertRaisesRegex(audit.Refusal, "runtime_source_version_invalid"):
                audit.validate_iam_dockerfile(document.replace(old, new, 1))
        with self.assertRaisesRegex(audit.Refusal, "runtime_source_version_invalid"):
            audit.validate_iam_dockerfile("")


class MetadataTests(unittest.TestCase):
    def test_fresh_explicit_databases_project_only_fixed_metadata(self):
        safe = audit.database_metadata(db_metadata(), NOW, NOW)
        self.assertEqual(set(safe), {"VulnerabilityDB", "JavaDB"})
        self.assertNotIn(PRIVATE, json.dumps(safe))

    def test_missing_wrong_schema_or_scanner_version_refuse(self):
        for change in (lambda x: x.pop("JavaDB"), lambda x: x.update(Version="dev"),
                       lambda x: x["JavaDB"].update(Version=True)):
            value = db_metadata()
            change(value)
            with self.subTest(value=value), self.assertRaises(audit.Refusal):
                audit.database_metadata(value, NOW, NOW)

    def test_stale_expired_future_or_prior_download_cannot_pass(self):
        changes = [("VulnerabilityDB", "UpdatedAt", NOW - timedelta(hours=25)),
                   ("JavaDB", "UpdatedAt", NOW - timedelta(hours=73)),
                   ("JavaDB", "NextUpdate", NOW),
                   ("VulnerabilityDB", "UpdatedAt", NOW + timedelta(minutes=6)),
                   ("JavaDB", "DownloadedAt", NOW - timedelta(minutes=2)),
                   ("VulnerabilityDB", "NextUpdate", NOW + timedelta(days=8))]
        for key, field, value in changes:
            raw = db_metadata()
            raw[key][field] = value.isoformat()
            with self.subTest(key=key, field=field), self.assertRaisesRegex(audit.Refusal, "database_not_fresh"):
                audit.database_metadata(raw, NOW, NOW)

    def test_upstream_pause_exception_is_bounded(self):
        def metadata(now, updated):
            raw = db_metadata()
            for key in ("VulnerabilityDB", "JavaDB"):
                raw[key].update(UpdatedAt=updated.isoformat(), DownloadedAt=now.isoformat(),
                                NextUpdate=(updated + timedelta(hours=24)).isoformat())
            return audit.database_metadata(raw, now, now)
        last = datetime(2026, 12, 31, 1, 6, tzinfo=timezone.utc)
        end = datetime(2027, 1, 6, tzinfo=timezone.utc)
        safe = metadata(end - timedelta(seconds=1), last)
        self.assertEqual(safe["VulnerabilityDB"]["updatedAt"], last.isoformat())
        for now, updated in ((end, last), (end - timedelta(days=2), last - timedelta(hours=2)),
                             (last, last + timedelta(minutes=6))):
            with self.subTest(now=now, updated=updated), self.assertRaisesRegex(audit.Refusal, "database_not_fresh"):
                metadata(now, updated)

    def test_non_utc_or_naive_timestamps_refuse(self):
        for value in ("2026-11-28T20:00:00", "2026-11-28T20:00:00+01:00", PRIVATE):
            with self.subTest(value=value), self.assertRaises(audit.Refusal):
                audit.timestamp(value)

    def test_duplicate_keys_nan_and_malformed_json_refuse(self):
        for value in (b'{"Version":1,"Version":2}', b'{"value":NaN}', b'{"x":'):
            with self.subTest(value=value), self.assertRaises(audit.Refusal):
                audit.parse_json(value)


class ReportTests(unittest.TestCase):
    def clean(self, value=None, role="api", expected=None):
        return audit.sanitize_report(value or report(role=role), role, IMAGE,
            expected if expected is not None else {("jose", "6.2.12")}, NOW, NOW)

    def test_real_package_coverage_sanitizes_config_paths_and_free_text(self):
        safe = self.clean(report(severity="LOW", fixed="6.2.13"))
        self.assertEqual(safe["osPackageCount"], 1)
        self.assertEqual(safe["languagePackageCount"], 1)
        encoded = json.dumps(safe)
        self.assertNotIn(PRIVATE, encoded)
        self.assertNotIn("Target", encoded)
        self.assertNotIn("ImageConfig", encoded)
        self.assertEqual(safe["highCriticalCount"], 0)
        self.assertEqual(safe["results"][1]["vulnerabilities"][0]["fixedVersion"], "6.2.13")

    def test_pinned_native_comparison_ranges_remain_visible_and_severe(self):
        # Exact JSON-decoded FixedVersion values in pinned native
        # integration/testdata/busybox-with-lockfile.json.golden.
        for fixed in (">= 2.1.0", ">= 3.1.0, >= 2.1.3, < 3.0.0"):
            for severity in ("LOW", "HIGH", "CRITICAL"):
                with self.subTest(fixed=fixed, severity=severity):
                    safe = self.clean(report(severity=severity, fixed=fixed))
                    vulnerability = safe["results"][1]["vulnerabilities"][0]
                    self.assertEqual(vulnerability["fixedVersion"], fixed)
                    self.assertEqual(safe["highCriticalCount"], int(severity in {"HIGH", "CRITICAL"}))

    def test_fixed_range_equals_cannot_become_a_private_assignment_or_arbitrary_value(self):
        for value in (PRIVATE, "token=value", "=1.2.3", "1.2.3=token", ">==1.2.3", ">= 1\nsecret",
                      "x" * 513, None, [], {}):
            with self.subTest(kind=type(value).__name__), self.assertRaises(audit.ReportFieldRefusal) as raised:
                self.clean(report(severity="CRITICAL", fixed=value))
            diagnostic = raised.exception.diagnostic()
            self.assertEqual(diagnostic["field"], "fixed_version")
            self.assertEqual(set(diagnostic), {"field", "kind", "stringLength"})
            self.assertNotIn(PRIVATE, json.dumps(diagnostic))
            self.assertEqual(str(raised.exception), "report_field_invalid")

    def test_refused_field_diagnostic_identifies_only_fixed_field_kind_and_length(self):
        changes = [("os_family", lambda x, v: x["Metadata"]["OS"].update(Family=v)),
                   ("os_version", lambda x, v: x["Metadata"]["OS"].update(Name=v)),
                   ("result_type", lambda x, v: x["Results"][0].update(Type=v)),
                   ("package_name", lambda x, v: x["Results"][1]["Packages"][0].update(Name=v)),
                   ("package_version", lambda x, v: x["Results"][1]["Packages"][0].update(Version=v)),
                   ("vulnerability_id", lambda x, v: x["Results"][1]["Vulnerabilities"][0].update(VulnerabilityID=v)),
                   ("vulnerability_package", lambda x, v: x["Results"][1]["Vulnerabilities"][0].update(PkgName=v)),
                   ("installed_version", lambda x, v: x["Results"][1]["Vulnerabilities"][0].update(InstalledVersion=v))]
        for field, change in changes:
            for value, kind, size in ((PRIVATE, "string", len(PRIVATE)), (None, "null", None),
                                      (True, "boolean", None), (42, "number", None),
                                      ([], "array", None), ({"private": PRIVATE}, "object", None)):
                raw = report(severity="CRITICAL"); change(raw, value)
                with self.subTest(field=field, kind=kind), self.assertRaises(audit.ReportFieldRefusal) as raised:
                    self.clean(raw)
                diagnostic = raised.exception.diagnostic()
                expected = {"field": field, "kind": kind, "stringLength": size}
                if field == "package_version":
                    expected.update(resultClass="lang-pkgs", resultType="node-pkg", relationship="absent",
                                    versionPresence="null" if value is None else "present")
                self.assertEqual(diagnostic, expected)
                self.assertNotIn(PRIVATE, json.dumps(diagnostic))
                self.assertNotIn(PRIVATE, repr(raised.exception))
        self.assertEqual(audit.ReportFieldRefusal(PRIVATE, PRIVATE).diagnostic()["field"], "unknown")
        self.assertEqual(audit.ReportFieldRefusal([], PRIVATE).diagnostic()["field"], "unknown")

    def test_native_unknown_go_root_is_explicit_inventory_and_incomplete_coverage(self):
        raw = report(); raw["Results"].append(native_unknown_go_result())
        safe = self.clean(raw)
        self.assertEqual(safe["unknownVersionCount"], 1)
        self.assertFalse(safe["vulnerabilityCoverageComplete"])
        self.assertEqual(safe["languagePackageCount"], 1)  # Only the real expected Node package.
        root = safe["results"][2]["packages"][1]
        self.assertEqual(root, {"name": "github.com/aquasecurity/test", "version": None,
                                "versionStatus": "unknown_native_go_main"})
        self.assertEqual(safe["results"][2]["unknownVersionPackageCount"], 1)
        self.assertNotIn(PRIVATE, json.dumps(safe))
        # No invented version or unknown Go root can replace known core coverage.
        raw["Results"].pop(1)
        with self.assertRaisesRegex(audit.Refusal, "^language_coverage_missing$"):
            self.clean(raw)

    def test_missing_versions_remain_refused_outside_exact_native_go_root(self):
        for category, kind in (("os-pkgs", "alpine"), ("lang-pkgs", "node-pkg"), ("lang-pkgs", "jar")):
            raw = report(); target = raw["Results"][0] if category == "os-pkgs" else raw["Results"][1]
            target.update(Class=category, Type=kind); target["Packages"][0].pop("Version")
            with self.subTest(kind=kind), self.assertRaises(audit.ReportFieldRefusal):
                self.clean(raw)
        for value in (None, "", True, [], PRIVATE):
            raw = report(); result = native_unknown_go_result(); result["Packages"][0]["Version"] = value
            raw["Results"].append(result)
            with self.subTest(kind=type(value).__name__), self.assertRaises(audit.ReportFieldRefusal):
                self.clean(raw)

    def test_unknown_go_graph_cannot_hide_unversioned_dependencies_or_wrong_native_shape(self):
        changes = [lambda r: r["Packages"][0].update(Relationship="direct"),
                   lambda r: r["Packages"][0].update(ID="different"),
                   lambda r: r["Packages"][0].update(DependsOn=[]),
                   lambda r: r["Packages"][0].update(DependsOn=["stdlib@v1.23.12"]),
                   lambda r: r["Packages"][0].update(DependsOn=["unobserved@v1.0.0"]),
                   lambda r: r["Packages"][1].update(Relationship="root"),
                   lambda r: r["Packages"][1].update(Version="v0.0.0"),
                   lambda r: r["Packages"].pop(1),
                   lambda r: r["Packages"].append(deepcopy(r["Packages"][1])),
                   lambda r: r["Packages"][2].pop("Version"),
                   lambda r: r["Packages"][2].update(ID="different"),
                   lambda r: r["Packages"][2].update(Name="github.com/aquasecurity/test")]
        for change in changes:
            raw = report(); result = native_unknown_go_result(); change(result); raw["Results"].append(result)
            with self.subTest(change=change), self.assertRaises(audit.Refusal):
                self.clean(raw)

    def test_unknown_root_keeps_high_critical_and_unfixed_findings_unchanged(self):
        raw = report(severity="CRITICAL", fixed=""); raw["Results"].append(native_unknown_go_result())
        safe = self.clean(raw)
        self.assertEqual(safe["highCriticalCount"], 1)
        self.assertEqual(safe["unknownVersionCount"], 1)
        self.assertFalse(safe["vulnerabilityCoverageComplete"])
        self.assertEqual(safe["results"][1]["vulnerabilities"][0]["fixedVersion"], "")

    def test_package_context_diagnostics_allow_only_fixed_native_categories(self):
        for package, presence in (({}, "absent"), ({"Version": None}, "null"), ({"Version": ""}, "empty"),
                                  ({"Version": PRIVATE, "Relationship": {"private": PRIVATE}}, "present")):
            with self.assertRaises(audit.ReportFieldRefusal) as raised:
                audit.package_version(package, PRIVATE, PRIVATE)
            diagnostic = raised.exception.diagnostic()
            self.assertEqual(diagnostic["resultClass"], "other")
            self.assertEqual(diagnostic["resultType"], "other")
            self.assertEqual(diagnostic["versionPresence"], presence)
            self.assertIn(diagnostic["relationship"], {"absent", "other"})
            self.assertNotIn(PRIVATE, json.dumps(diagnostic))

    def test_high_and_critical_unfixed_remain_counted(self):
        for severity in ("HIGH", "CRITICAL"):
            safe = self.clean(report(severity=severity))
            self.assertEqual(safe["highCriticalCount"], 1)
            self.assertEqual(safe["results"][1]["vulnerabilities"][0]["fixedVersion"], "")

    def test_maven_coordinate_and_version_required_for_iam(self):
        self.clean(report(role="iam"), "iam", {("org.keycloak:keycloak-core", "26.8.4")})
        for field, value in (("Type", "node-pkg"), ("Packages", [{"Name": "unrelated", "Version": "1"}])):
            raw = report(role="iam")
            raw["Results"][1][field] = value
            with self.subTest(field=field), self.assertRaisesRegex(audit.Refusal, "language_coverage_missing"):
                self.clean(raw, "iam", {("org.keycloak:keycloak-core", "26.8.4")})

    def test_missing_os_packages_or_eosl_refuse(self):
        for change in (lambda x: x["Results"][0].update(Packages=[]),
                       lambda x: x["Metadata"]["OS"].update(EOSL=True),
                       lambda x: x["Results"][0].update(Type="debian")):
            raw = report()
            change(raw)
            with self.assertRaisesRegex(audit.Refusal, "os_coverage_missing"):
                self.clean(raw)

    def test_missing_node_packages_or_actual_version_refuse(self):
        for expected in ({("jose", "0.0.0")}, {("@nestjs/core", "12.6.0")}):
            with self.assertRaisesRegex(audit.Refusal, "language_coverage_missing"):
                self.clean(expected=expected)

    def test_gateway_requires_os_but_no_language_packages(self):
        raw = report()
        raw["Results"] = raw["Results"][:1]
        self.assertEqual(self.clean(raw, "iam-gateway", set())["languagePackageCount"], 0)

    def test_wrong_image_schema_tool_or_creation_refuse(self):
        for change in (lambda x: x["Metadata"].update(ImageID="sha256:" + "b" * 64),
                       lambda x: x.update(ArtifactName="accesslobby-api:ci"),
                       lambda x: x.update(SchemaVersion=True),
                       lambda x: x["Trivy"].update(Version="dev"),
                       lambda x: x.update(CreatedAt=(NOW - timedelta(minutes=2)).isoformat())):
            raw = report()
            change(raw)
            with self.assertRaises(audit.Refusal):
                self.clean(raw)

    def test_malformed_severity_package_and_control_characters_refuse(self):
        for change in (lambda x: x["Results"][1]["Vulnerabilities"][0].update(Severity="unrated"),
                       lambda x: x["Results"][1]["Packages"][0].update(Name=PRIVATE),
                       lambda x: x["Results"][1]["Vulnerabilities"][0].update(FixedVersion="1\nSECRET"),
                       lambda x: x["Results"][1]["Vulnerabilities"][0].update(FixedVersion=PRIVATE)):
            raw = report(severity="LOW")
            change(raw)
            with self.assertRaises(audit.Refusal):
                self.clean(raw)

    def test_private_or_credentialed_urls_are_not_exported(self):
        for url in ("https://user:password@nvd.nist.gov/a", "https://127.0.0.1/private", 
                    "https://github.com/a?secret=" + PRIVATE, "file:///private"):
            raw = report(severity="LOW")
            raw["Results"][1]["Vulnerabilities"][0]["PrimaryURL"] = url
            safe = self.clean(raw)
            self.assertNotIn("primaryUrl", safe["results"][1]["vulnerabilities"][0])


class ProvenanceTests(unittest.TestCase):
    def test_exact_clean_source_go_build_only_exports_identity(self):
        result = audit.build_info(build_text())
        self.assertEqual(result["sourceCommit"], audit.SCANNER_COMMIT)
        self.assertNotIn("/private", json.dumps(result))

    def test_old_go_wrong_commit_modified_or_wrong_arch_refuse(self):
        for raw in (build_text().replace("go1.27.1", "go1.26.9"),
                    build_text(**{"vcs.modified": "true"}),
                    build_text(**{"vcs.revision": "b" * 40}), build_text(GOARCH="wasm")):
            with self.assertRaises(audit.Refusal):
                audit.build_info(raw)

    def test_ci_profile_requires_all_markers_and_external_temporary_root(self):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder)
            root, temp = base / "candidate", base / "temporary"
            root.mkdir()
            temp.mkdir()
            env = {"GITHUB_ACTIONS": "true", "CI": "true", "RUNNER_ENVIRONMENT": "github-hosted",
                   "RUNNER_OS": "Linux", "GITHUB_WORKSPACE": str(root), "RUNNER_TEMP": str(temp),
                   "GITHUB_SHA": "a" * 40}
            self.assertEqual(audit.ci_profile(env, root), temp)
            for key in env:
                changed = dict(env)
                changed.pop(key)
                with self.subTest(missing=key), self.assertRaises(audit.Refusal):
                    audit.ci_profile(changed, root)
            env["RUNNER_TEMP"] = str(root)
            with self.assertRaises(audit.Refusal):
                audit.ci_profile(env, root)

    def test_local_entry_point_refuses_before_any_process(self):
        output = io.StringIO()
        with patch.dict(os.environ, {}, clear=True), patch.object(audit.sys, "argv", ["audit"]), \
             patch.object(audit.subprocess, "Popen", side_effect=AssertionError("must not execute")), \
             redirect_stdout(output):
            self.assertEqual(audit.main(), 1)
        self.assertEqual(json.loads(output.getvalue())["reason"], "disposable_github_ci_required")

    def test_cli_command_or_configuration_override_refuses(self):
        with patch.object(audit.sys, "argv", ["audit", "--scanner", "/tmp/arbitrary"]), \
             redirect_stdout(io.StringIO()), \
             patch.object(audit.subprocess, "Popen", side_effect=AssertionError("must not execute")):
            self.assertEqual(audit.main(), 1)


class CommandDiagnosticTests(unittest.TestCase):
    def test_known_unsupported_flag_has_fixed_context_not_raw_error(self):
        raw = b"Error: unknown flag: --include-dev-deps\n" + PRIVATE.encode()
        result = audit.command_diagnostic("image_scan", "api", 2, raw)
        self.assertEqual(result, {"phase": "image_scan", "role": "api", "exitCode": 2,
            "category": "unsupported_cli_flag", "knownFlag": "include-dev-deps"})
        self.assertNotIn(PRIVATE, json.dumps(result))

    def test_unknown_flags_context_codes_and_permission_text_never_escape(self):
        result = audit.command_diagnostic(PRIVATE, PRIVATE, PRIVATE, b"unknown flag: --private-sensitive-name\n" + PRIVATE.encode())
        self.assertEqual(result, {"phase": "unknown", "role": None, "exitCode": None,
            "category": "unsupported_cli_flag", "knownFlag": None})
        self.assertNotIn(PRIVATE, json.dumps(result))
        result = audit.command_diagnostic("runtime", "iam-gateway", -9, b"/private/path: Permission denied " + PRIVATE.encode())
        self.assertEqual(result["category"], "permission_denied")
        self.assertNotIn("private/path", json.dumps(result))

    def test_actual_failing_child_records_exit_without_printing_or_preserving_stderr(self):
        import sys
        with tempfile.TemporaryDirectory() as folder:
            instance = audit.Audit.__new__(audit.Audit)
            instance.private, instance.env, instance.report = Path(folder), {"PATH": "/usr/bin:/bin"}, {}
            instance.phase, instance.role = "image_scan", "web"
            code = "import sys;sys.stderr.write('unknown flag: --include-dev-deps\\n" + PRIVATE + "');sys.exit(2)"
            with self.assertRaisesRegex(audit.Refusal, "^command_failed$"):
                instance.command([sys.executable, "-c", code])
            self.assertEqual(instance.report["commandDiagnostics"][0]["exitCode"], 2)
            self.assertEqual(instance.report["commandDiagnostics"][0]["knownFlag"], "include-dev-deps")
            self.assertNotIn(PRIVATE, json.dumps(instance.report))


class InvocationTests(unittest.TestCase):
    def test_runtime_uses_only_immutable_no_network_isolated_container_and_cleans(self):
        instance = audit.Audit.__new__(audit.Audit)
        calls = []
        def docker(*args, **kwargs):
            calls.append((args, kwargs))
            if args[0] == "run":
                return 0, b"v24.24.0\n", b""
            return 0, b"", b""
        instance.docker = docker
        self.assertEqual(instance.runtime("api", IMAGE)["version"], "24.24.0")
        run = calls[0][0]
        for option, value in (("--network", "none"), ("--pull", "never"), ("--cap-drop", "ALL"),
                              ("--security-opt", "no-new-privileges"), ("--entrypoint", "node")):
            self.assertEqual(run[run.index(option) + 1], value)
        self.assertIn("--read-only", run)
        self.assertEqual(run[-2:], (IMAGE, "--version"))
        self.assertEqual(calls[1][0][:3], ("container", "rm", "--force"))
        self.assertEqual(calls[2][0][:3], ("container", "ls", "--all"))

    def test_wrong_runtime_or_failed_process_still_cleans_and_refuses(self):
        for error in (False, True):
            instance = audit.Audit.__new__(audit.Audit)
            calls = []
            def docker(*args, **kwargs):
                calls.append(args)
                if args[0] == "run":
                    if error:
                        raise audit.Refusal("command_timeout")
                    return 0, b"v24.19.0\n", b""
                return 0, b"", b""
            instance.docker = docker
            with self.assertRaises(audit.Refusal):
                instance.runtime("api", IMAGE)
            self.assertEqual(len(calls), 3)

    def test_nginx_readback_is_version_only_and_not_full_configuration(self):
        instance = audit.Audit.__new__(audit.Audit)
        calls = []
        def docker(*args, **kwargs):
            calls.append(args)
            return (0, b"", b"nginx version: nginx/1.31.11\n") if args[0] == "run" else (0, b"", b"")
        instance.docker = docker
        self.assertEqual(instance.runtime("iam-gateway", IMAGE)["version"], "1.31.11")
        self.assertEqual(calls[0][-2:], (IMAGE, "-v"))
        self.assertNotIn("-V", calls[0])

    JAVA = (b'openjdk version "21.0.13.1" 2026-10-20 LTS\n'
            b"OpenJDK Runtime Environment (Red_Hat-21.0.13.1.2-1) (build 21.0.13.1+2-LTS)\n"
            b"OpenJDK 64-Bit Server VM (Red_Hat-21.0.13.1.2-1) (build 21.0.13.1+2-LTS, mixed mode, sharing)\n")

    def test_official_iam_image_is_probed_in_isolation_for_java_tools_and_theme(self):
        instance = audit.Audit.__new__(audit.Audit)
        calls = []
        def docker(*args, **kwargs):
            calls.append(args)
            return (0, self.JAVA, b"") if args[0] == "run" else (0, b"", b"")
        instance.docker = docker
        result = instance.runtime("iam", IMAGE)
        self.assertEqual(result["version"], "21.0.13.1")
        self.assertEqual(result["build"], "21.0.13.1+2-LTS")
        run = calls[0]
        self.assertEqual(run[run.index("--user") + 1], "1000:0")
        self.assertEqual(run[run.index("--network") + 1], "none")
        self.assertEqual(run[run.index("--entrypoint") + 1], "/bin/bash")
        self.assertIn("--read-only", run)
        self.assertEqual(run[-3:], (IMAGE, "-c", audit.IAM_RUNTIME_PROBE))
        for check in ("kcadm.sh", "kc.sh", "themes/accesslobby", '"$EUID" = 1000', "-version"):
            self.assertIn(check, audit.IAM_RUNTIME_PROBE)
        self.assertEqual(len(calls), 3)

    def test_wrong_java_extra_output_or_stderr_never_passes_and_cleanup_still_runs(self):
        bad = (
            (b"", b""), (b"not java\n", b""), (self.JAVA, PRIVATE.encode()),
            (self.JAVA.replace(b'"21.', b'"17.'), b""),
            (b"Picked up JAVA_TOOL_OPTIONS: " + PRIVATE.encode() + b"\n" + self.JAVA, b""),
            (self.JAVA + b"extra\n", b""), (self.JAVA.replace(b"OpenJDK 64-Bit", b"Other"), b""),
            (b"\xff" + self.JAVA, b""), (self.JAVA * 20, b""),
        )
        for raw, err in bad:
            instance = audit.Audit.__new__(audit.Audit)
            calls = []
            def docker(*args, **kwargs):
                calls.append(args)
                return (0, raw, err) if args[0] == "run" else (0, b"", b"")
            instance.docker = docker
            with self.subTest(raw=raw[:40]), self.assertRaisesRegex(audit.Refusal, "^iam_runtime_invalid$") as raised:
                instance.runtime("iam", IMAGE)
            self.assertNotIn(PRIVATE, str(raised.exception))
            self.assertEqual(len(calls), 3)

    def test_scanner_environment_discards_caller_secrets_and_configuration(self):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder)
            root, runner = base / "candidate", base / "temporary"
            root.mkdir()
            runner.mkdir()
            (runner / "accesslobby-image-audit-tool").mkdir(mode=0o700)
            with patch.dict(os.environ, {"TRIVY_IGNORE_UNFIXED": "true", "SECRET": PRIVATE,
                                         "DOCKER_HOST": "tcp://private"}):
                instance = audit.Audit(root, runner, "a" * 40)
            try:
                self.assertNotIn("SECRET", instance.env)
                self.assertNotIn("TRIVY_IGNORE_UNFIXED", instance.env)
                self.assertEqual(instance.env["DOCKER_HOST"], "unix:///var/run/docker.sock")
                calls = []
                instance.command = lambda args, **kwargs: calls.append((args, kwargs))
                instance.scanner_command("version", "--format", "json")
                self.assertEqual(calls[0][0][0], str(runner / "accesslobby-image-audit-tool/bin/trivy"))
                self.assertEqual(calls[0][0][1], "--cache-dir")
            finally:
                instance.cleanup()

    def test_raw_exception_text_never_reaches_cli_or_artifact(self):
        class Failed:
            def __init__(self, *args):
                self.report = {"passed": False, "failures": []}
                self.private = Path("/does-not-exist-test-path")
            def run(self):
                raise RuntimeError(PRIVATE)
            def cleanup(self):
                pass
            def save(self):
                self.saved = deepcopy(self.report)
                self_test.assertNotIn(PRIVATE, json.dumps(self.saved))
        self_test = self
        output = io.StringIO()
        with patch.object(audit, "ci_profile", return_value=Path("/tmp")), \
             patch.dict(os.environ, {"GITHUB_SHA": "a" * 40}), patch.object(audit, "Audit", Failed), \
             patch.object(audit.sys, "argv", ["audit"]), redirect_stdout(output):
            self.assertEqual(audit.main(), 1)
        self.assertNotIn(PRIVATE, output.getvalue())
        self.assertEqual(json.loads(output.getvalue())["reason"], "unexpected_internal_failure")

    def test_command_errors_are_categorical_without_raw_stderr_or_exception(self):
        with tempfile.TemporaryDirectory() as folder:
            instance = audit.Audit.__new__(audit.Audit)
            instance.private = Path(folder)
            instance.env = {}
            with patch.object(audit.subprocess, "Popen", side_effect=OSError(PRIVATE)):
                with self.assertRaisesRegex(audit.Refusal, "^command_unavailable$"):
                    instance.command(["fixed-test-command"])

    def test_cleanup_failure_is_recorded_before_saving_and_cannot_leave_passed_artifact(self):
        saved = []
        class Failed:
            def __init__(self, *args):
                self.report = {"passed": False, "failures": []}
                self.private = Path("/does-not-exist-test-path")
            def run(self):
                self.report["passed"] = True
            def cleanup(self):
                raise OSError(PRIVATE)
            def save(self):
                saved.append(deepcopy(self.report))
        output = io.StringIO()
        with patch.object(audit, "ci_profile", return_value=Path("/tmp")), \
             patch.dict(os.environ, {"GITHUB_SHA": "a" * 40}), patch.object(audit, "Audit", Failed), \
             patch.object(audit.sys, "argv", ["audit"]), redirect_stdout(output):
            self.assertEqual(audit.main(), 1)
        self.assertFalse(saved[0]["passed"])
        self.assertEqual(saved[0]["failures"], ["raw_cleanup_failed"])
        self.assertNotIn(PRIVATE, output.getvalue() + json.dumps(saved))


def write_exceptions(root, entries, *, document=None):
    target = Path(root) / audit.EXCEPTIONS_PATH
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps({"contract": audit.EXCEPTIONS_CONTRACT, "exceptions": entries})
                      if document is None else document)
    os.chmod(target, 0o644)
    return target


def exception(**overrides):
    value = {"id": "CVE-2026-12345", "package": "jose", "installedVersion": "6.2.12", "role": "api",
             "severity": "CRITICAL", "reviewer": audit.REVIEW_PENDING, "recorded": "2026-11-20",
             "expires": "2026-12-15",
             "justification": "Scanner-flagged finding observed in the audited image; not reachable in this use."}
    value.update(overrides)
    return value


class FakeFlow(audit.Audit):
    """No subprocesses; exercises orchestration and sanitized outcome handling."""
    def __init__(self, folder, *, severe=None, failure=None, change_tag=None, exceptions=None):
        self.private = Path(folder)
        self.scanner = self.private / "scanner-placeholder-not-executable"
        self.scanner.write_text("source-only fixture, never executed")
        self.started, self.root = NOW, self.private
        self.severe, self.failure, self.change_tag = severe, failure, change_tag
        self.calls, self.identities = [], {}
        self.report = {"passed": False, "images": [], "scanner": {"binarySha256": audit.sha256(self.scanner)}}
        write_exceptions(self.private, exceptions or [])
    def provenance(self):
        pass
    def scanner_command(self, *args, **kwargs):
        self.calls.append(args)
        if "--output" in args:
            target = Path(args[args.index("--output") + 1])
            role = target.stem
            if role == self.failure:
                raise audit.Refusal("command_failed")
            target.write_text(json.dumps(report(role=role, severity="CRITICAL" if role == self.severe else None)))
        return 0, b"", b""
    def databases(self):
        return audit.database_metadata(db_metadata(), NOW, NOW)
    def expected_packages(self, role):
        if role == "iam-gateway":
            return set()
        return {("org.keycloak:keycloak-core", "26.8.4")} if role == "iam" else {("jose", "6.2.12")}
    def image_id(self, role):
        self.identities[role] = self.identities.get(role, 0) + 1
        return "sha256:" + "b" * 64 if role == self.change_tag and self.identities[role] == 2 else IMAGE
    def runtime(self, role, image_id):
        return {"sourceOnlyFixture": True}
    def git(self, *args):
        return b""


class FlowTests(unittest.TestCase):
    def test_source_only_full_flow_uses_all_fixed_roles_and_explicit_unsuppressed_configuration(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(audit, "utcnow", return_value=NOW):
            instance = FakeFlow(folder)
            instance.run()
            self.assertTrue(instance.report["passed"])
            self.assertEqual([item["role"] for item in instance.report["images"]], list(audit.ROLES))
            scans = [args for args in instance.calls if "--output" in args]
            self.assertEqual(len(scans), 5)
            for args in scans:
                for flag in ("--list-all-pkgs", "--ignore-unfixed=false", "--disable-telemetry", "--skip-version-check"):
                    self.assertIn(flag, args)
                self.assertNotIn("--include-dev-deps", args)
                self.assertEqual(args[args.index("--pkg-types") + 1], "os,library")
                self.assertEqual(args[args.index("--severity") + 1], ",".join(audit.SEVERITIES))
                self.assertEqual(args[-1], IMAGE)
                self.assertEqual(args[args.index("--image-src") + 1], "docker")
                self.assertNotIn("--skip-db-update", args)
                self.assertNotIn("--skip-java-db-update", args)
            self.assertNotIn(PRIVATE, json.dumps(instance.report))

    def test_invalid_raw_field_records_context_then_still_fails_without_partial_image(self):
        class InvalidFlow(FakeFlow):
            def scanner_command(self, *args, **kwargs):
                result = super().scanner_command(*args, **kwargs)
                if "--output" in args:
                    target = Path(args[args.index("--output") + 1])
                    value = json.loads(target.read_text())
                    value["Results"][1]["Packages"][0]["Version"] = PRIVATE
                    target.write_text(json.dumps(value))
                return result
        with tempfile.TemporaryDirectory() as folder, patch.object(audit, "utcnow", return_value=NOW):
            instance = InvalidFlow(folder)
            with self.assertRaisesRegex(audit.Refusal, "^report_field_invalid$"):
                instance.run()
            self.assertFalse(instance.report["passed"])
            self.assertEqual(instance.report["images"], [])
            self.assertEqual(instance.report["reportDiagnostics"], [{"phase": "report_validation", "role": "api",
                "field": "package_version", "kind": "string", "stringLength": len(PRIVATE),
                "resultClass": "lang-pkgs", "resultType": "node-pkg", "relationship": "absent", "versionPresence": "present"}])
            self.assertNotIn(PRIVATE, json.dumps(instance.report))

    def test_unknown_native_root_retains_all_five_scans_then_fails_final_qualification(self):
        class UnknownRootFlow(FakeFlow):
            def scanner_command(self, *args, **kwargs):
                result = super().scanner_command(*args, **kwargs)
                if "--output" in args:
                    target = Path(args[args.index("--output") + 1])
                    if target.stem == "api":
                        value = json.loads(target.read_text()); value["Results"].append(native_unknown_go_result())
                        target.write_text(json.dumps(value))
                return result
        for severe, expected in ((None, "unknown_runtime_package_version"), ("api", "high_critical_vulnerability")):
            with self.subTest(severe=severe), tempfile.TemporaryDirectory() as folder, patch.object(audit, "utcnow", return_value=NOW):
                instance = UnknownRootFlow(folder, severe=severe)
                with self.assertRaisesRegex(audit.Refusal, "^" + expected + "$"):
                    instance.run()
                self.assertEqual([item["role"] for item in instance.report["images"]], list(audit.ROLES))
                self.assertEqual(len([args for args in instance.calls if "--output" in args]), 5)
                self.assertFalse(instance.report["passed"])
                self.assertFalse(instance.report["vulnerabilityCoverageComplete"])
                self.assertEqual(instance.report["images"][0]["unknownVersionCount"], 1)
                self.assertEqual(instance.report["images"][0]["highCriticalCount"], int(severe is not None))
                self.assertNotIn(PRIVATE, json.dumps(instance.report))

    def test_unfixed_critical_fails_after_retaining_sanitized_findings_for_all_roles(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(audit, "utcnow", return_value=NOW):
            instance = FakeFlow(folder, severe="api")
            with self.assertRaisesRegex(audit.Refusal, "^high_critical_vulnerability$"):
                instance.run()
            self.assertFalse(instance.report["passed"])
            self.assertEqual(len(instance.report["images"]), 5)
            self.assertEqual(instance.report["images"][0]["highCriticalCount"], 1)

    def test_scanner_failure_and_tag_race_are_failures_not_zero_vulnerabilities(self):
        for option, code in (({"failure": "web"}, "command_failed"),
                             ({"change_tag": "api"}, "image_tag_changed")):
            with tempfile.TemporaryDirectory() as folder, patch.object(audit, "utcnow", return_value=NOW):
                instance = FakeFlow(folder, **option)
                with self.assertRaisesRegex(audit.Refusal, "^" + code + "$"):
                    instance.run()
                self.assertFalse(instance.report["passed"])

    def test_workflow_pins_source_and_disables_download_selection_before_first_go_invocation(self):
        patch_text = Path(__file__).with_name("container-image-audit-workflow.patch").read_text()
        added = "\n".join(line[1:] for line in patch_text.splitlines()[3:] if line.startswith("+"))
        self.assertLess(added.index("export GOTOOLCHAIN=local GOWORK=off GOENV=off"),
                        added.index('"$go_bin" version'))
        self.assertLess(added.index('cd "$tool"'), added.index('"$go_bin" version'))
        self.assertIn(audit.SCANNER_COMMIT, added)
        self.assertIn('tool="$RUNNER_TEMP/accesslobby-image-audit-tool"', added)
        self.assertNotIn("curl", added)
        self.assertNotIn("setup-go", added)
        self.assertIn("build -mod=readonly -trimpath -buildvcs=true", added)
        for line in added.splitlines():
            if "env -i" in line:
                for item in ("GOTOOLCHAIN=local", "GOWORK=off", "GOENV=off"):
                    self.assertIn(item, line)


class ExceptionTests(unittest.TestCase):
    TODAY = NOW.date()

    def load(self, entries):
        return audit.load_exceptions({"contract": audit.EXCEPTIONS_CONTRACT, "exceptions": entries}, self.TODAY)

    def test_committed_list_is_valid_today_and_every_entry_is_bounded(self):
        root = Path(__file__).resolve().parents[2]
        raw = audit.read_json(root / audit.EXCEPTIONS_PATH)
        entries = audit.load_exceptions(raw, audit.utcnow().date())
        for entry in entries:
            recorded = datetime.fromisoformat(entry["recorded"]).date()
            expires = datetime.fromisoformat(entry["expires"]).date()
            self.assertLessEqual((expires - recorded).days, audit.MAX_EXCEPTION_DAYS)

    def test_valid_pending_and_approved_entries_load(self):
        loaded = self.load([exception(), exception(id="GHSA-xxph-c9ww-hj94", role="iam",
                            package="com.google.guava:guava", installedVersion="33.6.0-jre", severity="HIGH",
                            reviewer="owner approved 2026-11-27")])
        self.assertEqual(len(loaded), 2)

    def test_expired_entries_fail_even_when_otherwise_valid(self):
        for expires in ("2026-11-28", "2026-11-21"):
            with self.subTest(expires=expires), self.assertRaisesRegex(audit.Refusal, "^image_audit_exception_expired$"):
                self.load([exception(expires=expires)])

    def test_malformed_entries_and_documents_fail(self):
        invalid = [
            exception(expires="2026-12-21"),  # 31 days
            exception(recorded="2026-11-29", expires="2026-12-10"),  # recorded in the future
            exception(recorded="2026-11-20", expires="2026-11-20"),
            exception(expires="2026-13-01"), exception(expires="15/12/2026"), exception(expires=20261215),
            exception(id="CVE-2026-1"), exception(id="cve-2026-12345"), exception(id="CVE-2026-12345 "),
            exception(id="GHSA-0000-0000-0000"), exception(role="database"), exception(severity="MEDIUM"),
            exception(package=""), exception(package="a b"), exception(installedVersion=None),
            exception(justification="too short"), exception(justification="x" * 2001),
            exception(justification="Contains a control character\n" + "x" * 40),
            exception(reviewer=""), exception(reviewer="A Person"), exception(reviewer="owner approved"),
            exception(reviewer="owner approved 2026-11-29"), exception(reviewer="owner approved 2026-11-19"),
        ]
        extra = exception(); extra["note"] = "unexpected"
        missing = exception(); del missing["justification"]
        invalid += [extra, missing, "CVE-2026-12345", None]
        for entry in invalid:
            with self.subTest(entry=entry), self.assertRaisesRegex(audit.Refusal, "^image_audit_exceptions_invalid$"):
                self.load([entry])
        with self.assertRaisesRegex(audit.Refusal, "^image_audit_exceptions_invalid$"):
            self.load([exception(), exception(justification="A second justification for the very same finding key.")])
        for document in ({}, [], {"contract": audit.EXCEPTIONS_CONTRACT}, {"contract": "other", "exceptions": []},
                         {"contract": audit.EXCEPTIONS_CONTRACT, "exceptions": {}},
                         {"contract": audit.EXCEPTIONS_CONTRACT, "exceptions": [], "extra": True},
                         {"contract": audit.EXCEPTIONS_CONTRACT, "exceptions": [exception()] * 201}):
            with self.subTest(document=str(document)[:60]), self.assertRaisesRegex(audit.Refusal, "^image_audit_exceptions_invalid$"):
                audit.load_exceptions(document, self.TODAY)

    def test_only_exact_role_id_package_version_and_severity_are_waived(self):
        def images():
            return [audit.sanitize_report(report(severity="CRITICAL"), "api", IMAGE, {("jose", "6.2.12")}, NOW, NOW),
                    audit.sanitize_report(report(role="iam", severity="HIGH"), "iam", IMAGE,
                                          {("org.keycloak:keycloak-core", "26.8.4")}, NOW, NOW)]
        exact = self.load([exception()])
        observed = images()
        unwaived, summary = audit.apply_exceptions(observed, exact)
        self.assertEqual(unwaived, 1)
        self.assertEqual([item["unwaivedHighCriticalCount"] for item in observed], [0, 1])
        self.assertEqual(observed[0]["highCriticalCount"], 1)
        self.assertEqual(observed[0]["results"][1]["vulnerabilities"][0]["exception"]["reviewer"], audit.REVIEW_PENDING)
        self.assertTrue(summary["ownerApprovalPending"])
        self.assertEqual(len(summary["applied"]), 1)
        self.assertEqual(summary["unused"], [])
        for change in ({"role": "web"}, {"id": "CVE-2026-54321"}, {"package": "pg"},
                       {"installedVersion": "6.2.11"}, {"severity": "HIGH"}):
            with self.subTest(change=change):
                unwaived, summary = audit.apply_exceptions(images(), self.load([exception(**change)]))
                self.assertEqual(unwaived, 2)
                self.assertEqual(summary["applied"], [])
                self.assertEqual(len(summary["unused"]), 1)
        approved = self.load([exception(reviewer="owner approved 2026-11-25")])
        self.assertFalse(audit.apply_exceptions(images(), approved)[1]["ownerApprovalPending"])

    def test_flow_passes_only_with_matching_valid_entry_and_reports_it(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(audit, "utcnow", return_value=NOW):
            instance = FakeFlow(folder, severe="api", exceptions=[exception()])
            instance.run()
            self.assertTrue(instance.report["passed"])
            self.assertEqual(instance.report["images"][0]["highCriticalCount"], 1)
            self.assertEqual(instance.report["images"][0]["unwaivedHighCriticalCount"], 0)
            self.assertTrue(instance.report["auditExceptions"]["ownerApprovalPending"])
        with tempfile.TemporaryDirectory() as folder, patch.object(audit, "utcnow", return_value=NOW):
            instance = FakeFlow(folder, severe="web", exceptions=[exception()])
            with self.assertRaisesRegex(audit.Refusal, "^high_critical_vulnerability$"):
                instance.run()
            self.assertEqual(len(instance.report["auditExceptions"]["unused"]), 1)

    def test_flow_refuses_expired_malformed_or_missing_list_before_any_scan(self):
        cases = (({"exceptions": [exception(expires="2026-11-28")]}, "image_audit_exception_expired"),
                 ({"document": "{not json"}, "image_audit_exceptions_invalid"),
                 ({"document": '{"contract": "%s", "exceptions": [], "exceptions": []}' % audit.EXCEPTIONS_CONTRACT},
                  "image_audit_exceptions_invalid"),
                 ({"missing": True}, "image_audit_exceptions_invalid"))
        for option, code in cases:
            with self.subTest(code=code, option=str(option)[:40]), tempfile.TemporaryDirectory() as folder, \
                    patch.object(audit, "utcnow", return_value=NOW):
                instance = FakeFlow(folder, severe="api")
                target = Path(folder) / audit.EXCEPTIONS_PATH
                if option.get("missing"):
                    target.unlink()
                else:
                    write_exceptions(folder, option.get("exceptions", []), document=option.get("document"))
                with self.assertRaisesRegex(audit.Refusal, "^" + code + "$"):
                    instance.run()
                self.assertEqual([args for args in instance.calls if "--output" in args], [])
                self.assertFalse(instance.report["passed"])


if __name__ == "__main__":
    unittest.main()
