import concurrent.futures
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

import release_evidence as evidence


class ReleaseEvidenceTests(unittest.TestCase):
    source, tree = "a" * 40, "b" * 40

    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        pub = {"appPublisher": {"runId": 19, "attempt": 1}}
        rows = [{"role": role, "publishedReference": f"ref-{role}", "imageId": role, "manifest": {"kind": "index"}}
                for role in ("api", "web", "iam", "iam-gateway", "reference-consumer")]
        ids = [{"role": r["role"], "reference": r["publishedReference"], "imageId": r["imageId"], "manifest": r["manifest"]}
               for r in rows]
        self.audit = {"contract": "accesslobby.published-container-image-audit.v1",
                      "sourceCommit": self.source, "passed": True, "publishedImageMapping": rows,
                      "publication": {**pub, "repository": "WB-DevWorld/AccessLobby", "sourceSha": self.source}}
        self.write("audit-report.json", self.audit)
        checksum = hashlib.sha256((self.root / evidence.FILES["audit-report.json"]).read_bytes()).hexdigest()
        self.identity = {"contract": "accesslobby.published-release-identity.v1", "sourceSha": self.source,
                         "sourceTree": self.tree, "auditPassed": True, "promotionAuthorized": False,
                         "liveIamSelected": False, "publication": pub, "auditReportSha256": checksum, "images": ids}
        self.fixtures = {"contract": "accesslobby.deployment-inspection-ci.v1", "passed": True,
                         "source": self.source, "tree": self.tree, "hostRolloutAccepted": False,
                         "productionReady": False, "liveChanges": False}
        self.write("release-identity.json", self.identity)
        self.write("fixture-report.json", self.fixtures)
        self.remote = self.root / "remote.git"
        subprocess.run(["git", "init", "--bare", "--quiet", str(self.remote)], check=True)

    def write(self, key, value):
        path = self.root / evidence.FILES[key]
        path.parent.mkdir(exist_ok=True)
        path.write_bytes((json.dumps(value) + "\n").encode())

    def packet(self, attempt="1"):
        return evidence.packet(self.root, self.source, self.tree, "19", attempt)

    def test_complete_packet_survives_and_retry_is_idempotent(self):
        prefix, files = self.packet()
        first = evidence.append_packet(str(self.remote), prefix, files)
        self.assertEqual(first, evidence.append_packet(str(self.remote), prefix, files))
        for name, raw in files.items():
            copy = subprocess.check_output(["git", "-C", str(self.remote), "show", f"{first}:{prefix}/{name}"])
            self.assertEqual(copy, raw)
        with self.assertRaisesRegex(ValueError, "refusing to replace"):
            evidence.append_packet(str(self.remote), prefix, {**files, "fixture-report.json": b"changed"})

    def test_concurrent_packets_both_persist(self):
        prefix, files = self.packet()
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            results = [pool.submit(evidence.append_packet, str(self.remote), p, files)
                       for p in (prefix, prefix + "0")]
            for result in results:
                result.result()
        names = subprocess.check_output(["git", "-C", str(self.remote), "ls-tree", "--name-only", "-r", evidence.REF])
        self.assertEqual(len(names.splitlines()), 2 * len(files))

    def test_rejects_mixed_attempt_audit_bytes_and_host_acceptance(self):
        with self.assertRaisesRegex(ValueError, "attempt"):
            self.packet(attempt="2")
        self.write("fixture-report.json", {**self.fixtures, "hostRolloutAccepted": True})
        with self.assertRaisesRegex(ValueError, "Fixture"):
            self.packet()
        self.write("audit-report.json", {**self.audit, "extra": 1})
        with self.assertRaisesRegex(ValueError, "Audit bytes"):
            self.packet()

    def test_rejects_descriptor_from_a_different_publication(self):
        self.identity["images"][0]["reference"] = "different"
        self.write("release-identity.json", self.identity)
        with self.assertRaisesRegex(ValueError, "audited mapping"):
            self.packet()

    def test_rejects_untrusted_path_and_missing_evidence(self):
        with self.assertRaisesRegex(ValueError, "Invalid run or attempt"):
            self.packet(attempt="../1")
        (self.root / evidence.FILES["fixture-report.json"]).unlink()
        with self.assertRaisesRegex(ValueError, "Invalid publisher file"):
            self.packet()
