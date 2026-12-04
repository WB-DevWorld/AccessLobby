"""Owned-file receipt observations only; no network, SMTP or real private inputs."""
import contextlib
import copy
import datetime as dt
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

import inspect_monitor_receipt as reader


class ExistingReceiptTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='al-existing-receipt-')
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.root.chmod(0o700)
        self.state, self.work = self.root / 'state', self.root / 'work'
        for directory in [self.state, self.work, self.state / 'outbox']:
            directory.mkdir(mode=0o700)
        self.handoff, self.config_path, self.event_path = [self.root / name for name in ['handoff.json', 'config.json', 'event.json']]
        self.manifest = {
            'contract': 'accesslobby.private-monitor-handoff.v1', 'approvalReference': 'fixture-existing-approval',
            'authority': {'originalFile': 'fixture-original-v4.md', 'originalVersion': 4,
                          'alreadyApprovedSingleTest': True, 'additionalSendAuthorized': False},
            'approvedRecipient': 'owned-recipient@example.invalid', 'environment': 'fixture',
            'toolSource': reader.ORIGINAL_SOURCE, 'toolTree': reader.ORIGINAL_TREE, 'tools': reader.ORIGINAL_TOOLS,
            'paths': {'root': str(self.root), 'config': str(self.config_path), 'event': str(self.event_path),
                      'state': str(self.state), 'work': str(self.work), 'privateResult': str(self.root / 'private-result.json')},
            'pathSelectionScope': 'fixture existing consumed scope', 'smtpCredentialsIncluded': False,
            'requiredExistingSmtpReferences': ['fixture-existing-sender'], 'requiredHistory': ['fixture-consumed-authority'],
            'submissionRule': 'fixture authority is consumed; never send', 'installTimer': False, 'runMonitorCycle': False,
            'changeRealmSmtp': False, 'createBackupOrChangePins': False,
        }
        self.config = {'contract': 'accesslobby.operations.v1', 'environment': 'fixture', 'source': reader.ORIGINAL_SOURCE,
                       'state_dir': str(self.state), 'work_dir': str(self.work), 'tools': {},
                       'smtp': {'enabled': True, 'approved_destination': True, 'host': 'smtp.example.invalid', 'port': 587,
                                'username': 'owned-fixture', 'password_file': str(self.root / 'ABSENT-never-read-credential'),
                                'sender': 'owned-sender@example.invalid', 'recipient': self.manifest['approvedRecipient']}}
        # More than one hour old is deliberately still an accepted, consumed test.
        stamp = lambda hours: (dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=hours)).isoformat(timespec='seconds').replace('+00:00', 'Z')
        self.event = {'contract': 'accesslobby.operations.v1', 'task': 'approved-monitoring-test',
                      'runId': 'f' * 32, 'environment': 'fixture', 'source': reader.ORIGINAL_SOURCE,
                      'completedAt': stamp(5), 'failures': [{'check': 'owned-fixture', 'error': 'approved_test'}], 'testOnly': True}
        route = {key: self.config['smtp'][key] for key in ['host', 'port', 'username', 'sender', 'recipient']}
        self.fingerprint = hashlib.sha256(json.dumps({'failures': self.event['failures'], 'task': self.event['task'],
            'environment': self.config['environment'], 'source': self.config['source'], 'route': route}, sort_keys=True).encode()).hexdigest()
        self.receipt_path = self.state / 'outbox' / (self.fingerprint + '.json')
        self.receipt = {**self.event, 'delivery': 'smtp-accepted', 'observedAt': stamp(4),
                        'submissionStartedAt': stamp(3), 'smtpAcceptedAt': stamp(2), 'deliveredAt': stamp(2),
                        'smtpAcceptanceObserved': True, 'inboxDeliveryVerified': False, 'humanResponseVerified': False}
        # Generate both fields from one value, independent of second boundaries.
        self.receipt['deliveredAt'] = self.receipt['smtpAcceptedAt']
        self.write(self.handoff, self.manifest)
        self.write(self.config_path, self.config)
        self.write(self.event_path, self.event)
        self.write(self.receipt_path, self.receipt)

    def write(self, path, value):
        path.write_text(json.dumps(value))
        path.chmod(0o600)

    def snapshot(self):
        return {str(path.relative_to(self.root)): (path.read_bytes(), path.stat().st_mode, path.stat().st_mtime_ns,
                                                 path.stat().st_ino) for path in self.root.rglob('*') if path.is_file()}

    def test_accepted_receipt_remains_consumed_after_the_old_senders_dedup_window(self):
        before = self.snapshot()
        result = reader.inspect(str(self.handoff), expected_fingerprint=self.fingerprint)
        self.assertTrue(result['inspectionComplete'])
        self.assertTrue(result['receiptAccepted'])
        self.assertTrue(result['receiptSmtpAcceptanceObserved'])
        self.assertEqual(result['receiptFingerprint'], self.fingerprint)
        self.assertTrue(result['approvalConsumed'])
        for key in ['sendAllowed', 'networkAttempted', 'stateWritten', 'inboxDeliveryVerified',
                    'humanResponseVerified', 'providerAcceptanceIndependentlyVerified']:
            self.assertIs(result[key], False)
        self.assertEqual(self.snapshot(), before)
        self.assertFalse((self.root / 'ABSENT-never-read-credential').exists())
        self.assertFalse((self.root / 'private-result.json').exists())
        for secret in [str(self.root), self.manifest['approvedRecipient'], self.config['smtp']['username'],
                       self.config['smtp']['host'], self.event['runId']]:
            self.assertNotIn(secret, json.dumps(result))

    def test_valid_pending_and_uncertain_states_never_become_send_authority(self):
        for state in ['pending', 'smtp-acceptance-unconfirmed', 'smtp-acceptance-receipt-unconfirmed']:
            with self.subTest(state=state):
                receipt = {**self.receipt, 'delivery': state}
                if state != 'smtp-acceptance-receipt-unconfirmed':
                    receipt['smtpAcceptanceObserved'] = False
                    for key in ['smtpAcceptedAt', 'deliveredAt']:
                        receipt.pop(key)
                self.write(self.receipt_path, receipt)
                before = self.snapshot()
                result = reader.inspect(str(self.handoff))
                self.assertTrue(result['inspectionComplete'])
                self.assertEqual(result['receiptState'], state)
                self.assertFalse(result['receiptAccepted'])
                self.assertIs(result['receiptSmtpAcceptanceObserved'], state == 'smtp-acceptance-receipt-unconfirmed')
                self.assertFalse(result['sendAllowed'])
                self.assertEqual(self.snapshot(), before)

    def test_receipt_binding_uses_the_full_existing_event_without_bool_number_equivalence(self):
        for changed in [{'runId': 'g' * 32}, {'testOnly': 1}, {'completedAt': self.receipt['observedAt']},
                        {'source': 'a' * 40}, {'environment': 'other-fixture'},
                        {'failures': [{'check': 'different-fixture', 'error': 'approved_test'}]}]:
            with self.subTest(fields=list(changed)):
                self.write(self.receipt_path, {**self.receipt, **changed})
                before = self.snapshot()
                with self.assertRaisesRegex(reader.InspectionError, '^existing_event_receipt_mismatch$'):
                    reader.inspect(str(self.handoff))
                self.assertEqual(self.snapshot(), before)

    def test_manifest_config_and_derived_fingerprint_mismatches_are_refused(self):
        cases = [('manifest', 'toolSource', 'a' * 40), ('manifest', 'additionalSendAuthorized', True),
                 ('config', 'source', 'b' * 40), ('config', 'state_dir', str(self.work)),
                 ('config', 'recipient', 'other-fixture@example.invalid')]
        for target, key, value in cases:
            with self.subTest(target=target, key=key):
                manifest, config = copy.deepcopy(self.manifest), copy.deepcopy(self.config)
                if key == 'additionalSendAuthorized':
                    manifest['authority'][key] = value
                elif key == 'recipient':
                    config['smtp'][key] = value
                else:
                    (manifest if target == 'manifest' else config)[key] = value
                self.write(self.handoff, manifest)
                self.write(self.config_path, config)
                with self.assertRaises(reader.InspectionError):
                    reader.inspect(str(self.handoff))
        self.write(self.handoff, self.manifest)
        self.write(self.config_path, self.config)
        with self.assertRaisesRegex(reader.InspectionError, '^existing_fingerprint_mismatch$'):
            reader.inspect(str(self.handoff), expected_fingerprint='0' * 64)

    def test_damaged_or_contradictory_acceptance_is_preserved_and_refused(self):
        for changed in [{'delivery': 'unknown'}, {'delivery': []}, {'smtpAcceptanceObserved': 1},
                        {'smtpAcceptanceObserved': False}, {'inboxDeliveryVerified': True},
                        {'humanResponseVerified': True}, {'smtpAcceptedAt': 'not-a-date'},
                        {'smtpAcceptedAt': '2099-01-01T00:00:00Z', 'deliveredAt': '2099-01-01T00:00:00Z'},
                        {'submissionStartedAt': self.event['completedAt']}, {'deliveredAt': '2020-01-01T00:00:00Z'}]:
            with self.subTest(fields=list(changed)):
                self.write(self.receipt_path, {**self.receipt, **changed})
                before = self.snapshot()
                with self.assertRaisesRegex(reader.InspectionError, '^receipt_state_invalid$'):
                    reader.inspect(str(self.handoff))
                self.assertEqual(self.snapshot(), before)

    def test_all_private_json_inputs_reject_duplicate_nonfinite_and_non_utf8_bytes(self):
        for path in [self.handoff, self.config_path, self.event_path, self.receipt_path]:
            original = path.read_bytes()
            for malformed in [b'{"duplicate":1,"duplicate":2}', b'{"number":NaN}', b'{"number":Infinity}',
                              b'{"number":1e999}', b'\xff', b'{damaged']:
                with self.subTest(input=path.name, bytes=malformed):
                    path.write_bytes(malformed)
                    with self.assertRaisesRegex(reader.InspectionError, '^invalid_private_json$'):
                        reader.inspect(str(self.handoff))
                    self.assertEqual(path.read_bytes(), malformed)
            path.write_bytes(original)

    def test_missing_receipt_never_creates_a_new_receipt_or_send_permission(self):
        self.receipt_path.unlink()
        before = self.snapshot()
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            self.assertEqual(reader.main(['--handoff', str(self.handoff)]), 1)
        report = json.loads(output.getvalue())
        self.assertEqual(report['error'], 'existing_private_input_missing')
        self.assertTrue(report['approvalConsumed'])
        self.assertFalse(report['sendAllowed'])
        self.assertEqual(self.snapshot(), before)

    def test_unsafe_permissions_symlink_ancestry_hardlinks_and_special_files_are_refused(self):
        self.receipt_path.chmod(0o644)
        with self.assertRaisesRegex(reader.InspectionError, '^unsafe_private_input$'):
            reader.inspect(str(self.handoff))
        self.receipt_path.chmod(0o600)
        link = self.root / 'hardlink'
        os.link(self.receipt_path, link)
        with self.assertRaisesRegex(reader.InspectionError, '^unsafe_private_input$'):
            reader.inspect(str(self.handoff))
        link.unlink()
        alias = self.root / 'alias'
        alias.symlink_to(self.state, target_is_directory=True)
        with self.assertRaisesRegex(reader.InspectionError, '^unsafe_private_input$'):
            reader.PrivateInputs().read(str(alias / 'outbox' / self.receipt_path.name))
        self.receipt_path.unlink()
        self.receipt_path.symlink_to(self.event_path)
        with self.assertRaisesRegex(reader.InspectionError, '^unsafe_private_input$'):
            reader.inspect(str(self.handoff))
        self.receipt_path.unlink()
        os.mkfifo(self.receipt_path, 0o600)
        with self.assertRaisesRegex(reader.InspectionError, '^unsafe_private_input$'):
            reader.inspect(str(self.handoff))

    def test_private_input_changes_between_bound_reads_are_refused(self):
        inputs = reader.PrivateInputs()
        inputs.json(str(self.receipt_path))
        self.write(self.receipt_path, {**self.receipt, 'delivery': 'pending'})
        with self.assertRaisesRegex(reader.InspectionError, '^private_input_changed$'):
            inputs.unchanged()

    def test_oversized_private_input_is_not_parsed_or_rewritten(self):
        oversized = b' ' * (reader.MAXIMUM + 1)
        self.receipt_path.write_bytes(oversized)
        with self.assertRaisesRegex(reader.InspectionError, '^private_input_too_large$'):
            reader.inspect(str(self.handoff))
        self.assertEqual(self.receipt_path.read_bytes(), oversized)

    def test_real_deadline_interrupts_an_owned_stall_without_state_changes(self):
        before = self.snapshot()
        timeout = reader.absolute_deadline
        requested = []
        def shortened(seconds):
            requested.append(seconds)
            return timeout(0.03)
        output = io.StringIO()
        with patch.object(reader, 'absolute_deadline', side_effect=shortened), \
             patch.object(reader.PrivateInputs, 'unchanged', side_effect=lambda: time.sleep(1)), \
             contextlib.redirect_stdout(output):
            self.assertEqual(reader.main(['--handoff', str(self.handoff)]), 1)
        self.assertEqual(requested, [15])
        self.assertEqual(json.loads(output.getvalue())['error'], 'inspection_deadline_or_runtime_unavailable')
        self.assertEqual(self.snapshot(), before)

    def test_cli_has_no_sending_import_network_subprocess_or_write_capability(self):
        before = self.snapshot()
        script = Path(reader.__file__).absolute()
        # The child guards the actual CLI, after interpreter initialization.
        # It forbids writes/SMTP imports, all socket operations and subprocesses.
        guard = '''import importlib.abc, os, runpy, sys
class DenySending(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname in {'monitor', 'ops_core', 'smtplib'}:
            raise AssertionError('forbidden sending import')
sys.meta_path.insert(0, DenySending())
def audit(event, args):
    if event.startswith('socket.') or event.startswith('subprocess.') or event in {'os.mkdir','os.remove','os.rename','os.rmdir','os.chmod'}:
        raise AssertionError('forbidden side effect')
    if event == 'open' and args[2] & (os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND):
        raise AssertionError('forbidden write')
sys.addaudithook(audit)
sys.path.insert(0, sys.argv[1])
sys.argv = [sys.argv[2], '--handoff', sys.argv[3]]
runpy.run_path(sys.argv[0], run_name='__main__')
'''
        result = subprocess.run([sys.executable, '-I', '-B', '-c', guard, str(script.parent), str(script), str(self.handoff)],
                                capture_output=True, text=True, timeout=20, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, '')
        report = json.loads(result.stdout)
        self.assertTrue(report['receiptAccepted'])
        self.assertFalse(report['sendAllowed'])
        self.assertEqual(self.snapshot(), before)

    def test_cli_errors_never_reflect_private_arguments_or_raw_errors(self):
        for args in [['--handoff', str(self.root / 'PRIVATE-missing.json')],
                     ['--PRIVATE-secret-value'], ['--handoff', str(self.handoff), '--expected-fingerprint', 'PRIVATE-invalid']]:
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.assertEqual(reader.main(args), 1)
            self.assertNotIn('PRIVATE', output.getvalue())
            self.assertNotIn(str(self.root), output.getvalue())
            self.assertFalse(json.loads(output.getvalue())['sendAllowed'])

    def test_direct_isolated_cli_checks_qualified_reference_bytes_without_import(self):
        result = subprocess.run([sys.executable, '-I', '-B', str(Path(reader.__file__).absolute()),
                                 '--handoff', str(self.handoff)], capture_output=True, text=True, timeout=20, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, '')
        self.assertTrue(json.loads(result.stdout)['receiptAccepted'])

    def test_original_sending_module_bytes_are_verified_without_importing_it(self):
        absent = object()
        before = sys.modules.get('monitor', absent)
        with patch.object(reader, 'ORIGINAL_TOOLS', {**reader.ORIGINAL_TOOLS, 'infra/operations/monitor.py': '0' * 64}):
            with self.assertRaisesRegex(reader.InspectionError, '^original_tool_bytes_mismatch$'):
                reader.inspect(str(self.handoff))
        self.assertIs(sys.modules.get('monitor', absent), before)

    def test_changed_sibling_core_cannot_execute_before_its_hash_is_checked(self):
        tools = self.root / 'changed-tools'
        tools.mkdir(mode=0o700)
        script = tools / 'inspect_monitor_receipt.py'
        script.write_bytes(Path(reader.__file__).read_bytes())
        marker = tools / 'untrusted-import-write'
        (tools / 'ops_core.py').write_text(
            'from pathlib import Path\nPath(' + repr(str(marker)) + ').write_text("unexpected")\n'
            'class OpsError(Exception):\n    pass\n')
        result = subprocess.run([sys.executable, '-I', '-B', str(script), '--handoff', str(self.handoff)],
                                capture_output=True, text=True, timeout=20, check=False)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stderr, '')
        self.assertEqual(json.loads(result.stdout)['error'], 'original_tool_bytes_mismatch')
        self.assertFalse(marker.exists())

    def test_verified_core_does_not_load_an_unverified_sibling_standard_module(self):
        tools = self.root / 'shadow-tools'
        tools.mkdir(mode=0o700)
        original = Path(reader.__file__).absolute().parent
        for name in ['inspect_monitor_receipt.py', 'ops_core.py', 'monitor.py']:
            (tools / name).write_bytes((original / name).read_bytes())
        marker = tools / 'untrusted-standard-import-write'
        (tools / 'selectors.py').write_text(
            'from pathlib import Path\nPath(' + repr(str(marker)) + ').write_text("unexpected")\n')
        result = subprocess.run([sys.executable, '-I', '-B', str(tools / 'inspect_monitor_receipt.py'),
                                 '--handoff', str(self.handoff)], capture_output=True, text=True,
                                timeout=20, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, '')
        self.assertTrue(json.loads(result.stdout)['receiptAccepted'])
        self.assertFalse(marker.exists())

    def test_reference_source_fifo_is_refused_before_any_blocking_read(self):
        tools = self.root / 'fifo-tools'
        tools.mkdir(mode=0o700)
        original = Path(reader.__file__).absolute().parent
        for name in ['inspect_monitor_receipt.py', 'monitor.py']:
            (tools / name).write_bytes((original / name).read_bytes())
        os.mkfifo(tools / 'ops_core.py', 0o600)
        result = subprocess.run([sys.executable, '-I', '-B', str(tools / 'inspect_monitor_receipt.py'),
                                 '--handoff', str(self.handoff)], capture_output=True, text=True,
                                timeout=2, check=False)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stderr, '')
        self.assertEqual(json.loads(result.stdout)['error'], 'original_tool_bytes_mismatch')

    def test_absolute_deadline_includes_reference_source_checks(self):
        deadline = reader.absolute_deadline
        def shortened(seconds):
            self.assertEqual(seconds, 15)
            return deadline(0.03)
        output = io.StringIO()
        with patch.object(reader, 'absolute_deadline', side_effect=shortened), \
             patch.object(reader, 'source_snapshot', side_effect=lambda _: time.sleep(1)), \
             contextlib.redirect_stdout(output):
            self.assertEqual(reader.main(['--handoff', str(self.handoff)]), 1)
        self.assertEqual(json.loads(output.getvalue())['error'], 'inspection_deadline_or_runtime_unavailable')


if __name__ == '__main__':
    unittest.main()
