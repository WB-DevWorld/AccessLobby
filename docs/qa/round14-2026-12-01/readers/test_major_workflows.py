"""Small offline-reader calibration controls; synthetic bodies are not CI evidence."""
import importlib.util
import ast
import os
from pathlib import Path
import subprocess
import unittest

SPEC = importlib.util.spec_from_file_location('major_workflows', Path(__file__).with_name('major-workflows.py'))
reader = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(reader)
SOURCE, TREE = 'a' * 40, 'b' * 40
AT = '2026-12-01T20:00:00.000Z'


def actual_source():
    """Canonical evidence trees must explicitly select the runtime source tree."""
    checkout = os.environ.get('ACCESSLOBBY_MAJOR_READER_SOURCE_CHECKOUT')
    selected = os.environ.get('ACCESSLOBBY_MAJOR_READER_SOURCE_SHA')
    if bool(checkout) != bool(selected):
        raise ValueError('Set both ACCESSLOBBY_MAJOR_READER_SOURCE_CHECKOUT and ACCESSLOBBY_MAJOR_READER_SOURCE_SHA')
    root = Path(checkout).resolve() if checkout else Path(__file__).resolve().parents[4]
    if not checkout and not (root / 'infra/scripts/fixture-process-cleanup.mjs').is_file():
        raise ValueError('Explicit actual runtime source checkout and SHA are required outside the new runtime repository')
    source = selected or subprocess.check_output(['git', '-C', str(root), 'rev-parse', 'HEAD'], text=True).strip()
    return root, source


def browser(kind):
    if kind == 'experience':
        return {'contract': 'accesslobby.round14-experience-browser.v1', 'passed': True,
                'checks': [{'name': name, 'passed': True} for name in reader.EXPERIENCE], 'pageErrors': [],
                'scope': 'compiled production UI with loopback-only synthetic identity API',
                'sourceCodeExecutedFrom': '/owned/check-out/apps/web', 'liveChanges': False,
                'physicalDeviceAccepted': False, 'productionAccepted': False}
    if kind == 'account':
        return {'contract': 'accesslobby.round14-account-browser.v1', 'productionNextRuntime': True,
                'syntheticLoopbackIssuer': True, 'syntheticApi': True, 'nativeIamQualified': False,
                'actualApiQualified': False, 'liveChanges': False, 'startedAt': AT, 'finishedAt': AT,
                'checks': [{'name': name, 'result': 'PASS'} for name in reader.ACCOUNT], 'passed': True,
                'ownedCleanupPassed': True, 'runtimeErrors': 0, 'confirmedSubmissionInput': 'native-keyboard',
                'confirmedPointerSubmissionQualified': False}
    return {'contract': 'accesslobby.round14-registry-ui.v1', 'passed': True,
            'checks': [{'name': name, 'passed': True} for name in reader.REGISTRY],
            'scope': 'production Next presentation and native POST with synthetic loopback API; no live IAM/host evidence',
            'liveChanges': False}


def postgres():
    return {'contract': 'accesslobby.operations-ci.v1', 'status': 'pass', 'serverVersionNum': 170011,
            'actualCustomDumps': 2, 'decryptedAndRestored': 2, 'identityMigrationCount': 15,
            'authenticatedRecoveryExtractions': 2, 'readerDoesNotRestoreDatabases': True,
            'identityLinkCount': 1, 'iamStorageFixtureEventCount': 1, 'genuineIamLoginPerformed': False,
            'remoteService': 'isolated TLS SigV4 fixture'}


def deployment():
    result = {'contract': 'accesslobby.deployment-inspection-ci.v1', 'passed': True, 'source': SOURCE,
              'tree': TREE, 'startedAt': AT, 'completedAt': AT,
              'scope': 'five owned inert published-image containers in GitHub-hosted CI only',
              'positiveComparisonPassed': True, **dict.fromkeys(reader.NEGATIVES, True),
              'configBytesReadBack': False, 'applicationProgramBehaviorVerified': False,
              'durableStateReadbackAccepted': False, 'hostRolloutAccepted': False, 'liveChanges': False,
              'productionReady': False, 'cleanup': {'passed': True, 'containersRemoved': 5,
              'newImageReferencesRemoved': 0, 'privateInputsRemoved': True, 'privateInputsCleanupFailed': False}}
    result['positive'] = {'contract': 'accesslobby.deployment-inspection.v1', 'observedAt': AT,
                          'passed': True, 'readOnly': True, 'candidateSource': SOURCE, 'candidateTree': TREE,
                          'observationsAtomic': False, 'configBytesReadBack': False,
                          'durableProvenance': 'operator-supplied-private-file', 'durableStateReadbackAccepted': False,
                          'releaseProvenanceIndependentlyVerified': False, 'sourceSelectionMade': False,
                          'deploymentAccepted': False, 'hostRolloutAccepted': False, 'liveChanges': False,
                          'productionReady': False, 'failures': [], 'components': []}
    for role in reader.ROLES:
        ref = f'ghcr.io/wb-devworld/accesslobby-{role}@sha256:' + 'c' * 64
        result['positive']['components'].append({'role': role, 'selection': 'candidate',
            'expectedReference': ref, 'observedReference': ref, 'observedImageId': 'sha256:' + 'd' * 64,
            'observedSource': SOURCE if role in ('api', 'web') else None, 'imageIdModel': 'classic-config-digest',
            'qualifiedManifestConfigBindingSupplied': True, 'configDigestObservedAsImageId': True,
            'platformDigestObservedAsImageId': False, 'candidateRuntimeIdentityMatched': True,
            'preservedPinMatched': False, 'preservedRegistryDigestPinned': False,
            'preservedRuntimeIdentityVerified': False, 'passed': True, 'failures': []})
    return result


class ReaderControls(unittest.TestCase):
    def read(self, kind, value):
        return reader.report_semantics(kind, value, SOURCE, TREE)

    def refused(self, kind, value):
        with self.assertRaises((ValueError, KeyError, TypeError)):
            self.read(kind, value)

    def test_exact_browser_counts_names_and_scope(self):
        for kind, count in (('experience', 25), ('account', 5), ('registry', 6)):
            with self.subTest(kind=kind):
                self.assertEqual(self.read(kind, browser(kind))['checkCount'], count)
                for alteration in ('omit', 'duplicate', 'rename', 'scope'):
                    value = browser(kind)
                    if alteration == 'omit': value['checks'].pop()
                    elif alteration == 'duplicate': value['checks'][-1] = value['checks'][0]
                    elif alteration == 'rename': value['checks'][0]['name'] = 'unrelated check'
                    else: value['liveChanges'] = True
                    self.refused(kind, value)

    def test_bool_instead_of_count_or_pass_and_unqualified_claims_refused(self):
        value = browser('experience'); value['checks'][0]['passed'] = 1
        self.refused('experience', value)
        value = browser('account'); value['runtimeErrors'] = False
        self.refused('account', value)
        for kind in ('experience', 'account', 'registry'):
            value = browser(kind); value['productionReady'] = True
            self.refused(kind, value)

    def test_account_cleanup_must_pass_and_registry_cleanup_stays_unreported(self):
        value = browser('account'); value['ownedCleanupPassed'] = False
        self.refused('account', value)
        self.assertFalse(self.read('registry', browser('registry'))['ownedCleanupReported'])
        self.assertFalse(self.read('experience', browser('experience'))['ownedCleanupReported'])

    def test_account_confirmation_retains_keyboard_scope_without_pointer_or_failed_report_promotion(self):
        result = self.read('account', browser('account'))
        self.assertEqual(result['confirmedSubmissionInput'], 'native-keyboard')
        self.assertIs(result['confirmedPointerSubmissionQualified'], False)
        for key, bad in (('confirmedSubmissionInput', 'native-pointer'), ('confirmedPointerSubmissionQualified', True),
                         ('confirmedPointerSubmissionQualified', 0), ('failure', {'endedCommands': 1}),
                         ('endedCommands', 1), ('passed', False)):
            value = browser('account'); value[key] = bad
            self.refused('account', value)

    def test_postgres_requires_authenticated_extractions_original_restores_and_version(self):
        self.assertEqual(self.read('postgres-backup', postgres())['authenticatedRecoveryExtractions'], 2)
        for key, bad in (('authenticatedRecoveryExtractions', 1), ('decryptedAndRestored', 1),
                         ('serverVersionNum', 170012), ('identityLinkCount', True),
                         ('genuineIamLoginPerformed', True), ('readerDoesNotRestoreDatabases', False)):
            value = postgres(); value[key] = bad
            self.refused('postgres-backup', value)

    def test_deployment_requires_all_five_negative_controls_and_owned_cleanup(self):
        self.assertEqual(self.read('deployment-inspection', deployment())['negativeControlCount'], 5)
        for name in reader.NEGATIVES:
            value = deployment(); value[name] = False
            self.refused('deployment-inspection', value)
        value = deployment(); value['cleanup']['containersRemoved'] = 4
        self.refused('deployment-inspection', value)

    def test_deployment_requires_explicit_false_private_input_cleanup_failure_and_exact_fields(self):
        self.assertEqual(self.read('deployment-inspection', deployment())['componentCount'], 5)
        for bad in (True, 0, None, 'false'):
            value = deployment(); value['cleanup']['privateInputsCleanupFailed'] = bad
            self.refused('deployment-inspection', value)
        value = deployment(); del value['cleanup']['privateInputsCleanupFailed']
        self.refused('deployment-inspection', value)
        value = deployment(); value['cleanup']['unqualifiedCleanupClaim'] = False
        self.refused('deployment-inspection', value)

    def test_deployment_does_not_promote_supplied_durable_or_preserved_identity(self):
        for target in ('productionReady', 'configBytesReadBack', 'durableStateReadbackAccepted'):
            value = deployment(); value[target] = True
            self.refused('deployment-inspection', value)
        for target, bad in (('preservedRuntimeIdentityVerified', True), ('role', 'web'),
                            ('observedSource', 'e' * 40), ('configDigestObservedAsImageId', False)):
            value = deployment(); value['positive']['components'][0][target] = bad
            self.refused('deployment-inspection', value)
        value = deployment(); value['positive']['components'][0]['expectedReference'] = value['positive']['components'][1]['expectedReference']
        self.refused('deployment-inspection', value)

    def test_duplicate_and_nonfinite_json_refused(self):
        for text in ('{"passed":true,"passed":true}', '{"duration":NaN}', '{"count":Infinity}'):
            with self.assertRaises(ValueError): reader.parse(text)

    def test_capacity_process_descriptor_requires_exit_without_browser_restart_or_budget_change(self):
        valid = {'scope': 'separate caller-owned compiled API process; same schema, issuer and startup environment except port',
                 'requestBudgetConfigurationChanged': False, 'browserApiRestarted': False, 'stoppedBeforeReport': True}
        reader.capacity_process_semantics(valid)
        for key, value in (('stoppedBeforeReport', False), ('stoppedBeforeReport', 1),
                           ('requestBudgetConfigurationChanged', True), ('browserApiRestarted', True),
                           ('scope', 'live application deployment'), ('unrecordedControl', True)):
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                reader.capacity_process_semantics({**valid, key: value})
        without_stop = dict(valid); del without_stop['stoppedBeforeReport']
        with self.assertRaises(ValueError): reader.capacity_process_semantics(without_stop)

    def test_capacity_completion_is_awaited_and_failure_refuses_report_before_unchanged_browser_continues(self):
        root, source = actual_source()
        reader.source_context(root, source, 'operator-console')
        caller = (root / reader.SCRIPTS['operator-console']).read_bytes()
        helper = (root / 'infra/scripts/production-capacity-smoke.mjs').read_bytes()
        cleanup = (root / 'infra/scripts/fixture-process-cleanup.mjs').read_bytes()
        reader.capacity_source_guards(caller, helper, cleanup)
        for changed in (helper.replace(b'await completeOwnedApi();', b'completeOwnedApi();'),
                        helper.replace(b"report.result = 'FAIL';", b"report.result = 'PASS';"),
                        helper.replace(b'report.completedAt = new Date().toISOString();', b'')):
            with self.assertRaises(ValueError): reader.capacity_source_guards(caller, changed, cleanup)
        for changed in (caller.replace(b'PORT: String(capacityPort)', b'PORT: String(apiPort)'),
                        caller.replace(b'await stop(capacityChild);', b'stop(capacityChild);'),
                        caller.replace(b'const stop = child => stopOwnedFixtureProcess(child);', b'const stop = async () => {};'),
                        caller.replace(b'const cleanupFailures = await cleanupFixtureResources([', b'const cleanupFailures = cleanupFixtureResources(['),
                        caller.replace(b"{ name: 'admin pool', run: () => adminDatabase.end() },", b''),
                        caller.replace(b'const apiEnvironment = { ...process.env,', b'const apiEnvironment = { ...process.env, RATE_BURST_LIMIT: 10000,')):
            with self.assertRaises(ValueError): reader.capacity_source_guards(changed, helper, cleanup)
        for changed in (cleanup.replace(b'await wait(killedMs);', b''),
                        cleanup.replace(b"'fixture_process_exit_unconfirmed'", b"'fixture_cleanup_success'"),
                        cleanup.replace(b'timer = setTimeout(finish, milliseconds);', b'await new Promise(() => {});'),
                        cleanup.replace(b'try { await run(); }', b'try { await run(); return []; }'),
                        cleanup.replace(b"child.off('error', onError);", b'')):
            with self.assertRaises(ValueError): reader.capacity_source_guards(caller, helper, changed)

    def test_calibration_source_is_explicit_and_independent_of_the_reader_storage_repository(self):
        from unittest.mock import patch
        root, source = actual_source()
        with patch.dict(os.environ, {'ACCESSLOBBY_MAJOR_READER_SOURCE_CHECKOUT': str(root),
                                    'ACCESSLOBBY_MAJOR_READER_SOURCE_SHA': source}):
            self.assertEqual(actual_source(), (root, source))
        with patch.dict(os.environ, {'ACCESSLOBBY_MAJOR_READER_SOURCE_CHECKOUT': str(root),
                                    'ACCESSLOBBY_MAJOR_READER_SOURCE_SHA': ''}):
            with self.assertRaises(ValueError): actual_source()

    def test_selected_git_source_bytes_and_source_order_guards(self):
        root, source = actual_source()
        for kind in reader.SCRIPTS:
            with self.subTest(kind=kind):
                tree, files, context = reader.source_context(root, source, kind)
                self.assertRegex(tree, r'^[0-9a-f]{40}$')
                self.assertIn(reader.SCRIPTS[kind], files)
        raw = (root / reader.SCRIPTS['postgres-backup']).read_text()
        for altered in (raw.replace("not recovered['authenticatedDecryption']", 'False'),
                        raw.replace('        cleanup_owned(created, sql, remove_remote, remove_local)', '        pass')):
            with self.assertRaises((ValueError, StopIteration)):
                reader.pg_source_guards(altered)
        module = ast.parse(raw)
        for node in ast.walk(module):
            if isinstance(node, ast.For) and any(isinstance(child, ast.Assign) and
                    ast.unparse(child.targets[0]) == 'recovered' for child in node.body):
                restore = next(i for i, child in enumerate(node.body) if ast.unparse(child).startswith('run_tool(') and
                               "'pg_restore'" in ast.unparse(child))
                node.body.insert(0, node.body.pop(restore))
                break
        with self.assertRaises(ValueError): reader.pg_source_guards(ast.unparse(module))
        _, _, context = reader.source_context(root, source, 'operator-console')
        self.assertEqual(len(context['operatorChecks']), 87)
        self.assertEqual(sum(name.startswith('round14 organization ') for name in context['operatorChecks']), 6)
        self.assertEqual(sum(name.startswith('round14 ') and not name.startswith('round14 organization ')
                             for name in context['operatorChecks']), 5)


if __name__ == '__main__':
    unittest.main()
