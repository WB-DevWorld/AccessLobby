import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import observe_running_images as observer
import promote_staging as release
import release_report as report
from ops_core import OpsError

HERE = Path(__file__).resolve().parent
REPLAY = json.loads((HERE / "fixture_run_50518306905.json").read_bytes())
SOURCE, TREE, OTHER = "a" * 40, "b" * 40, "c" * 40


def receipt(kind, minute, **values):
    return {"contract": report.RECEIPTS[kind], "target": "staging", "source": SOURCE, "tree": TREE,
            "observedAt": f"2026-12-22T01:{minute:02}:00Z", **values}


class ReleaseReportTests(unittest.TestCase):
    def setUp(self):
        self.run_row = {"id": 7, "run_attempt": 1, "path": report.WORKFLOW, "head_branch": "main", "head_sha": SOURCE}
        done = {"status": "completed", "conclusion": "success", "head_sha": SOURCE}
        self.jobs = [{**done, "name": "candidate", "steps": [{"name": report.VERIFY_STEP, "conclusion": "success"}]},
                     {**done, "name": "pin"}, {**done, "name": "install"},
                     {**done, "name": "qualify-private", "conclusion": "skipped"}]
        self.evidence = {
            "installation": receipt("installation", 1, status="installed"),
            "running": receipt("running", 2, status="observed", roles=dict.fromkeys(report.ROLES, "match")),
            "journey": receipt("journey", 3, session="fresh", callback="passed", peerAction="passed")}

    def classify(self, **changes):
        return report.classify(self.run_row, self.jobs, tree=TREE, **{**self.evidence, **changes})

    def verdict(self, **changes):
        return self.classify(**changes)["verdict"]

    def job(self, name):
        return next(row for row in self.jobs if row["name"] == name)

    def test_real_run_with_a_skipped_install_proves_a_candidate_only(self):
        result = report.classify(REPLAY["run"], REPLAY["jobs"])
        self.assertEqual(result["verdict"], "candidate_only")
        self.assertEqual(result["stages"]["installation"], {"state": "skipped", "reason": "job_skipped"})
        self.assertEqual(result["stages"]["sign_in"]["state"], "not_run")
        self.assertIn("not installed", result["headline"])

    def test_complete_evidence_is_verified_and_authorizes_nothing(self):
        result = self.classify()
        self.assertEqual(result["verdict"], "verified")
        self.assertIs(result["authorizesDeployment"], False)

    def test_install_without_a_full_journey_is_pending(self):
        self.assertEqual(self.verdict(journey=None), "journey_pending")
        for change in ({"peerAction": "not_run"}, {"callback": "not_run"}, {"session": "returning"}, {"session": None}):
            with self.subTest(change):
                self.assertEqual(self.verdict(journey={**self.evidence["journey"], **change}), "journey_pending")
        for field in ("callback", "peerAction"):
            self.assertEqual(self.verdict(journey={**self.evidence["journey"], field: "failed"}), "journey_failed")

    def test_missing_repeated_skipped_or_failed_jobs_are_never_verified(self):
        whole = copy.deepcopy(self.jobs)
        for name in ("candidate", "pin", "install"):
            for change in ("missing", "repeated", "skipped", "failure", "in_progress"):
                self.jobs = copy.deepcopy(whole)
                if change == "missing":
                    self.jobs.remove(self.job(name))
                elif change == "repeated":
                    self.jobs.append(self.job(name))
                elif change == "in_progress":
                    self.job(name).update(status="in_progress", conclusion=None)
                else:
                    self.job(name)["conclusion"] = change
                with self.subTest(name=name, change=change):
                    self.assertIn(self.verdict(), ("no_candidate", "candidate_only", "install_failed", "install_unconfirmed"))
                    if name == "install":
                        # Only a skipped install supports "staging was not changed".
                        self.assertEqual(self.verdict() == "candidate_only", change == "skipped")

    def test_green_candidate_job_of_a_superseded_publisher_selected_nothing(self):
        self.job("candidate")["steps"][0]["conclusion"] = "skipped"
        self.assertEqual(self.verdict(), "no_candidate")

    def test_evidence_about_another_release_target_or_time_is_a_mismatch(self):
        for kind in ("installation", "running", "journey"):
            for change in ({"source": OTHER}, {"tree": OTHER}, {"target": "production"}, {"contract": "other"},
                           {"observedAt": "yesterday"}, {"observedAt": "2026-12-22T01:00:00"}):
                with self.subTest(kind=kind, change=change):
                    self.assertEqual(self.verdict(**{kind: {**self.evidence[kind], **change}}), "evidence_mismatch")
        for kind in ("running", "journey"):
            old = {**self.evidence[kind], "observedAt": "2026-12-21T23:00:00Z"}
            self.assertEqual(self.verdict(**{kind: old}), "evidence_mismatch")

    def test_running_images_must_be_read_and_match(self):
        self.assertEqual(self.verdict(running=None), "running_unconfirmed")
        unavailable = receipt("running", 2, status="unavailable", reason="control_plane_http_401")
        self.assertEqual(self.verdict(running=unavailable), "running_unconfirmed")
        for state in ("different", "not_running"):
            roles = {**self.evidence["running"]["roles"], "api": state}
            self.assertEqual(self.verdict(running={**self.evidence["running"], "roles": roles}), "evidence_mismatch")
        self.assertEqual(self.verdict(running={**self.evidence["running"], "roles": {"api": "match"}}), "evidence_mismatch")

    def test_installation_receipt_decides_what_a_green_install_job_means(self):
        self.assertEqual(self.verdict(installation=None), "install_unconfirmed")
        self.assertEqual(self.verdict(installation={**self.evidence["installation"], "status": "superseded"}), "candidate_only")
        self.assertEqual(self.verdict(installation={**self.evidence["installation"], "status": "failed"}), "install_failed")
        self.job("install")["conclusion"] = "failure"
        failed = {**self.evidence["installation"], "status": "failed", "reason": "database_backup_failed"}
        self.assertEqual(self.classify(installation=failed)["stages"]["installation"],
                         {"state": "failed", "reason": "database_backup_failed"})
        self.assertEqual(self.verdict(installation=None), "install_failed")

    def test_private_comparison_is_optional_but_a_stale_or_failed_one_blocks(self):
        checked = {**receipt("qualification", 0, status="passed", candidateSource=SOURCE), "source": None}
        self.assertEqual(self.verdict(qualification=checked), "verified")
        for change in ({"candidateSource": OTHER}, {"target": "production"}, {"status": "failed"}):
            self.assertEqual(self.verdict(qualification={**checked, **change}), "evidence_mismatch")

    def test_other_workflow_branch_or_mixed_jobs_are_refused(self):
        for change in ({"path": ".github/workflows/ci.yml"}, {"head_branch": "other"}, {"head_sha": "short"}):
            result = report.classify({**self.run_row, **change}, self.jobs, tree=TREE, **self.evidence)
            self.assertEqual((result["verdict"], result["source"]), ("evidence_mismatch", None))
        self.job("install")["head_sha"] = OTHER
        self.assertEqual(self.verdict(), "evidence_mismatch")

    def test_downtime_is_reported_beside_the_verdict(self):
        row = {"result": "over_budget", "outages": [{"atMostSeconds": 4}, {"atMostSeconds": 93.5}]}
        downtime = receipt("downtime", 2, surfaces={"api": row, "website": {"result": "secret", "outages": []}})
        result = self.classify(downtime=downtime)
        self.assertEqual(result["verdict"], "verified")
        self.assertEqual(result["downtime"]["api"], {"result": "over_budget", "atMostSeconds": 93.5})
        self.assertEqual(result["downtime"]["website"]["result"], "inconclusive")
        self.assertIn("| API | 93.5 s | over budget |", report.markdown(result))
        stale = self.classify(downtime={**downtime, "source": OTHER})
        self.assertEqual(stale["downtime"]["api"]["result"], "inconclusive")

    def test_nothing_private_from_an_input_reaches_the_report(self):
        secret = "https://dokploy.private.example/key"
        self.evidence["installation"].update(status="failed", reason=secret, composeId=secret)
        self.evidence["running"].update(status="unavailable", reason=secret)
        self.run_row.update(id=secret, display_title=secret)
        result = self.classify()
        self.assertNotIn("dokploy", json.dumps(result) + report.markdown(result))

    def test_command_writes_the_report_and_never_fails_the_run(self):
        with tempfile.TemporaryDirectory() as name:
            work = Path(name)
            (work / "run.json").write_text(json.dumps(REPLAY["run"]))
            (work / "jobs.json").write_text(json.dumps({"jobs": REPLAY["jobs"]}))
            (work / "broken.json").write_text("{")
            command = [sys.executable, str(HERE / "release_report.py"), "--run", str(work / "run.json"),
                       "--jobs", str(work / "jobs.json"), "--installation", "/installation.json",
                       "--output", str(work / "out.json"), "--summary", str(work / "summary.md")]
            done = subprocess.run(command, capture_output=True, text=True, check=True)
            self.assertIn("::warning title=Release proof::Built, not installed.", done.stdout)
            self.assertEqual(json.loads((work / "out.json").read_text())["verdict"], "candidate_only")
            self.assertIn("| Installed | No, skipped |", (work / "summary.md").read_text())
            command[command.index("--jobs") + 1] = str(work / "broken.json")
            subprocess.run(command, capture_output=True, check=True)
            self.assertEqual(json.loads((work / "out.json").read_text())["verdict"], "no_candidate")


class RunningImagesTests(unittest.TestCase):
    def setUp(self):
        self.images = {role: {"reference": "ghcr.io/x/" + role + "@sha256:" + "9" * 64} for role in release.KEYS}
        self.containers = {role: {"Image": row["reference"], "Env": ["SECRET=hidden"],
                                  "Labels": {"com.docker.compose.service": role}} for role, row in self.images.items()}
        self.containers["iam-db"] = {"Image": "postgres", "Labels": {"com.docker.compose.service": "iam-db"}}
        self.states = {}
        self.env = "\n".join(["WEB_BASE_URL=" + release.WEB, "GIT_SHA=" + SOURCE,
                              *(key + "=" + self.images[role]["reference"] for role, key in release.KEYS.items())])

    def read(self, method, params):
        if method == "compose.one":
            return {"composeId": "id", "appName": "app", "env": self.env}
        if method == "docker.getContainersByAppNameMatch":
            return [{"containerId": name, "state": self.states.get(name, "running")} for name in self.containers]
        return {"Config": self.containers[params["containerId"]]}

    def observe(self):
        return observer.observe(self.read, "id", self.images)

    def test_compares_each_running_container_with_the_release(self):
        self.assertEqual(self.observe(), dict.fromkeys(release.KEYS, "match"))
        self.containers["web"]["Image"] = "ghcr.io/x/web@sha256:" + "8" * 64
        self.states["api"] = "exited"
        self.containers["iam-old"] = self.containers["iam"]
        self.assertEqual(self.observe(), {"api": "not_running", "web": "different", "iam": "different", "iam-gateway": "match"})

    def test_refuses_another_target_or_an_empty_list(self):
        with self.assertRaisesRegex(OpsError, "staging_target_mismatch"):
            observer.observe(self.read, "other", self.images)
        self.containers.clear()
        with self.assertRaisesRegex(OpsError, "containers_not_listed"):
            self.observe()


if __name__ == "__main__":
    unittest.main()
