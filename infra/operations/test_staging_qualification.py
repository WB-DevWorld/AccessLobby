import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from ops_core import OpsError
from staging_qualification import verify_qualification

SOURCE = "1" * 40
TREE = "2" * 40
API = "ghcr.io/wb-devworld/accesslobby-api@sha256:" + "a" * 64
WEB = "ghcr.io/wb-devworld/accesslobby-web@sha256:" + "b" * 64


class StagingQualificationTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.recovery = self.root / "recovery.json"
        self.recovery.touch(mode=0o600)
        self.recovery.write_text("test recovery evidence")
        self.attestation = self.root / "qualification.json"
        self.attestation.touch(mode=0o600)
        self.policy = {
            "qualifiedSource": SOURCE, "composeId": "test-service", "environmentId": "test-staging",
            "configurationFingerprint": "f" * 64, "preserve": {"IAM_IMAGE": "test-iam", "IAM_GATEWAY_IMAGE": "test-gateway"},
            "compatibilityEvidence": str(self.attestation), "recoveryEvidence": str(self.recovery),
            "recoveryEvidenceSha256": hashlib.sha256(self.recovery.read_bytes()).hexdigest(),
        }
        self.approval = {
            "contract": "accesslobby.staging-qualification.v1", "target": "staging", "accepted": True,
            "source": SOURCE, "tree": TREE, "composeId": "test-service", "environmentId": "test-staging",
            "configurationFingerprint": self.policy["configurationFingerprint"],
            "retainedPins": self.policy["preserve"], "recoveryEvidenceSha256": self.policy["recoveryEvidenceSha256"],
            "applicationImages": {"api": API, "web": WEB},
        }
        self.images = {"api": {"reference": API}, "web": {"reference": WEB}}

    def seal(self):
        self.attestation.write_text(json.dumps(self.approval))
        self.policy["compatibilityEvidenceSha256"] = hashlib.sha256(self.attestation.read_bytes()).hexdigest()

    def verify(self):
        with patch("staging_qualification.run_tool", return_value=(TREE + "\n").encode()):
            verify_qualification(self.policy, SOURCE, self.images)

    def test_accepts_bound_approval(self):
        self.seal()
        self.verify()

    def test_fails_if_approved_candidate_target_or_status_changes(self):
        for key, value in [("source", "3" * 40), ("tree", "3" * 40), ("composeId", "other"),
                           ("environmentId", "other"), ("configurationFingerprint", "a" * 64),
                           ("accepted", 1), ("retainedPins", {}), ("recoveryEvidenceSha256", "a" * 64)]:
            with self.subTest(key=key), patch.dict(self.approval, {key: value}):
                self.seal()
                with self.assertRaisesRegex(OpsError, "staging_qualification_mismatch"):
                    self.verify()

    def test_refuses_different_publication_of_qualified_source(self):
        self.seal()
        self.images["web"]["reference"] = WEB[:-1] + "c"
        with self.assertRaisesRegex(OpsError, "staging_qualification_images_changed"):
            self.verify()

    def test_refuses_changed_recovery_or_approval_bytes(self):
        self.seal()
        recovery = self.recovery.read_bytes()
        self.recovery.write_bytes(b"different")
        with self.assertRaisesRegex(OpsError, "qualification_evidence_changed"):
            self.verify()
        self.recovery.write_bytes(recovery)
        self.attestation.write_bytes(b"{}")
        with self.assertRaisesRegex(OpsError, "qualification_evidence_changed"):
            self.verify()

    def test_production_requires_a_production_approval(self):
        self.seal()
        with patch("staging_qualification.run_tool", return_value=(TREE + "\n").encode()):
            with self.assertRaisesRegex(OpsError, "staging_qualification_mismatch"):
                verify_qualification(self.policy, SOURCE, self.images, target="production")
        self.approval.update(contract="accesslobby.production-qualification.v1", target="production")
        self.seal()
        with patch("staging_qualification.run_tool", return_value=(TREE + "\n").encode()):
            verify_qualification(self.policy, SOURCE, self.images, target="production")
        with self.assertRaisesRegex(OpsError, "staging_qualification_mismatch"):
            self.verify()


if __name__ == "__main__":
    unittest.main()
