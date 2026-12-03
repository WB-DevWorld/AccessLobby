"""Offline SMTP ambiguity regressions; no real connections, recipients or mail."""
import datetime as dt
import json
from pathlib import Path
import smtplib
import tempfile
import unittest
from unittest.mock import patch

import monitor
from ops_core import CONTRACT, OpsError, read_json


class OfflineSMTP:
    submission_error = None
    login_error = None
    submitted = 0
    quit_error = None

    def __init__(self, *_args, **_kwargs):
        pass

    def ehlo(self):
        pass

    def starttls(self, **_kwargs):
        pass

    def login(self, *_args):
        if self.login_error is not None:
            raise self.login_error

    def send_message(self, _message):
        type(self).submitted += 1
        if self.submission_error is not None:
            raise self.submission_error
        return {}

    def quit(self):
        if self.quit_error is not None:
            raise self.quit_error

    def close(self):
        pass


class MonitorDeliveryAmbiguityTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='al-monitor-submit-')
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.root.chmod(0o700)
        password = self.root / 'fixture-password'
        password.write_text('fixture-only-generated-input')
        password.chmod(0o600)
        self.config = {'state_dir': str(self.root), 'environment': 'fixture', 'source': 'a' * 40,
                       'smtp': {'enabled': True, 'host': 'fixture.invalid', 'port': 587, 'username': 'fixture',
                       'password_file': str(password), 'sender': 'sender@example.invalid',
                       'recipient': 'recipient@example.invalid', 'approved_destination': True}}
        self.event = {'contract': CONTRACT, 'task': 'monitor', 'runId': 'a' * 32,
                      'failures': [{'check': 'api-ready', 'error': 'fixture_refusal'}]}
        OfflineSMTP.submission_error = OfflineSMTP.login_error = OfflineSMTP.quit_error = None
        OfflineSMTP.submitted = 0
        for name in ('SMTP', 'SMTP_SSL'):
            smtp = patch.object(monitor.smtplib, name, OfflineSMTP)
            smtp.start()
            self.addCleanup(smtp.stop)

    def receipt(self):
        files = list((Path(self.config['state_dir']) / 'outbox').glob('*.json'))
        self.assertEqual(len(files), 1)
        self.assertEqual(files[0].stat().st_mode & 0o777, 0o600)
        return read_json(files[0])

    def test_duplicate_receipt_keys_cannot_discard_known_acceptance_and_resubmit(self):
        self.assertEqual(monitor.deliver_alert(self.config, self.event), 'smtp-accepted')
        path = next((self.root / 'outbox').glob('*.json'))
        original = path.read_bytes()
        # A copied/edited protected receipt must not choose a second delivery
        # state through JSON's default last-key-wins behavior.
        duplicate = original.rstrip().removesuffix(b'}') + b',"delivery":"pending"}'
        path.write_bytes(duplicate)
        with self.assertRaisesRegex(OpsError, '^invalid_protected_json$'):
            monitor.deliver_alert(self.config, self.event)
        self.assertEqual(path.read_bytes(), duplicate)
        self.assertEqual(OfflineSMTP.submitted, 1)

    def test_unrecognized_existing_receipt_is_preserved_before_any_connection_or_resubmission(self):
        self.assertEqual(monitor.deliver_alert(self.config, self.event), 'smtp-accepted')
        path = next((self.root / 'outbox').glob('*.json'))
        accepted = self.receipt()
        malformed = [None, False, 0, [], {},
                     {key: value for key, value in accepted.items() if key != 'delivery'},
                     {**accepted, 'delivery': 'smtp-accepted '},
                     {**accepted, 'delivery': 'operator-result-unknown'},
                     {**accepted, 'contract': 'different-contract'},
                     {**accepted, 'task': 'external-monitor'},
                     {**accepted, 'failures': []}]
        for index, value in enumerate(malformed):
            with self.subTest(case=index):
                raw = json.dumps(value).encode()
                path.write_bytes(raw)
                with patch.object(monitor.smtplib, 'SMTP') as connection:
                    with self.assertRaisesRegex(OpsError, '^alert_receipt_invalid$'):
                        monitor.deliver_alert(self.config, self.event)
                    connection.assert_not_called()
                self.assertEqual(path.read_bytes(), raw)
                self.assertEqual(OfflineSMTP.submitted, 1)

    def test_pending_or_accepted_state_cannot_hide_contradictory_acceptance_evidence(self):
        self.assertEqual(monitor.deliver_alert(self.config, self.event), 'smtp-accepted')
        path = next((self.root / 'outbox').glob('*.json'))
        accepted = self.receipt()
        malformed = [{**accepted, 'delivery': 'pending'},
                     {**accepted, 'delivery': 'pending', 'smtpAcceptanceObserved': False},
                     {**accepted, 'smtpAcceptanceObserved': False},
                     {**accepted, 'smtpAcceptanceObserved': 1},
                     {**accepted, 'smtpAcceptedAt': 'different-ack-time'}]
        for index, value in enumerate(malformed):
            with self.subTest(case=index):
                raw = json.dumps(value).encode()
                path.write_bytes(raw)
                with patch.object(monitor.smtplib, 'SMTP') as connection:
                    with self.assertRaisesRegex(OpsError, '^alert_acceptance_receipt_invalid$'):
                        monitor.deliver_alert(self.config, self.event)
                    connection.assert_not_called()
                self.assertEqual(path.read_bytes(), raw)
                self.assertEqual(OfflineSMTP.submitted, 1)

    def test_nonfinite_protected_receipt_json_is_refused_without_rewriting_evidence(self):
        self.assertEqual(monitor.deliver_alert(self.config, self.event), 'smtp-accepted')
        path = next((self.root / 'outbox').glob('*.json'))
        original = path.read_bytes()
        for value in [b'NaN', b'Infinity', b'-Infinity', b'1e400', b'-1e400']:
            with self.subTest(value=value):
                malformed = original.rstrip().removesuffix(b'}') + b',"operatorRepair":' + value + b'}'
                path.write_bytes(malformed)
                with self.assertRaisesRegex(OpsError, '^invalid_protected_json$'):
                    monitor.deliver_alert(self.config, self.event)
                self.assertEqual(path.read_bytes(), malformed)
                self.assertEqual(OfflineSMTP.submitted, 1)

    def test_duplicate_backup_success_state_is_not_reported_as_current_integrity(self):
        now = dt.datetime(2026, 12, 2, 15, 0, tzinfo=dt.timezone.utc)
        receipt = {'contract': CONTRACT, 'task': 'backup-identity', 'status': 'fail',
                   'remoteVerified': True, 'privateAclVerified': True,
                   'ciphertextSha256': 'a' * 64, 'completedAt': '2026-12-02T15:00:00Z',
                   'runId': 'b' * 32}
        success = self.root / 'backup-identity-last-success.json'
        raw = json.dumps(receipt).encode().removesuffix(b'}') + b',"status":"pass"}'
        success.write_bytes(raw); success.chmod(0o600)
        latest = self.root / 'backup-identity-latest.json'
        latest.write_text(json.dumps({'contract': CONTRACT, 'task': 'backup-identity', 'status': 'pass'}))
        latest.chmod(0o600)
        with self.assertRaisesRegex(OpsError, '^invalid_protected_json$'):
            monitor.assess_backup(self.root, 'identity', 300, now, environment='fixture')
        self.assertEqual(success.read_bytes(), raw)

    def test_transport_loss_or_deadline_during_submission_retains_uncertainty(self):
        errors = [smtplib.SMTPServerDisconnected('PRIVATE-fixture-response'), TimeoutError('PRIVATE-fixture-response'),
                  OpsError('operation_timed_out')]
        for index, error in enumerate(errors):
            with self.subTest(error=type(error).__name__):
                state = self.root / ('transport-' + str(index))
                state.mkdir(mode=0o700)
                self.config['state_dir'] = str(state)
                OfflineSMTP.submission_error = error
                with self.assertRaisesRegex(OpsError, '^alert_delivery_unconfirmed$'):
                    monitor.deliver_alert(self.config, self.event)
                receipt = self.receipt()
                self.assertEqual(receipt['delivery'], 'smtp-acceptance-unconfirmed')
                self.assertFalse(receipt['smtpAcceptanceObserved'])
                self.assertFalse(receipt['inboxDeliveryVerified'])
                self.assertFalse(receipt['humanResponseVerified'])
                self.assertNotIn('deliveredAt', receipt)
                self.assertNotIn('PRIVATE-fixture-response', json.dumps(receipt))

    def test_login_transport_failure_is_not_a_submission_or_acceptance(self):
        OfflineSMTP.login_error = TimeoutError('PRIVATE-fixture-response')
        with self.assertRaisesRegex(OpsError, '^alert_delivery_failed$'):
            monitor.deliver_alert(self.config, self.event)
        self.assertEqual(OfflineSMTP.submitted, 0)
        self.assertEqual(self.receipt()['delivery'], 'pending')
        self.assertFalse(self.receipt()['smtpAcceptanceObserved'])

    def test_explicit_smtp_refusal_is_a_failure_not_ambiguous_acceptance(self):
        errors = [smtplib.SMTPRecipientsRefused({'recipient@example.invalid': (550, b'PRIVATE-fixture-response')}),
                  smtplib.SMTPSenderRefused(550, b'PRIVATE-fixture-response', 'sender@example.invalid'),
                  smtplib.SMTPDataError(550, b'PRIVATE-fixture-response'),
                  smtplib.SMTPNotSupportedError('PRIVATE-fixture-response')]
        for error in errors:
            with self.subTest(error=type(error).__name__):
                OfflineSMTP.submission_error = error
                with self.assertRaisesRegex(OpsError, '^alert_delivery_failed$'):
                    monitor.deliver_alert(self.config, self.event)
                self.assertEqual(self.receipt()['delivery'], 'pending')
                self.assertFalse(self.receipt()['smtpAcceptanceObserved'])

    def test_submission_marker_survives_interruption_before_acceptance_reply(self):
        OfflineSMTP.submission_error = KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):
            monitor.deliver_alert(self.config, self.event)
        receipt = self.receipt()
        self.assertEqual(receipt['delivery'], 'smtp-acceptance-unconfirmed')
        self.assertFalse(receipt['smtpAcceptanceObserved'])
        self.assertNotIn('deliveredAt', receipt)

    def test_uncertain_submission_keeps_failed_monitor_cycle_nonpassing(self):
        origin = 'https://fixture.invalid'
        self.config['monitor'] = {'api_origin': origin, 'web_origin': origin, 'iam_origin': origin,
                                  'issuer': origin + '/realms/accesslobby-first-party',
                                  'expected_source': self.config['source'], 'certificate_warning_days': 14}
        OfflineSMTP.submission_error = smtplib.SMTPServerDisconnected('PRIVATE-fixture-response')
        probes = [OpsError('health_response_truncated')] + [{'certificateExpiresAt': '2027-12-30T12:00:00Z'}] * 3
        with patch.object(monitor, 'probe_https', side_effect=probes):
            report = monitor.execute(self.config, external=True)
        self.assertEqual(report['status'], 'fail')
        self.assertEqual(report['alertDelivery'], 'alert_delivery_unconfirmed')
        self.assertEqual(read_json(self.root / 'external-monitor-latest.json')['status'], 'fail')
        self.assertEqual(self.receipt()['delivery'], 'smtp-acceptance-unconfirmed')
        self.assertNotIn('PRIVATE-fixture-response', json.dumps(report))

    def test_unconfirmed_submission_requires_resolution_before_any_retry(self):
        OfflineSMTP.submission_error = smtplib.SMTPServerDisconnected('fixture lost acknowledgement')
        with self.assertRaisesRegex(OpsError, '^alert_delivery_unconfirmed$'):
            monitor.deliver_alert(self.config, self.event)
        original = self.receipt()
        OfflineSMTP.submission_error = None
        with self.assertRaisesRegex(OpsError, '^alert_delivery_unconfirmed$'):
            monitor.deliver_alert(self.config, self.event)
        self.assertEqual(OfflineSMTP.submitted, 1)
        self.assertEqual(self.receipt(), original)

    def test_generic_smtp_exception_cannot_prove_a_refusal(self):
        OfflineSMTP.submission_error = smtplib.SMTPException('PRIVATE-fixture-response')
        with self.assertRaisesRegex(OpsError, '^alert_delivery_unconfirmed$'):
            monitor.deliver_alert(self.config, self.event)
        self.assertEqual(self.receipt()['delivery'], 'smtp-acceptance-unconfirmed')

    def test_acceptance_receipt_failure_keeps_submission_uncertain_and_blocks_retry(self):
        real_write = monitor.atomic_json
        for failure in ('before-replace', 'after-replace', 'rollback-unavailable'):
            with self.subTest(failure=failure):
                state = self.root / failure
                state.mkdir(mode=0o700)
                self.config['state_dir'] = str(state)
                OfflineSMTP.submitted = 0
                accepted_writes = []
                def fail_accepted(path, value):
                    if value.get('delivery') == 'smtp-accepted':
                        accepted_writes.append(True)
                        if failure == 'after-replace':
                            real_write(path, value)
                        raise OSError('PRIVATE-fixture-storage-failure')
                    if accepted_writes and failure == 'rollback-unavailable':
                        raise OSError('PRIVATE-fixture-storage-failure')
                    return real_write(path, value)
                with patch.object(monitor, 'atomic_json', side_effect=fail_accepted):
                    with self.assertRaisesRegex(monitor.AlertReceiptUnconfirmed, '^alert_acceptance_receipt_unconfirmed$') as caught:
                        monitor.deliver_alert(self.config, self.event)
                self.assertEqual(len(accepted_writes), 1)
                if failure == 'rollback-unavailable':
                    self.assertEqual(self.receipt()['delivery'], 'smtp-acceptance-unconfirmed')
                    expected_error = 'alert_delivery_unconfirmed'
                else:
                    self.assertEqual(self.receipt()['delivery'], 'smtp-acceptance-receipt-unconfirmed')
                    self.assertTrue(self.receipt()['smtpAcceptanceObserved'])
                    self.assertEqual(self.receipt()['smtpAcceptedAt'], caught.exception.accepted_at)
                    self.assertEqual(self.receipt()['deliveredAt'], caught.exception.accepted_at)
                    expected_error = 'alert_acceptance_receipt_unconfirmed'
                self.assertRegex(caught.exception.accepted_at, r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$')
                with self.assertRaisesRegex(OpsError, '^' + expected_error + '$'):
                    monitor.deliver_alert(self.config, self.event)
                self.assertEqual(OfflineSMTP.submitted, 1)

    def test_failed_receipt_write_keeps_observed_ack_in_monitor_failure_report(self):
        origin = 'https://fixture.invalid'
        self.config['monitor'] = {'api_origin': origin, 'web_origin': origin, 'iam_origin': origin,
                                  'issuer': origin + '/realms/accesslobby-first-party',
                                  'expected_source': self.config['source'], 'certificate_warning_days': 14}
        real_write = monitor.atomic_json
        accepted = []
        def fail_receipt(path, value):
            if value.get('delivery') == 'smtp-accepted':
                accepted.append(value['smtpAcceptedAt'])
                raise OSError('PRIVATE-fixture-storage-failure')
            if value.get('delivery') == 'smtp-acceptance-receipt-unconfirmed':
                raise OSError('PRIVATE-fixture-storage-failure')
            return real_write(path, value)
        probes = [OpsError('health_response_truncated')] + [{'certificateExpiresAt': '2027-12-30T12:00:00Z'}] * 3
        with patch.object(monitor, 'probe_https', side_effect=probes), \
             patch.object(monitor, 'atomic_json', side_effect=fail_receipt):
            report = monitor.execute(self.config, external=True)
        self.assertEqual(report['status'], 'fail')
        self.assertEqual(report['alertDelivery'], 'alert_acceptance_receipt_unconfirmed')
        self.assertEqual(report['alertAcceptance'], {'smtpAcceptanceObserved': True, 'smtpAcceptedAt': accepted[0],
                                                    'inboxDeliveryVerified': False, 'humanResponseVerified': False})
        self.assertEqual(read_json(self.root / 'external-monitor-latest.json')['alertAcceptance'], report['alertAcceptance'])
        self.assertEqual(self.receipt()['delivery'], 'smtp-acceptance-unconfirmed')
        self.assertEqual(OfflineSMTP.submitted, 1)

    def test_acknowledged_acceptance_and_deduplication_never_claim_inbox_or_response(self):
        OfflineSMTP.quit_error = smtplib.SMTPServerDisconnected('fixture disconnected on QUIT')
        self.assertEqual(monitor.deliver_alert(self.config, self.event), 'smtp-accepted')
        self.assertEqual(monitor.deliver_alert(self.config, self.event), 'smtp-accepted-deduplicated')
        self.assertEqual(OfflineSMTP.submitted, 1)
        self.assertTrue(self.receipt()['smtpAcceptanceObserved'])
        self.assertFalse(self.receipt()['inboxDeliveryVerified'])
        self.assertFalse(self.receipt()['humanResponseVerified'])

    def test_interrupted_duplicate_observation_preserves_acceptance_and_cannot_resend(self):
        self.assertEqual(monitor.deliver_alert(self.config, self.event), 'smtp-accepted')
        original = self.receipt()
        real_write = monitor.atomic_json

        def interrupt_after_replace(path, value):
            real_write(path, value)
            raise KeyboardInterrupt()

        with patch.object(monitor, 'atomic_json', side_effect=interrupt_after_replace):
            with self.assertRaises(KeyboardInterrupt):
                monitor.deliver_alert(self.config, self.event)
        self.assertEqual(monitor.deliver_alert(self.config, self.event), 'smtp-accepted-deduplicated')
        self.assertEqual(OfflineSMTP.submitted, 1, 'A duplicate observation must not erase the prior ACK before its dedup decision')
        self.assertEqual(self.receipt()['smtpAcceptedAt'], original['smtpAcceptedAt'])

    def test_invalid_or_future_acceptance_time_cannot_erase_ack_or_resubmit(self):
        now = dt.datetime(2026, 12, 2, 13, 0, tzinfo=dt.timezone.utc)
        invalid_times = [None, 'invalid', '2026-12-02T12:59:00',
                         (now + dt.timedelta(seconds=1)).isoformat().replace('+00:00', 'Z')]
        for index, invalid in enumerate(invalid_times):
            with self.subTest(time=invalid):
                state = self.root / ('acceptance-time-' + str(index))
                state.mkdir(mode=0o700)
                self.config['state_dir'] = str(state)
                OfflineSMTP.submitted = 0
                with patch.object(monitor, 'utc_now', return_value=now):
                    self.assertEqual(monitor.deliver_alert(self.config, self.event), 'smtp-accepted')
                    path = next((state / 'outbox').glob('*.json'))
                    accepted = self.receipt()
                    if invalid is None:
                        del accepted['deliveredAt']
                    else:
                        accepted['deliveredAt'] = invalid
                    monitor.atomic_json(path, accepted)
                    with self.assertRaisesRegex(OpsError, '^alert_acceptance_receipt_invalid$'):
                        monitor.deliver_alert(self.config, self.event)
                self.assertEqual(OfflineSMTP.submitted, 1, 'Invalid receipt time cannot authorize another submission')
                self.assertEqual(self.receipt(), accepted, 'Known acceptance must remain durable and unchanged')

    def test_valid_acceptance_keeps_the_existing_one_hour_renewal_boundary(self):
        now = dt.datetime(2026, 12, 2, 13, 0, tzinfo=dt.timezone.utc)
        with patch.object(monitor, 'utc_now', return_value=now), \
             patch.object(monitor, 'timestamp', return_value='2026-12-02T13:00:00Z'):
            self.assertEqual(monitor.deliver_alert(self.config, self.event), 'smtp-accepted')
        with patch.object(monitor, 'utc_now', return_value=now + dt.timedelta(seconds=3599)):
            self.assertEqual(monitor.deliver_alert(self.config, self.event), 'smtp-accepted-deduplicated')
        self.assertEqual(OfflineSMTP.submitted, 1)
        with patch.object(monitor, 'utc_now', return_value=now + dt.timedelta(seconds=3600)), \
             patch.object(monitor, 'timestamp', return_value='2026-12-02T14:00:00Z'):
            self.assertEqual(monitor.deliver_alert(self.config, self.event), 'smtp-accepted')
        self.assertEqual(OfflineSMTP.submitted, 2)
        self.assertTrue(self.receipt()['smtpAcceptanceObserved'])
        self.assertFalse(self.receipt()['inboxDeliveryVerified'])
        self.assertFalse(self.receipt()['humanResponseVerified'])


if __name__ == '__main__':
    unittest.main()
