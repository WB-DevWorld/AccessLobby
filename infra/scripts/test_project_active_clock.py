import copy
import unittest
from project_active_clock import summary


def row(worker, start, end=None, observed=None):
    stamp = lambda n: f'2026-11-28T19:{n // 60:02}:{n % 60:02}Z'
    return {'interval_id': f'{worker}-{start}', 'worker': worker, 'start': stamp(start),
            'end': stamp(end) if end is not None else None,
            'last_observed_at': stamp(observed if observed is not None else end if end is not None else start),
            'state': 'closed' if end is not None else 'active'}


def ledger(*rows):
    return {'contract': 'accesslobby.project-active-clock.v1', 'allowance_seconds': 259200,
            'mission_start_observed_at': '2026-11-28T19:00:00Z', 'as_of': '2026-11-28T19:20:00Z',
            'workers': list(rows)}


class SharedClockTests(unittest.TestCase):
    def test_parallel_work_counts_once_but_worker_effort_is_retained(self):
        result = summary(ledger(row('root', 0, 600), row('agent', 60, 660)))
        self.assertEqual(result['project_active_seconds'], 660)
        self.assertEqual(result['worker_active_seconds'], {'agent': 600, 'root': 600})

    def test_waiting_and_inactivity_are_not_filled(self):
        result = summary(ledger(row('root', 0, 60), row('root', 600, 660)))
        self.assertEqual(result['project_active_seconds'], 120)

    def test_other_active_lane_keeps_clock_running(self):
        result = summary(ledger(row('root', 0, 60), row('agent', 30, 630), row('root', 600, 660)))
        self.assertEqual(result['project_active_seconds'], 660)

    def test_open_interval_stops_at_last_observed_boundary(self):
        result = summary(ledger(row('root', 0, observed=60)))
        self.assertEqual(result['project_active_seconds'], 60)

    def test_same_worker_overlap_is_an_accounting_error(self):
        with self.assertRaises(ValueError):
            summary(ledger(row('root', 0, 120), row('root', 60, 180)))

    def test_unobserved_future_interval_cannot_be_charged(self):
        value = ledger(row('root', 0, 60))
        value['as_of'] = '2026-11-28T19:00:30Z'
        with self.assertRaises(ValueError):
            summary(value)

    def test_duplicate_interval_is_rejected(self):
        value = row('root', 0, 60)
        with self.assertRaises(ValueError):
            summary(ledger(value, copy.deepcopy(value)))

    def test_earlier_project_history_is_not_charged(self):
        with self.assertRaises(ValueError):
            summary({**ledger(row('root', 0, 60)), 'mission_start_observed_at': '2026-11-28T19:00:01Z'})

    def test_measured_unpositioned_wait_corrects_effort_when_another_lane_covers_it(self):
        worker = {**row('agent', 60, 600), 'unpositioned_unattended_seconds': 20.169}
        result = summary(ledger(row('root', 0, 660), worker))
        self.assertEqual(result['project_active_seconds'], 660)
        self.assertEqual(result['worker_active_seconds']['agent'], 519.831)

    def test_unpositioned_wait_without_exact_other_coverage_cannot_charge_project_time(self):
        with self.assertRaises(ValueError):
            summary(ledger({**row('agent', 0, 600), 'unpositioned_unattended_seconds': 20.169}))

    def test_negative_or_unbounded_effort_adjustment_is_rejected(self):
        for value in [-1, 601, float('nan'), '20', True]:
            with self.assertRaises(ValueError):
                summary(ledger(row('root', 0, 660), {**row('agent', 0, 600), 'unpositioned_unattended_seconds': value}))


if __name__ == '__main__':
    unittest.main()
