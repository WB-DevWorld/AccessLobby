import unittest

import staging_candidate as candidate

SOURCE = "a" * 40
TREE = "b" * 40
DIGEST = "sha256:" + "1" * 64


class CandidateTest(unittest.TestCase):
    def setUp(self):
        repo = {"full_name": candidate.publication.REPOSITORY, "id": 4}
        self.run = {"repository": repo.copy(), "head_repository": repo.copy(), "head_branch": "main",
                    "name": "Publish immutable images", "event": "workflow_run",
                    "path": ".github/workflows/publish.yml", "head_sha": SOURCE,
                    "status": "completed", "conclusion": "success", "id": 22, "run_attempt": 2}
        self.identity = {
            "contract": "accesslobby.published-release-identity.v1",
            "publication": {"appPublisher": {"runId": 22, "attempt": 2}},
            "auditPassed": True, "promotionAuthorized": False, "liveIamSelected": False,
            "sourceSha": SOURCE, "sourceTree": TREE, "auditReportSha256": "1" * 64,
            "images": [{"role": role, "reference": repo + "@" + DIGEST, "imageId": DIGEST,
                        "manifest": {"platform": "linux/amd64", "kind": "single-manifest", "configDigest": DIGEST}}
                       for role, repo in candidate.publication.REPOSITORIES.items()],
        }

    def verify(self):
        candidate.verify(self.identity, self.run, SOURCE, TREE, 22, 2)

    def test_current_publisher(self):
        self.verify()

    def test_rejects_other_repository_or_workflow_and_unsuccessful_or_stale_publisher(self):
        for key, value in (("head_repository", {"full_name": "other/AccessLobby", "id": 4}),
                           ("event", "pull_request"), ("head_branch", "feature"), ("run_attempt", 1),
                           ("head_sha", "c" * 40), ("conclusion", "cancelled"), ("id", 21),
                           ("path", ".github/workflows/other.yml")):
            with self.subTest(key=key):
                self.setUp()
                self.run[key] = value
                with self.assertRaises(candidate.scanner.Refusal):
                    self.verify()

    def test_refuses_stale_or_unaudited_identity(self):
        for key, value in (("sourceSha", "c" * 40), ("sourceTree", "d" * 40), ("auditPassed", False),
                           ("promotionAuthorized", True), ("liveIamSelected", True),
                           ("publication", {"appPublisher": {"runId": 22, "attempt": 1}})):
            with self.subTest(key=key):
                self.setUp()
                self.identity[key] = value
                with self.assertRaises(candidate.scanner.Refusal):
                    self.verify()

    def test_refuses_wrong_platform_or_unrelated_runtime_image(self):
        self.identity["images"][0]["manifest"]["platform"] = "linux/arm64"
        with self.assertRaises(candidate.scanner.Refusal):
            self.verify()
        self.setUp()
        self.identity["images"][0]["imageId"] = "sha256:" + "2" * 64
        with self.assertRaises(candidate.scanner.Refusal):
            self.verify()

    def test_refuses_duplicate_or_mutable_image(self):
        images = self.identity["images"]
        images[0] = images[1]
        with self.assertRaises(candidate.scanner.Refusal):
            self.verify()
        self.setUp()
        self.identity["images"][0]["reference"] = "ghcr.io/wb-devworld/accesslobby-api:latest"
        with self.assertRaises(candidate.scanner.Refusal):
            self.verify()


if __name__ == "__main__":
    unittest.main()
