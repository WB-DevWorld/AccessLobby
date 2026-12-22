"""release_slot.py holds a queue entry until main's newest commit is released (DEL-002)."""
import calendar
import io
import time
import unittest

import release_slot

BASE = "a" * 40
OTHER = "b" * 40
T0 = calendar.timegm(time.strptime("2026-12-22T03:00:00Z", "%Y-%m-%dT%H:%M:%SZ"))


def stamp(seconds):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(T0 + seconds))


def run(sha, event, status="completed", conclusion="success", updated=0, run_id=1):
    return {"id": run_id, "head_sha": sha, "event": event, "status": status,
            "conclusion": conclusion if status == "completed" else None,
            "created_at": stamp(updated - 60), "updated_at": stamp(updated)}


class FakeApi:
    def __init__(self, main=BASE, runs=None, fail=0, compare=None):
        self.main, self.runs, self.fail = main, runs or {}, fail
        self.compare = compare or {"status": "behind", "behind_by": 1}
        self.calls = []

    def get(self, path, query=None):
        self.calls.append((path, query))
        if self.fail:
            self.fail -= 1
            raise OSError("network")
        if path == "/git/ref/heads/main":
            return {"object": {"sha": self.main}}
        if path.startswith("/compare/"):
            return self.compare
        workflow = path.split("/")[3]
        return {"workflow_runs": [r for r in self.runs.get(workflow, []) if r["head_sha"] == query["head_sha"]]}


def full_cycle(**promote):
    return {"ci.yml": [run(BASE, "push", updated=0)],
            "publish.yml": [run(BASE, "workflow_run", updated=600)],
            "promote-staging.yml": [run(BASE, "workflow_run", updated=1200, **promote)]}


class ReleaseSlotTests(unittest.TestCase):
    def check(self, api, now=T0 + 1300, staging_cd=True):
        return release_slot.check(api, BASE, now, staging_cd)

    def test_waits_for_main_to_reach_the_entry_base(self):
        done, reason = self.check(FakeApi(main=OTHER, runs=full_cycle()))
        self.assertFalse(done)
        self.assertIn("reach this entry's base", reason)

    def test_an_entry_built_on_top_of_queued_entries_waits_on_the_same_main(self):
        api = FakeApi(main=OTHER, runs={k: [dict(r, head_sha=OTHER) for r in v] for k, v in full_cycle().items()},
                      compare={"status": "ahead", "behind_by": 0})
        self.assertTrue(release_slot.check(api, BASE, T0 + 1300, True)[0])
        api.runs["promote-staging.yml"][0].update(status="in_progress", conclusion=None)
        self.assertFalse(release_slot.check(api, BASE, T0 + 1300, True)[0])

    def test_a_diverged_base_waits_for_the_queue_to_rebuild(self):
        self.assertFalse(self.check(FakeApi(main=OTHER, runs=full_cycle(), compare={"status": "diverged", "behind_by": 2}))[0])

    def test_a_failing_main_never_locks_the_queue(self):
        # The fix for a broken main must still get in: any finished result ends the wait.
        for workflow, conclusion in (("ci.yml", "failure"), ("ci.yml", "cancelled"), ("publish.yml", "failure"),
                                     ("promote-staging.yml", "failure"), ("promote-staging.yml", "timed_out")):
            runs = full_cycle()
            runs[workflow][0]["conclusion"] = conclusion
            with self.subTest(workflow=workflow, conclusion=conclusion):
                self.assertTrue(self.check(FakeApi(runs=runs), now=T0 + 99999)[0])

    def test_passes_once_the_whole_cycle_finished(self):
        self.assertTrue(self.check(FakeApi(runs=full_cycle()))[0])

    def test_waits_while_any_step_runs(self):
        for workflow in ("ci.yml", "publish.yml", "promote-staging.yml"):
            runs = full_cycle()
            runs[workflow][0].update(status="in_progress", conclusion=None)
            with self.subTest(workflow=workflow):
                self.assertFalse(self.check(FakeApi(runs=runs))[0])

    def test_not_started_is_not_skipped_until_the_grace_period_ends(self):
        runs = full_cycle()
        del runs["promote-staging.yml"]
        self.assertFalse(self.check(FakeApi(runs=runs), now=T0 + 600 + 120)[0])
        done, reason = self.check(FakeApi(runs=runs), now=T0 + 600 + release_slot.START_GRACE_SECONDS)
        self.assertTrue(done)
        self.assertIn("did not start", reason)

    def test_waits_for_ci_to_appear_without_a_grace_period(self):
        self.assertFalse(self.check(FakeApi(runs={}), now=T0 + 99999)[0])

    def test_a_failed_or_skipped_step_ends_the_wait(self):
        for conclusion in ("failure", "cancelled"):
            runs = full_cycle()
            runs["publish.yml"][0]["conclusion"] = conclusion
            del runs["promote-staging.yml"]
            with self.subTest(conclusion=conclusion):
                self.assertTrue(self.check(FakeApi(runs=runs), now=T0 + 601)[0])

    def test_a_skipped_run_counts_as_not_started(self):
        # 6d5046e on 22 December: a superseded publish run was skipped, and the real
        # one for the same commit appeared a minute later.
        runs = full_cycle()
        runs["publish.yml"] = [run(BASE, "workflow_run", conclusion="skipped", updated=60, run_id=1)]
        del runs["promote-staging.yml"]
        self.assertFalse(self.check(FakeApi(runs=runs), now=T0 + 90)[0])
        runs["publish.yml"].append(run(BASE, "workflow_run", status="in_progress", updated=120, run_id=2))
        self.assertFalse(self.check(FakeApi(runs=runs), now=T0 + 400)[0])
        only_skipped = full_cycle()
        only_skipped["publish.yml"][0]["conclusion"] = "skipped"
        del only_skipped["promote-staging.yml"]
        self.assertFalse(self.check(FakeApi(runs=only_skipped), now=T0 + 120)[0])
        self.assertTrue(self.check(FakeApi(runs=only_skipped), now=T0 + release_slot.START_GRACE_SECONDS)[0])

    def test_staging_installs_off_ends_after_publish(self):
        runs = full_cycle()
        del runs["promote-staging.yml"]
        done, reason = self.check(FakeApi(runs=runs), now=T0 + 601, staging_cd=False)
        self.assertTrue(done)
        self.assertIn("installs are off", reason)

    def test_uses_the_newest_run_for_the_commit(self):
        runs = full_cycle()
        runs["promote-staging.yml"].append(run(BASE, "workflow_run", status="in_progress", updated=1300, run_id=2))
        self.assertFalse(self.check(FakeApi(runs=runs))[0])

    def test_other_events_for_the_commit_do_not_count(self):
        runs = full_cycle()
        runs["ci.yml"] = [run(BASE, "merge_group", updated=0)]
        self.assertFalse(self.check(FakeApi(runs=runs))[0])


class MainLoopTests(unittest.TestCase):
    def loop(self, api, env=None, limit=None):
        now = [T0]
        def sleep(seconds):
            now[0] += seconds
        env = {"MERGE_GROUP_BASE_SHA": BASE, "GITHUB_TOKEN": "x", "STAGING_CD_ENABLED": "true", **(env or {})}
        out = io.StringIO()
        code = release_slot.main(env=env, clock=lambda: now[0], sleep=sleep, api=api, out=out)
        return code, out.getvalue(), now[0] - T0

    def test_without_a_merge_group_base_there_is_nothing_to_wait_for(self):
        code, out, _ = self.loop(FakeApi(), env={"MERGE_GROUP_BASE_SHA": ""})
        self.assertEqual(code, 0)
        self.assertIn("nothing to wait for", out)

    def test_api_errors_are_retried(self):
        code, out, waited = self.loop(FakeApi(runs=full_cycle(), fail=2))
        self.assertEqual(code, 0)
        self.assertIn("retrying", out)
        self.assertEqual(waited, 2 * release_slot.POLL_SECONDS)

    def test_the_limit_passes_with_a_warning(self):
        runs = full_cycle()
        runs["ci.yml"][0].update(status="in_progress", conclusion=None)
        code, out, waited = self.loop(FakeApi(runs=runs))
        self.assertEqual(code, 0)
        self.assertIn("::warning::", out)
        self.assertGreaterEqual(waited, release_slot.DEADLINE_SECONDS)
        self.assertLessEqual(release_slot.DEADLINE_SECONDS + 60 * 60, 180 * 60)

    def test_repeated_status_is_printed_once(self):
        runs = full_cycle()
        runs["ci.yml"][0].update(status="in_progress", conclusion=None)
        _, out, _ = self.loop(FakeApi(runs=runs))
        self.assertEqual(out.count("release-slot: waiting for CI run"), 1)


if __name__ == "__main__":
    unittest.main()
