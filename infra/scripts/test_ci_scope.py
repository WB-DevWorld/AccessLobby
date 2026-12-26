"""ci_scope.py skips tests only on proof; every doubt runs all of them (DEL-003)."""
import copy
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest
import urllib.error

import ci_scope

ROOT = Path(__file__).resolve().parents[2]
CI = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
SHA, OTHER = "a" * 40, "b" * 40
PUSH = {"GITHUB_REPOSITORY": "WB-DevWorld/AccessLobby", "GITHUB_RUN_ATTEMPT": "1",
        "GITHUB_EVENT_NAME": "push", "GITHUB_REF": "refs/heads/main", "GITHUB_SHA": SHA}
PULL = {**PUSH, "GITHUB_EVENT_NAME": "pull_request", "GITHUB_REF": "refs/pull/7/merge", "PR_NUMBER": "7", "PR_HEAD_SHA": SHA}


def queue_run(**change):
    repository = {"full_name": "WB-DevWorld/AccessLobby"}
    return {"id": 50, "path": ".github/workflows/ci.yml", "event": "merge_group", "head_sha": SHA,
            "head_branch": "gh-readonly-queue/main/pr-7-" + OTHER, "status": "completed", "conclusion": "success",
            "repository": repository, "head_repository": repository, **change}


def queue_jobs():
    jobs = [{"name": name, "status": "completed", "conclusion": "success", "run_id": 50, "head_sha": SHA}
            for name in sorted(ci_scope.JOBS)]
    return jobs + [{**jobs[0], "name": "ci-scope", "conclusion": "skipped"}]


class FakeApi:
    def __init__(self, runs=None, jobs=None, files=None, head=SHA, changed=None, totals=None, error=None):
        self.runs = [queue_run()] if runs is None else runs
        self.jobs = queue_jobs() if jobs is None else jobs
        self.files = files or []
        self.head, self.changed = head, len(self.files) if changed is None else changed
        self.totals, self.error, self.calls = totals or {}, error, []

    def get(self, path, query=None):
        self.calls.append(path)
        if self.error:
            raise self.error
        if path == "/actions/runs":
            return {"total_count": self.totals.get("runs", len(self.runs)), "workflow_runs": copy.deepcopy(self.runs)}
        if path == "/actions/runs/50/jobs":
            return {"total_count": self.totals.get("jobs", len(self.jobs)), "jobs": self.jobs}
        if path == "/pulls/7":
            return {"head": {"sha": self.head}, "changed_files": self.changed}
        start = 100 * (query["page"] - 1)
        return self.files[start:start + 100]


def decide(env, api):
    return ci_scope.decide(env, api, sleep=lambda _: None)


class ReuseTests(unittest.TestCase):
    def full(self, api, env=PUSH):
        mode, reason = decide(env, api)
        self.assertEqual(mode, "full", reason)
        self.assertTrue(reason)

    def test_the_exact_commit_that_passed_in_the_queue_is_not_tested_again(self):
        self.assertEqual(decide(PUSH, FakeApi())[0], "reuse")

    def test_any_difference_in_the_run_tests_everything(self):
        other = {"full_name": "someone/AccessLobby"}
        for change in ({"head_sha": OTHER}, {"path": ".github/workflows/other.yml"}, {"event": "push"},
                       {"event": "pull_request"}, {"head_branch": "main"}, {"head_branch": "gh-readonly-queue/other/pr-7"},
                       {"repository": other}, {"head_repository": other}, {"head_repository": None},
                       {"conclusion": "failure"}, {"conclusion": "cancelled"}, {"conclusion": None},
                       {"status": "in_progress", "conclusion": None}, {"id": "none"}):
            with self.subTest(change=change):
                self.full(FakeApi(runs=[queue_run(**change)]))

    def test_no_run_or_more_than_one_tests_everything(self):
        self.full(FakeApi(runs=[]))
        self.full(FakeApi(runs=[queue_run(), queue_run(id=51)]))
        self.full(FakeApi(totals={"runs": 2}))

    def test_every_required_job_must_have_passed(self):
        for name in ci_scope.JOBS:
            for conclusion in ("failure", "cancelled", "skipped", "neutral", None):
                jobs = queue_jobs()
                next(job for job in jobs if job["name"] == name)["conclusion"] = conclusion
                with self.subTest(name=name, conclusion=conclusion):
                    self.full(FakeApi(jobs=jobs))
            with self.subTest(missing=name):
                self.full(FakeApi(jobs=[job for job in queue_jobs() if job["name"] != name]))

    def test_an_unknown_repeated_or_foreign_job_tests_everything(self):
        first = queue_jobs()[0]
        self.full(FakeApi(jobs=queue_jobs() + [{**first, "name": "new-job"}]))
        self.full(FakeApi(jobs=queue_jobs() + [first]))
        self.full(FakeApi(totals={"jobs": 20}))
        for change in ({"run_id": 51}, {"head_sha": OTHER}, {"status": "in_progress"}):
            with self.subTest(change=change):
                self.full(FakeApi(jobs=[{**first, **change}] + queue_jobs()[1:]))

    def test_waits_a_little_for_the_queue_run_to_be_marked_finished(self):
        api = FakeApi(runs=[queue_run(status="in_progress", conclusion=None)])
        waits = []

        def sleep(seconds):
            waits.append(seconds)
            if len(waits) == 2:
                api.runs = [queue_run()]
        self.assertEqual(ci_scope.decide(PUSH, api, sleep=sleep)[0], "reuse")
        self.assertEqual(len(waits), 2)

    def test_waits_a_little_for_the_last_job_to_be_marked_finished(self):
        for finishes, mode in ((True, "reuse"), (False, "full")):
            api, naps = FakeApi(), []
            last = next(job for job in api.jobs if job["name"] == "verify")
            last.update(status="in_progress", conclusion=None)

            def sleep(seconds):
                naps.append(seconds)
                if finishes and len(naps) == 2:
                    last.update(status="completed", conclusion="success")
            self.assertEqual(ci_scope.decide(PUSH, api, sleep=sleep)[0], mode)
            self.assertEqual(len(naps), 2 if finishes else ci_scope.ATTEMPTS - 1)

    def test_a_failed_job_is_not_waited_for(self):
        api, naps = FakeApi(), []
        api.jobs[0]["conclusion"] = "failure"
        self.assertEqual(ci_scope.decide(PUSH, api, sleep=naps.append)[0], "full")
        self.assertEqual(naps, [])

    def test_unreadable_answers_test_everything(self):
        for error in (OSError("network"), ValueError("not JSON"),
                      urllib.error.HTTPError("https://api.github.com", 403, "refused", {}, None)):
            with self.subTest(error=error):
                self.full(FakeApi(error=error))
        self.full(FakeApi(runs=[{}]))
        self.full(FakeApi(runs=["text"]))
        self.full(FakeApi(jobs=[None]))

    def test_other_places_and_a_rerun_test_everything(self):
        for change in ({"GITHUB_REF": "refs/heads/other"}, {"GITHUB_SHA": "short"}, {"GITHUB_REPOSITORY": "someone/fork"},
                       {"GITHUB_RUN_ATTEMPT": "2"}, {"GITHUB_EVENT_NAME": "merge_group"}, {"GITHUB_EVENT_NAME": "workflow_dispatch"}):
            with self.subTest(change=change):
                self.full(FakeApi(), {**PUSH, **change})


class DocumentTests(unittest.TestCase):
    def mode(self, paths, env=PULL, **options):
        files = [{"filename": path, "status": "modified"} if isinstance(path, str) else path for path in paths]
        return decide(env, FakeApi(files=files, **options))[0]

    def test_documentation_only_is_light(self):
        self.assertEqual(self.mode(["docs/handoff/STATUS.md", "docs/handoff/decisions/DEL-003.md", "docs/adr/036-a.md",
                                    "docs/runbooks/a.md", "docs/ui/EXPERIENCE-AUDIT.md", "README.md", "AGENTS.md", "SECURITY.md",
                                    "PROJECT_KNOWLEDGE_INDEX.md"]), "light")
        self.assertEqual(self.mode([f"docs/adr/{n}.md" for n in range(150)]), "light")

    def test_any_other_file_tests_everything(self):
        for path in ("apps/api/src/main.ts", "docs/production-readiness/active-work.json", "docs/legal/terms-of-service.md",
                     "docs/qa/a.md", "docs/a.md", "docs/handoff/run.py", "docs/handoff/a.md.py", "apps/web/README.md",
                     "docs/handoff/../../apps/a.md", "docs/handoff/a.md\n", ".github/workflows/ci.yml", "CURRENT-WORK.md",
                     "infra/toolchains/image-scanner.sha256"):
            with self.subTest(path=path):
                self.assertEqual(self.mode(["docs/handoff/STATUS.md", path]), "full")

    def test_a_file_moved_out_of_the_code_tests_everything(self):
        moved = {"filename": "docs/handoff/a.md", "previous_filename": "apps/api/a.md", "status": "renamed"}
        self.assertEqual(self.mode([moved]), "full")
        self.assertEqual(self.mode([{**moved, "previous_filename": "docs/adr/a.md"}]), "light")
        self.assertEqual(self.mode([{"filename": "docs/handoff/a.md", "status": "renamed"}]), "full")

    def test_an_incomplete_or_stale_answer_tests_everything(self):
        good = ["docs/handoff/STATUS.md"]
        self.assertEqual(self.mode(good), "light")
        self.assertEqual(self.mode(good, changed=2), "full")
        self.assertEqual(self.mode([], changed=0), "full")
        self.assertEqual(self.mode(good, changed=ci_scope.MAX_FILES + 1), "full")
        self.assertEqual(self.mode(good, head=OTHER), "full")
        self.assertEqual(self.mode(good, env={**PULL, "PR_NUMBER": ""}), "full")
        self.assertEqual(self.mode(good, env={**PULL, "PR_HEAD_SHA": ""}), "full")
        self.assertEqual(self.mode(good, error=OSError("network")), "full")
        self.assertEqual(self.mode(good, env={**PULL, "GITHUB_RUN_ATTEMPT": "2"}), "full")

    def test_other_workflows_ignore_the_same_paths(self):
        for name in ("codeql.yml", "keycloak-theme.yml"):
            text = (ROOT / ".github/workflows" / name).read_text(encoding="utf-8")
            listed = re.findall(r"'([^']+)'", re.search(r"paths-ignore: \[(.*)\]", text)[1])
            self.assertEqual(text.count("paths-ignore"), 1)
            for pattern in listed:
                with self.subTest(name=name, pattern=pattern):
                    self.assertRegex(pattern.replace("**.md", "folder/a.md"), ci_scope.DOCUMENTS)


class WorkflowTests(unittest.TestCase):
    HEAVY = {"verify", "iam-smoke", "native-postgres-inspection", "private-iam-console"}
    ALL = HEAVY | {"fast-checks", "quality-gate"}

    def jobs(self):
        parts = re.split(r"(?m)^  ([a-z-]+):\n", CI[CI.index("\njobs:\n"):])
        return dict(zip(parts[1::2], parts[2::2]))

    def test_the_proof_covers_every_job_in_the_workflow(self):
        names = {(re.search(r"(?m)^    name: (.+)$", body) or [None, job])[1] for job, body in self.jobs().items()}
        self.assertEqual(names, ci_scope.JOBS | {ci_scope.SCOPE_JOB})

    def test_jobs_are_skipped_only_by_an_explicit_answer(self):
        for job, body in self.jobs().items():
            condition = (re.search(r"(?m)^    if: (.+)$", body) or [None, ""])[1]
            with self.subTest(job=job):
                if job in self.HEAVY:
                    self.assertEqual(condition, "${{ !cancelled() && needs.ci-scope.outputs.mode != 'reuse' && needs.ci-scope.outputs.mode != 'light' }}")
                elif job in self.ALL:
                    self.assertEqual(condition, "${{ !cancelled() && needs.ci-scope.outputs.mode != 'reuse' }}")
                elif job == "ci-scope":
                    self.assertEqual(condition, "github.event_name != 'merge_group'")

    @unittest.skipUnless(shutil.which("jq"), "jq is not installed")
    def test_the_required_check_accepts_only_the_skips_that_were_allowed(self):
        body = self.jobs()["merge-gate"]
        needs = {item.strip() for item in re.search(r"needs: \[(.+)\]", body)[1].split(",")}
        self.assertEqual(needs, self.ALL | {"ci-scope", "release-slot"})
        script = "set -e\n" + re.search(r"(?s)        run: \|\n(.*)", body)[1]

        def passes(event, mode, skipped=(), scope="success", **changed):
            results = {job: {"result": "skipped" if job in skipped else "success"} for job in needs}
            results["ci-scope"] = {"result": scope}
            for job, result in changed.items():
                results[job.replace("_", "-")] = {"result": result}
            environment = {"PATH": os.environ["PATH"], "JOB_RESULTS": json.dumps(results), "EVENT": event, "MODE": mode}
            return subprocess.run(["bash", "-c", script], env=environment, capture_output=True).returncode == 0

        slot = {"release-slot"}
        self.assertTrue(passes("push", "reuse", self.ALL | slot))
        self.assertTrue(passes("pull_request", "light", self.HEAVY | slot))
        self.assertTrue(passes("pull_request", "full", slot))
        self.assertTrue(passes("push", "", slot, scope="failure"))
        self.assertTrue(passes("merge_group", "", scope="skipped"))
        for event, mode, skipped in (("push", "", self.ALL | slot), ("push", "full", self.HEAVY | slot), ("push", "light", self.HEAVY | slot),
                                     ("pull_request", "reuse", self.ALL | slot), ("pull_request", "light", self.ALL | slot),
                                     ("pull_request", "full", {"verify"} | slot), ("merge_group", "reuse", self.ALL),
                                     ("merge_group", "light", self.HEAVY), ("merge_group", "", slot)):
            with self.subTest(event=event, mode=mode, skipped=skipped):
                self.assertFalse(passes(event, mode, skipped))
        for result in ("failure", "cancelled"):
            self.assertFalse(passes("pull_request", "light", {"iam-smoke"} | slot, verify=result))
            self.assertFalse(passes("push", "reuse", slot, iam_smoke=result))
            self.assertFalse(passes("merge_group", "", release_slot=result))

    def test_the_answer_reaches_the_workflow(self):
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / "output"
            env = {**PUSH, "GITHUB_OUTPUT": str(output)}
            self.assertEqual(ci_scope.main(env, FakeApi(), io.StringIO()), 0)
            self.assertEqual(ci_scope.main(env, FakeApi(runs=[]), io.StringIO()), 0)
            self.assertEqual(output.read_text(), "mode=reuse\nmode=full\n")


if __name__ == "__main__":
    unittest.main()
