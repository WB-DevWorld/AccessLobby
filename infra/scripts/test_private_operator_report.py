import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('private_report', Path(__file__).with_name('verify-private-operator-report.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class NativeReportEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.source = self.root / 'private-report.json'
        self.destination = self.root / 'retained.json'
        self.report = {'contract': 'accesslobby.reviewed-activation-native.v1', 'sourceSha': 'a' * 40,
                       'profile': 'legacy', 'passed': True, 'checks': {'realEffectObserved': True},
                       'cleanup': {'passed': True}, 'liveChanges': False, 'productionReady': False}

    def check(self, *, exit_code=0, raw=None):
        if raw is not None or not self.source.exists():
            self.source.write_bytes(raw if raw is not None else json.dumps(self.report).encode())
        return module.retain(self.source, self.destination, contract=self.report['contract'],
                             source='a' * 40, profile='legacy', process_exit=exit_code)

    def test_actual_source_and_cleanup_result_is_preserved(self):
        result = self.check()
        self.assertTrue(result['passed'])
        self.assertEqual(json.loads(self.destination.read_bytes()), self.report)
        self.assertTrue(json.loads(Path(str(self.destination) + '.verification.json').read_bytes())['identityAndScopeValid'])

    def test_valid_failed_native_evidence_is_not_lost(self):
        self.report['passed'] = False
        result = self.check(exit_code=1)
        self.assertFalse(result['passed'])
        self.assertTrue(result['reportRetained'])
        self.assertFalse(json.loads(self.destination.read_bytes())['passed'])

    def test_failure_before_first_check_retains_phase_and_category(self):
        self.report.update(passed=False, checks={}, phase='native_engine_start',
                           failure='engine_start_failed')
        result = self.check(exit_code=1)
        self.assertFalse(result['passed'])
        self.assertTrue(result['reportRetained'])
        self.assertEqual(json.loads(self.destination.read_bytes()), self.report)

    def test_pass_without_native_checks_is_refused(self):
        self.report['checks'] = {}
        self.assertFalse(self.check()['passed'])

    def test_false_subcheck_cannot_become_passing_evidence(self):
        self.report['checks'] = {'nativeCheck': False}
        self.assertFalse(self.check()['passed'])

    def test_check_values_must_be_boolean(self):
        for checks in [{'nativeCheck': 1}, {'nativeCheck': 'PASS'}, [True]]:
            with self.subTest(checks=checks):
                with self.assertRaises(module.Refused):
                    module.validate(json.dumps({**self.report, 'checks': checks}).encode(),
                                    self.report['contract'], 'a' * 40, 'legacy')

    def test_process_failure_cannot_become_passing_evidence(self):
        result = self.check(exit_code=1)
        self.assertFalse(result['passed'])
        self.assertTrue(result['reportRetained'])

    def test_cleanup_failure_cannot_become_passing_evidence(self):
        self.report['cleanup']['passed'] = False
        self.assertFalse(self.check()['passed'])

    def test_wrong_source_and_profile_refused(self):
        for field, value in [('sourceSha', 'b' * 40), ('profile', 'selected')]:
            with self.subTest(field=field):
                report = {**self.report, field: value}
                with self.assertRaises(module.Refused):
                    module.validate(json.dumps(report).encode(), self.report['contract'], 'a' * 40, 'legacy')

    def test_duplicate_and_nonfinite_json_refused(self):
        for raw in [b'{"contract":1,"contract":2}', b'{"metric":NaN}',
                    json.dumps({**self.report, 'elapsedSeconds': 'OVERFLOW'}).encode().replace(b'"OVERFLOW"', b'1e999'),
                    json.dumps({**self.report, 'elapsedSeconds': 'OVERFLOW'}).encode().replace(b'"OVERFLOW"', b'-1e999')]:
            with self.subTest(raw=raw):
                with self.assertRaises(module.Refused):
                    module.validate(raw, self.report['contract'], 'a' * 40, 'legacy')

    def test_production_and_live_scope_inflation_refused(self):
        for field in ['liveChanges', 'productionReady']:
            with self.subTest(field=field):
                with self.assertRaises(module.Refused):
                    module.validate(json.dumps({**self.report, field: True}).encode(), self.report['contract'], 'a' * 40, 'legacy')

    def test_credential_fields_or_values_are_not_uploaded(self):
        for extra in [{'access_token': 'private'}, {'detail': '.'.join(['a' * 24, 'b' * 24, 'c' * 24])},
                      {'detail': '-----' + 'BEGIN PRIVATE KEY' + '-----'}]:
            with self.subTest(kind=next(iter(extra))):
                with self.assertRaises(module.Refused):
                    module.validate(json.dumps({**self.report, **extra}).encode(), self.report['contract'], 'a' * 40, 'legacy')

    def test_symlink_and_hardlink_inputs_refused(self):
        original = self.root / 'original.json'
        original.write_text(json.dumps(self.report))
        self.source.symlink_to(original)
        self.assertFalse(self.check()['reportRetained'])
        self.source.unlink()
        self.destination.with_name(self.destination.name + '.verification.json').unlink()
        import os
        os.link(original, self.source)
        self.assertFalse(self.check()['reportRetained'])

    def test_size_limit_and_existing_output_refused(self):
        result = self.check(raw=b' ' * (module.LIMIT + 1))
        self.assertFalse(result['reportRetained'])
        self.destination.with_name(self.destination.name + '.verification.json').unlink()
        self.source.unlink()
        self.destination.write_text('prior accepted report')
        result = self.check()
        self.assertFalse(result['reportRetained'])
        self.assertFalse(result['passed'])
        self.assertEqual(self.destination.read_text(), 'prior accepted report')

    def test_local_s3_fixture_cannot_claim_real_provider_or_restore(self):
        report = {**self.report, 'contract': 'accesslobby.offhost-inspection-fixture.v1',
                  'actualExistingProvider': 'NOT_RUN', 'legacyDecrypt': 'NOT_RUN', 'scheduledRecovery': 'NOT_RUN'}
        report['actualchecks'] = report.pop('checks')
        self.assertEqual(module.validate(json.dumps(report).encode(), report['contract'], 'a' * 40, None), report)
        report['scheduledRecovery'] = 'PASS'
        with self.assertRaises(module.Refused):
            module.validate(json.dumps(report).encode(), report['contract'], 'a' * 40, None)


if __name__ == '__main__':
    unittest.main()
