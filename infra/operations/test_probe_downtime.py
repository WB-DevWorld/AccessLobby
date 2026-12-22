import threading
import unittest

import probe_downtime as probe


def samples(pattern, interval=2):
    return [(i * interval, i * interval + 1, mark == ".") for i, mark in enumerate(pattern)]


class DowntimeTests(unittest.TestCase):
    def test_outage_is_a_range_judged_on_its_upper_bound(self):
        self.assertEqual(probe.summarize(samples("..xxx..")), {
            "result": "within_budget", "samples": 7, "outages": [{"atLeastSeconds": 4, "atMostSeconds": 9}]})
        # 88 s between failed samples, but up to 93 s without a good one.
        self.assertEqual(probe.summarize(samples("." + "x" * 45 + ".."))["result"], "over_budget")

    def test_one_good_sample_is_not_a_recovery(self):
        self.assertEqual(probe.summarize(samples("..x.x.."))["outages"], [{"atLeastSeconds": 4, "atMostSeconds": 9}])
        self.assertEqual(probe.summarize(samples("..x..x.."))["outages"],
                         [{"atLeastSeconds": 0, "atMostSeconds": 5}] * 2)

    def test_missing_boundary_is_inconclusive(self):
        for pattern in ("", ".", "xx..", "..xx", "..xx."):
            with self.subTest(pattern):
                self.assertEqual(probe.summarize(samples(pattern))["result"], "inconclusive")
        self.assertEqual(probe.summarize(samples("...."))["result"], "no_failure_observed")

    def test_waits_for_recovery_after_the_install_ends(self):
        stop, found, answers = threading.Event(), [], iter([True, False, False, True, True])
        stop.set()
        # The first good sample alone cannot end the watch.
        probe.watch("", found, stop, check=lambda _: next(answers), interval=0)
        self.assertEqual([row[2] for row in found], [True, False, False, True, True])
        found.clear()
        probe.watch("", found, stop, check=lambda _: False, interval=0, settle=0)
        self.assertEqual(probe.summarize(found)["result"], "inconclusive")


if __name__ == "__main__":
    unittest.main()
