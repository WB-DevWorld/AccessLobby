import hashlib
import json
import unittest

from release_evidence import REF
from verify_retained_release import newest, verify


SOURCE, SOURCE_TREE = "a" * 40, "b" * 40
HEAD, ROOT_TREE, RELEASES_TREE = "c" * 40, "d" * 40, "e" * 40


def directory(path):
    return {"path": path, "type": "tree", "mode": "040000"}


def retained_files(run, attempt):
    publisher = {"appPublisher": {"runId": run, "attempt": attempt}}
    images = [{"role": role, "reference": f"ref-{role}", "imageId": role, "manifest": {"kind": "index"}}
              for role in ("api", "web", "iam", "iam-gateway", "reference-consumer")]
    mapping = [{"role": image["role"], "publishedReference": image["reference"],
                "imageId": image["imageId"], "manifest": image["manifest"]} for image in images]
    audit = json.dumps({"contract": "accesslobby.published-container-image-audit.v1", "sourceCommit": SOURCE,
                        "passed": True, "publishedImageMapping": mapping,
                        "publication": {**publisher, "repository": "WB-DevWorld/AccessLobby", "sourceSha": SOURCE}})
    identity = json.dumps({"contract": "accesslobby.published-release-identity.v1", "sourceSha": SOURCE,
                           "sourceTree": SOURCE_TREE, "auditPassed": True, "promotionAuthorized": False,
                           "liveIamSelected": False, "publication": publisher, "images": images,
                           "auditReportSha256": hashlib.sha256(audit.encode()).hexdigest()})
    fixtures = json.dumps({"contract": "accesslobby.deployment-inspection-ci.v1", "passed": True,
                           "source": SOURCE, "tree": SOURCE_TREE, "hostRolloutAccepted": False,
                           "productionReady": False, "liveChanges": False})
    return {"release-identity.json": identity.encode(), "audit-report.json": audit.encode(),
            "fixture-report.json": fixtures.encode()}


class RetainedReleaseTests(unittest.TestCase):
    def setUp(self):
        self.entries = [directory(SOURCE)]
        self.responses = {
            "ref/heads/delivery/published-evidence": {"ref": REF, "object": {"type": "commit", "sha": HEAD}},
            "commits/" + HEAD: {"sha": HEAD, "tree": {"sha": ROOT_TREE}},
            "commits/" + SOURCE: {"sha": SOURCE, "tree": {"sha": SOURCE_TREE}},
            "trees/" + ROOT_TREE: {"sha": ROOT_TREE, "truncated": False,
                                    "tree": [{**directory("releases"), "sha": RELEASES_TREE}, directory("history")]},
            "trees/" + RELEASES_TREE + "?recursive=1": {"sha": RELEASES_TREE, "truncated": False, "tree": self.entries},
        }
        self.reads = []

    def read(self, route, **kwargs):
        self.reads.append((route, kwargs))
        return self.responses[route]

    def add(self, run, attempt, missing=None):
        base = f"{SOURCE}/{run}"
        if directory(base) not in self.entries:
            self.entries.append(directory(base))
        path = f"{base}/{attempt}"
        self.entries.append(directory(path))
        blobs = {}
        for name, blob in retained_files(run, attempt).items():
            if name == missing:
                continue
            sha = hashlib.sha1(f"blob {len(blob)}\0".encode() + blob).hexdigest()
            self.entries.append({"path": f"{path}/{name}", "type": "blob", "mode": "100644",
                                 "sha": sha, "size": len(blob)})
            blobs[name] = sha
            self.responses["blobs/" + sha] = blob
        return blobs

    def test_numeric_order_verifies_only_the_selected_packet(self):
        self.add(10, 9)
        blobs = self.add(10, 10)
        self.add(9, 99)
        self.assertTrue(verify(self.read).endswith(f"/{HEAD}/releases/{SOURCE}/10/10"))
        read_blobs = {route.removeprefix("blobs/") for route, _ in self.reads if route.startswith("blobs/")}
        self.assertEqual(read_blobs, set(blobs.values()))
        self.assertTrue(all(kwargs.get("raw") for route, kwargs in self.reads if route.startswith("blobs/")))

    def test_incomplete_newest_attempt_or_run_refuses_older_evidence(self):
        self.add(10, 9)
        self.add(10, 10, missing="fixture-report.json")
        with self.assertRaisesRegex(ValueError, "Newest publisher run 10 attempt 10 has an incomplete packet"):
            verify(self.read)
        self.add(11, 1, missing="release-identity.json")
        with self.assertRaisesRegex(ValueError, "Newest publisher run 11 attempt 1 has an incomplete packet"):
            verify(self.read)
        self.assertFalse(any(route.startswith("blobs/") for route, _ in self.reads))

    def test_retained_git_blob_substitution_refused(self):
        blobs = self.add(10, 1)
        archive_route = "blobs/" + blobs["audit-report.json"]
        self.responses[archive_route] = self.responses[archive_route].replace(b'"passed": true', b'"passed": null')
        with self.assertRaisesRegex(ValueError, "differs from its committed Git identity"):
            verify(self.read)

    def test_git_consistent_packet_with_wrong_source_tree_refused(self):
        self.add(10, 1)
        self.responses["commits/" + SOURCE]["tree"]["sha"] = "f" * 40
        with self.assertRaisesRegex(ValueError, "Release identity does not match"):
            verify(self.read)

    def test_historical_report_or_truncated_tree_refused(self):
        root_tree = self.responses["trees/" + ROOT_TREE]
        root_tree["tree"] = [directory("history")]
        with self.assertRaisesRegex(ValueError, "No machine-readable publication yet"):
            verify(self.read)
        root_tree["truncated"] = True
        with self.assertRaisesRegex(ValueError, "Incomplete ledger tree"):
            verify(self.read)

    def test_symlink_and_unknown_member_refused(self):
        self.add(10, 1)
        self.entries[-1]["mode"] = "120000"
        with self.assertRaisesRegex(ValueError, "Invalid release blob type or size"):
            newest(self.entries)
        self.entries[-1]["path"] = f"{SOURCE}/10/1/extra.json"
        with self.assertRaisesRegex(ValueError, "incomplete packet"):
            newest(self.entries)
