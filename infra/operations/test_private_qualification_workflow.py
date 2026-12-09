import unittest
from pathlib import Path


WORKFLOW = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "promote-staging.yml"


def job(name, text):
    marker = f"\n  {name}:\n"
    start = text.index(marker)
    rest = text[start + len(marker):]
    end = len(rest)
    for other in ("candidate", "qualify-private", "pin", "install", "public-readback"):
        if other == name:
            continue
        found = rest.find(f"\n  {other}:\n")
        if found != -1:
            end = min(end, found)
    return rest[:end]


class PrivateQualificationWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.text = WORKFLOW.read_text(encoding="utf-8")
        self.job = job("qualify-private", self.text)

    def test_manual_dispatch_is_required_and_pull_requests_cannot_start_it(self):
        self.assertNotIn("pull_request:", self.text)
        self.assertIn("workflow_run:", self.text)
        self.assertIn("qualify_private:", self.text)
        self.assertIn("default: false", self.text.split("qualify_private:", 1)[1].split("permissions:", 1)[0])
        self.assertIn("github.event_name == 'workflow_dispatch' && inputs.qualify_private", self.job)
        self.assertNotIn("workflow_run", self.job.split("steps:", 1)[0])
        self.assertNotIn("ACCESSLOBBY_STAGING_CD_ENABLED", self.job)

    def test_job_cannot_pin_or_mutate_and_secrets_stay_in_private_jobs(self):
        self.assertIn("needs: candidate", self.job)
        self.assertNotIn("pin", self.job.split("steps:", 1)[0])
        self.assertIn("timeout-minutes: 10", self.job)
        self.assertIn("contents: read", self.job)
        self.assertIn("actions: read", self.job)
        self.assertNotIn("contents: write", self.job)
        self.assertNotIn("deployments:", self.job)
        for forbidden in ("compose.update", "compose.deploy", "compose.delete", "compose.start", "docker restart", "compose.create"):
            self.assertNotIn(forbidden, self.job)
        self.assertIn("environment: accesslobby-staging", self.job)
        self.assertIn("group: accesslobby-staging-deployment", self.job)
        self.assertIn("labels: accesslobby-private-staging", self.job)
        for public in (job("candidate", self.text), job("pin", self.text), job("public-readback", self.text)):
            self.assertNotIn("DOKPLOY_API_KEY", public)
        self.assertIn("DOKPLOY_API_KEY", self.job)
        self.assertIn("DOKPLOY_API_KEY", job("install", self.text))
        self.assertNotIn("inputs.qualify_private", job("pin", self.text))
        self.assertNotIn("inputs.qualify_private", job("install", self.text))


if __name__ == "__main__":
    unittest.main()
