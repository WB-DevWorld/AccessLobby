from itertools import product
from pathlib import Path
import re
import unittest


WORKFLOW = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "promote-staging.yml"


def job(name, text):
    marker = f"\n  {name}:\n"
    start = text.index(marker)
    rest = text[start + len(marker):]
    end = len(rest)
    for other in ("candidate", "qualify-private", "pin", "install", "sign-in", "report"):
        if other == name:
            continue
        found = rest.find(f"\n  {other}:\n")
        if found != -1:
            end = min(end, found)
    return rest[:end]


def condition(block):
    """Read the first job or step condition, including folded YAML lines."""
    match = re.search(r"^ +if: (?:>-\n((?:      [^\n]+\n)+)|([^\n]+))", block, re.M)
    return " ".join((match[1] or match[2]).split())


def selected(predicate, event, qualify, promote, enabled, current):
    """Model only the workflow's boolean terms. Unknown terms fail the test."""
    values = {
        "github.event_name == 'workflow_dispatch'": event == "workflow_dispatch",
        "github.event_name == 'workflow_run'": event == "workflow_run",
        "inputs.qualify_private": qualify,
        "!inputs.qualify_private": not qualify,
        "inputs.promote": promote,
        "!inputs.promote": not promote,
        "vars.ACCESSLOBBY_STAGING_CD_ENABLED == 'true'": enabled,
        "needs.candidate.outputs.source != ''": current,
        "True": True, "False": False,
    }

    def clause(text):
        return any(all(values[term] for term in group.split(" && ")) for group in text.split(" || "))

    # Reduce the innermost parentheses first, without executing workflow text.
    for _ in range(predicate.count("(")):
        predicate = re.sub(r"\(([^()]+)\)", lambda m: str(clause(m[1])), predicate, count=1)
    return clause(predicate)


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

    def test_manual_modes_automatic_promotion_and_stale_candidates(self):
        candidate = job("candidate", self.text)
        reject = candidate.split("    steps:\n", 1)[1].split("      - uses:", 1)[0]
        self.assertIn("exit 1", reject)
        self.assertNotIn("continue-on-error", reject)
        self.assertIn("github.ref == 'refs/heads/main'", candidate)
        self.assertIn("needs: [candidate, pin]", job("install", self.text))
        guards = [condition(reject), condition(self.job), condition(job("pin", self.text)),
                  condition(job("install", self.text))]
        for event in ("workflow_dispatch", "workflow_run"):
            manual = event == "workflow_dispatch"
            for qualify, promote, enabled, current in product((False, True), repeat=4):
                if not manual and (qualify or promote):
                    continue  # An automatic event has no manual inputs.
                with self.subTest(event=event, qualify=qualify, promote=promote, enabled=enabled, current=current):
                    observed = [selected(guard, event, qualify, promote, enabled, current) for guard in guards]
                    read = current and qualify and not promote
                    write = current and enabled and not qualify and (promote or not manual)
                    self.assertEqual(observed, [qualify and promote, read, write, write])

    def test_staleness_and_artifact_checks_precede_control_plane_credentials(self):
        before, read = self.job.split("      - name: Read the enrolled staging service", 1)
        self.assertNotIn("DOKPLOY_API_KEY", before)
        self.assertNotIn("GH_TOKEN", read)
        self.assertIn("GH_TOKEN", before)
        for check in ("sha256sum --check --status", "git rev-parse HEAD", "git rev-parse 'HEAD^{tree}'",
                      "git/ref/heads/main", "actions/runs/$PUBLISHER_RUN", ".head_sha == $sha",
                      '.status == "completed"', '.conclusion == "success"', "(.run_attempt|tostring) == $attempt"):
            self.assertIn(check, before)
        self.assertNotIn("continue-on-error", self.job)
        self.assertIn("promote_staging.py --qualify-private", read)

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
        for public in (job("candidate", self.text), job("pin", self.text)):
            self.assertNotIn("DOKPLOY_API_KEY", public)
        self.assertIn("DOKPLOY_API_KEY", self.job)
        self.assertIn("DOKPLOY_API_KEY", job("install", self.text))

    def test_installation_uses_a_hosted_runner_and_rechecks_the_candidate_before_the_credential(self):
        install = job("install", self.text)
        self.assertIn("runs-on: ubuntu-latest", install)
        self.assertNotIn("labels: accesslobby-private-staging", install)
        self.assertIn("environment: accesslobby-staging", install)
        self.assertIn("cancel-in-progress: false", install)
        self.assertNotIn("contents: write", install)
        before, apply = install.split("      - name: Back up, install and check", 1)
        self.assertNotIn("DOKPLOY_API_KEY", before)
        self.assertIn("sha256sum --check --status", before)
        self.assertIn("staging_autoinstall.py", apply)

    def test_sign_in_check_follows_an_install_and_holds_no_deployment_key(self):
        check = job("sign-in", self.text)
        self.assertIn("needs: [candidate, install]", check)
        self.assertNotIn("if: ", check.split("steps:", 1)[0])
        self.assertNotIn("DOKPLOY", check)
        self.assertNotIn("environment:", check)
        self.assertNotIn("SYNTHETIC", job("install", self.text) + job("report", self.text))

    def test_report_always_follows_and_only_observes(self):
        report = job("report", self.text)
        self.assertIn("needs: [candidate, qualify-private, pin, install, sign-in]", report)
        self.assertIn("!cancelled() && needs.candidate.result != 'skipped'", report)
        self.assertNotIn("environment:", report)
        self.assertNotIn("secrets.", report)
        self.assertNotIn(": write", report)


if __name__ == "__main__":
    unittest.main()
