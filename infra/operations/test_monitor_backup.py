"""Actual receipt-file and monitor-cycle regressions; no provider or SMTP."""
import datetime as dt
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import monitor
from ops_core import CONTRACT, OpsError, atomic_json, timestamp


class BackupReceiptMonitorTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix='al-backup-monitor-')
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.root.chmod(0o700)
        self.now = dt.datetime(2026, 12, 3, 12, 0, tzinfo=dt.timezone.utc)
        self.receipt = {'contract': CONTRACT, 'task': 'backup-identity', 'runId': 'a' * 32,
                        'environment': 'fixture', 'source': 'b' * 40, 'status': 'pass',
                        'remoteVerified': True, 'privateAclVerified': True,
                        'ciphertextSha256': 'c' * 64, 'completedAt': timestamp(self.now)}

    def write_pair(self, success, latest=None):
        kind = success['task'].removeprefix('backup-')
        atomic_json(self.root / ('backup-' + kind + '-last-success.json'), success)
        atomic_json(self.root / ('backup-' + kind + '-latest.json'), success if latest is None else latest)

    def test_interrupted_receipt_advance_cannot_pair_old_success_with_a_new_run(self):
        # backup.execute writes latest first; interruption can leave last-success
        # from an earlier, still-fresh run. They must not masquerade as one run.
        self.write_pair(self.receipt, {**self.receipt, 'runId': 'd' * 32})
        before = {path: path.read_bytes() for path in self.root.glob('*.json')}
        with self.assertRaisesRegex(OpsError, '^backup_receipt_pair_mismatch$'):
            monitor.assess_backup(self.root, 'identity', 300, self.now, environment='fixture')
        self.assertEqual({path: path.read_bytes() for path in self.root.glob('*.json')}, before)

    def test_latest_unverified_receipt_cannot_borrow_previous_integrity(self):
        for verified in [False, None, 1, 'true']:
            with self.subTest(verified=verified):
                self.write_pair(self.receipt, {**self.receipt, 'remoteVerified': verified})
                with self.assertRaisesRegex(OpsError, '^backup_integrity_not_observed$'):
                    monitor.assess_backup(self.root, 'identity', 300, self.now, environment='fixture')

    def cycle(self):
        origin, source = 'https://fixture.invalid', 'b' * 40
        config = {'contract': CONTRACT, 'environment': 'fixture', 'source': source,
                  'state_dir': str(self.root), 'smtp': {'enabled': False},
                  'monitor': {'api_origin': origin, 'web_origin': origin, 'iam_origin': origin,
                              'issuer': origin + '/realms/accesslobby-first-party',
                              'expected_source': source, 'api_container': 'f' * 64,
                              'backup_max_age_seconds': 300, 'certificate_warning_days': 14,
                              'login_error_threshold': 5, 'api_error_threshold': 5}}
        metrics = {'identity': {'failed': 0, 'staleQueued': 0, 'expiredRunning': 0},
                   'iam': {'eventsEnabled': True, 'loginErrorsRecorded': True, 'loginErrors': 0}}
        with patch('monitor.utc_now', return_value=self.now), \
             patch('monitor.probe_https', return_value={'certificateExpiresAt': '2027-12-30T12:00:00Z'}), \
             patch('monitor.postgres_metrics', side_effect=lambda _config, kind, _query: metrics[kind]), \
             patch('monitor.api_error_counts', return_value={'identity.unavailable': 0}):
            return monitor.execute(config)

    def test_other_environment_receipts_cannot_make_the_current_monitor_green(self):
        for kind in ['identity', 'iam', 'configuration']:
            self.write_pair({**self.receipt, 'task': 'backup-' + kind, 'environment': 'another-fixture'})
        observed = self.cycle()
        self.assertEqual(observed['status'], 'fail')
        self.assertEqual(observed['failures'], [{'check': 'backup-' + kind, 'error': 'backup_receipt_scope_mismatch'}
                                               for kind in ['identity', 'iam', 'configuration']])
        self.assertEqual(observed['alertDelivery'], 'local-outbox-only')

    def test_matching_current_environment_receipts_keep_the_monitor_usable(self):
        for kind in ['identity', 'iam', 'configuration']:
            # Receipt source attributes its capture tool, rather than an
            # attestation of the currently installed application or monitor.
            self.write_pair({**self.receipt, 'task': 'backup-' + kind, 'source': 'e' * 40})
        self.assertEqual(self.cycle()['status'], 'pass')


if __name__ == '__main__':
    unittest.main()
