import unittest
from unittest.mock import Mock

import release_journey as journey
import release_report
from ops_core import OpsError

SOURCE, TREE = "a" * 40, "b" * 40
STEPS = ("sign_in_page", "sign_in", "account_page", "sign_out")


def report(steps, account=True, failed=None):
    rows = [{"step": name, "passed": name != failed} for name in steps]
    return {"account": account, "steps": rows, "passed": failed is None}


class ReleaseJourneyTests(unittest.TestCase):
    def observe(self, *reports, readback=None):
        return journey.observe(SOURCE, TREE, check=Mock(side_effect=reports), readback=readback or Mock(), pause=0)

    def test_only_a_whole_sign_in_with_an_account_counts(self):
        self.assertEqual(self.observe(report(STEPS))["callback"], "passed")
        self.assertEqual(self.observe(report(STEPS[:1], account=False))["callback"], "not_run")
        self.assertEqual(self.observe(report(STEPS[:3]))["callback"], "not_run")

    def test_failure_is_retried_once(self):
        lost = report(STEPS[:1], account=False, failed="sign_in_page")
        self.assertEqual(self.observe(lost, report(STEPS))["callback"], "passed")
        self.assertEqual(self.observe(lost, lost)["callback"], "failed")

    def test_result_is_dropped_when_staging_serves_another_release(self):
        with self.assertRaises(OpsError):
            self.observe(report(STEPS), readback=Mock(side_effect=OpsError("command_failed")))

    def test_report_accepts_it_but_a_connected_app_is_still_unproven(self):
        found = self.observe(report(STEPS))
        install = {"observedAt": "2026-12-22T01:00:00Z"}
        stages = release_report.journey_stages(found, SOURCE, TREE, install)
        self.assertEqual(stages, {"sign_in": ("passed", None), "peer_app": ("not_run", "not_checked")})


if __name__ == "__main__":
    unittest.main()
