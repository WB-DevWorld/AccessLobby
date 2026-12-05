"""Finite independent controls over the exact committed provider successor."""
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import unittest

sys.dont_write_bytecode = True
W = Path('/workspace/scratch/ea2865d06b29')
R = W / 'r23-provider-source'
OUT = W / 'r23-observations-runtime/provider-followup-review'
sys.path.insert(0, str(R / 'infra/operations'))
import test_diagnose_provider_anonymous as fixture


def ambiguous_recorded_version(self):
    # The optional configuration shape is valid and left unchanged. A duplicate
    # snapshot field has a final value that would match every ordinary join if a
    # permissive parser silently kept the last value.
    for item, row in zip(self.config['roles'], self.inventory['roles']):
        del item['selection']['version_id']
        del row['selection']['version_id']
    self.save()
    inventory = self.output / 'inventory.private.json'
    text = inventory.read_text()
    original = '"version_id": "owned-version-iam"'
    assert text.count(original) == 1
    inventory.write_text(text.replace(original,
        '"version_id": "conflicting-version", "version_id": "owned-version-iam"', 1))
    before = {p: p.read_bytes() for p in (self.config_path, inventory, self.output / 'report.json')}
    self.commands.clear()
    result = self.run_diagnostic()
    self.assertFalse(result['preflightPassed'], result)
    self.assertEqual(result['error'], 'invalid_protected_json', result)
    self.assertEqual(result['requestsAttempted'], 0)
    self.assertEqual(self.commands, [])
    self.assertEqual(self.server.requests, [])
    self.assertEqual(before, {p: p.read_bytes() for p in before})
    self.assert_private(result)


before = subprocess.check_output(['git', 'status', '--porcelain'], cwd=R)
head = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=R).decode().strip()
assert head == 'edcf1146918f05fe8442aa236f5b391a08f5c505'
C = fixture.IndependentProviderDiagnosticTests
setattr(C, 'test_reviewer_ambiguous_snapshot_with_omitted_selection_version', ambiguous_recorded_version)
names = ['test_preserved_unversioned_selection_current_key_400_keeps_original_inputs_and_refusal',
         'test_reviewer_ambiguous_snapshot_with_omitted_selection_version']
stream = io.StringIO()
result = unittest.TextTestRunner(stream=stream, verbosity=2).run(unittest.TestSuite(C(name) for name in names))
log = stream.getvalue()
(OUT / 'focused-controls.log').write_text(log)
assert subprocess.check_output(['git', 'status', '--porcelain'], cwd=R) == before
assert not C.root.exists(), 'owned TLS/curl/input fixture cleanup failed'
proof = {'contract': 'accesslobby.round23-provider-independent-focused-controls.v1',
    'source': head, 'passed': result.wasSuccessful(), 'cases': names,
    'controlsRun': result.testsRun, 'ownedTlsCurrentKey400PositivePassed': result.wasSuccessful(),
    'omittedOptionalSelectionVersionPreserved': True,
    'duplicateSnapshotVersionBeforeAnyClientRefused': result.wasSuccessful(),
    'approvedConfigNotRewrittenDuringDiagnostic': True,
    'originalInspectorResultOrPrivateInputsNotRewrittenDuringDiagnostic': True,
    'sourceWorktreeUnchanged': True, 'ownedFixtureDirectoryRemoved': True,
    'actualExistingProviderRequests': 0, 'hostInstallationSelected': False,
    'wholeOldNineteenCaseSuiteReplayed': False, 'nativeArchiveFixturesReplayed': False,
    'logSha256': hashlib.sha256(log.encode()).hexdigest(), 'productionReady': False}
(OUT / 'focused-controls.json').write_text(json.dumps(proof, indent=2) + '\n')
print(json.dumps(proof, indent=2))
if not result.wasSuccessful():
    raise SystemExit(1)
