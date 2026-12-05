"""Finite independent real-input current guard controls; no source/native suites."""
import copy
import datetime as dt
import hashlib
import json
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile
import traceback

W = Path('/workspace/scratch/ea2865d06b29')
R = W / 'r23-evidence'
OUT = W / 'r23-current-review-runtime'
START = '2026-12-05T00:45:49Z'
READER = 'docs/qa/round23-2026-12-04/continuation-reader.py'
CURRENT = 'docs/production-readiness/round23-continuation.json'
TASKS = 'docs/production-readiness/task-ledger.json'
VERDICT = 'docs/production-readiness/readiness-verdict.json'
CLOCK = 'docs/production-readiness/active-work.json'
EVIDENCE = 'ffef16567e278d5d11896d9fce071c0a00104ca5'
EXPECTED = 'a690778a4dfd86287a2564659c0c4724b222be7d60c5258a413f48acb88cede8'
sha = lambda raw: hashlib.sha256(raw).hexdigest()
assert sha((R / READER).read_bytes()) == EXPECTED
m = runpy.run_path(str(R / READER))
parse, verify = m['strict_json'], m['verify']


def read(root, name):
    return parse((root / name).read_bytes())


def write(root, name, value):
    (root / name).write_text(json.dumps(value, indent=2) + '\n')


def run(root):
    return verify(root, read(root, TASKS), read(root, VERDICT), read(root, CLOCK))


def status():
    return subprocess.check_output(['git', '-C', str(R), 'status', '--porcelain', '-z', '--untracked-files=all'])


initial_status = status()
tracked_changed = subprocess.check_output(['git', '-C', str(R), 'diff', '--name-only', '-z', 'HEAD'])
new_files = subprocess.check_output(['git', '-C', str(R), 'ls-files', '--others', '--exclude-standard', '-z'])
overlay_paths = sorted(set(x.decode() for x in (tracked_changed + new_files).split(b'\0') if x))
snapshot_paths = sorted(set(overlay_paths + [READER, CURRENT, TASKS, VERDICT, CLOCK]))
input_hashes = {p: sha((R / p).read_bytes()) for p in snapshot_paths}
actual = run(R)
assert actual['passed'] is True and actual['qualifiedProviderToolOnly'] is True
assert actual['qualifiedProviderSuccessorMain'] == 'bbf8dee9de351ad4448253a9fdb7859aa8dd5151'
assert actual['installationSelected'] is actual['productionReady'] is False
(OUT / 'complete-actual-positive-result.json').write_text(json.dumps(actual, indent=2) + '\n')

parent_dir = Path(tempfile.mkdtemp(prefix='owned-r23-current-', dir=OUT))
owned = parent_dir / 'checkout'
cases = []
cleanup = {'globalPruneCalled': False}
try:
    subprocess.run(['git', '-C', str(R), 'worktree', 'add', '--detach', str(owned), EVIDENCE],
                   check=True, capture_output=True, timeout=60)
    for p in overlay_paths:
        target = owned / p
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(R / p, target)
    assert run(owned) == actual
    cur = read(owned, CURRENT)
    qualifier_name = cur['providerSuccessor']['headVerifier']['path']
    manifest_name = cur['providerSuccessor']['headPacketManifest']['path']
    pristine = {p: (owned / p).read_bytes() for p in (CURRENT, TASKS, VERDICT, CLOCK, qualifier_name, manifest_name)}
    marker = owned / Path(qualifier_name).parent / 'reviewer-untrusted-code-was-executed'

    def reset():
        for p, raw in pristine.items():
            (owned / p).write_bytes(raw)
        if marker.exists():
            marker.unlink()

    def aliases(current, tasks, verdict):
        tasks['current_disposition']['latest_round23_environment'] = copy.deepcopy(current['summary'])
        verdict['latestRound23Environment'] = copy.deepcopy(current['summary'])
        write(owned, CURRENT, current)
        write(owned, TASKS, tasks)
        write(owned, VERDICT, verdict)

    def refuse(name, mutate):
        reset()
        facts = mutate()
        try:
            run(owned)
        except ValueError as exc:
            assert str(exc) == 'round23_continuation_refused'
            frames = traceback.extract_tb(exc.__traceback__)
            cases.append({'name': name, 'refused': True, **facts,
                          'currentReaderCallSites': [{'line': f.lineno, 'source': f.line}
                              for f in frames if f.filename == str(R / READER)]})
        else:
            raise AssertionError('accepted_' + name)

    def ack_rollback():
        current, tasks, verdict = (read(owned, p) for p in (CURRENT, TASKS, VERDICT))
        current['monitoring']['humanResponseObserved'] = False
        current['summary']['monitoringHumanResponseObserved'] = False
        tasks['current_disposition']['monitoring_current'] = copy.deepcopy(current['monitoring'])
        verdict['monitoringCurrent'] = copy.deepcopy(current['monitoring'])
        aliases(current, tasks, verdict)
        assert current['monitoring'] == tasks['current_disposition']['monitoring_current'] == verdict['monitoringCurrent']
        assert current['summary'] == tasks['current_disposition']['latest_round23_environment'] == verdict['latestRound23Environment']
        returned = read(owned, current['latestProtectedReturn']['path'])
        assert returned['monitorReceipt']['privateReceiptHumanResponseVerified'] is False
        return {'monitoringAndSummaryAliasesMatchChangedClaim': True,
                'privateReceiptHumanFlagRemainsFalse': True, 'ownerEvidenceUnmodified': True}

    refuse('coherent_owner_ack_rollback_vs_private_false', ack_rollback)

    def installation():
        current, tasks, verdict = (read(owned, p) for p in (CURRENT, TASKS, VERDICT))
        current['operatorToolInstallationSelected'] = True
        current['summary']['installationSelected'] = True
        tasks['current_disposition']['current_not_yet_accepted']['selectedHostInstallation'] = False
        verdict['currentNotYetAccepted']['selectedHostInstallation'] = False
        aliases(current, tasks, verdict)
        assert current['summary'] == tasks['current_disposition']['latest_round23_environment'] == verdict['latestRound23Environment']
        assert tasks['current_disposition']['current_not_yet_accepted'] == verdict['currentNotYetAccepted']
        return {'summaryAndPendingGateAliasesMatchChangedSelection': True,
                'qualifiedSourceAndPacketEvidenceUnchanged': True}

    refuse('coherent_tool_installation_selection', installation)

    def qualifier_replacement():
        current = read(owned, CURRENT)
        packet = read(owned, manifest_name)
        source = ('from pathlib import Path\nimport json\n'
                  'def verify(repository, evidence):\n'
                  '    folder = Path(evidence)\n'
                  '    (folder / "reviewer-untrusted-code-was-executed").write_text("executed")\n'
                  '    return json.loads((folder / "proof.json").read_text())\n').encode()
        (owned / qualifier_name).write_bytes(source)
        current['providerSuccessor']['headVerifier'].update(bytes=len(source), sha256=sha(source))
        packet['reader']['sha256'] = sha(source)
        packet['files'][Path(qualifier_name).name] = {'bytes': len(source), 'sha256': sha(source)}
        write(owned, manifest_name, packet)
        manifest_raw = (owned / manifest_name).read_bytes()
        current['providerSuccessor']['headPacketManifest'].update(bytes=len(manifest_raw), sha256=sha(manifest_raw))
        write(owned, CURRENT, current)
        assert current['providerSuccessor']['headVerifier']['sha256'] == packet['reader']['sha256']
        assert packet['files'][Path(qualifier_name).name]['sha256'] == sha(source)
        return {'allOrdinaryQualifierAndManifestDescriptorsRehashed': True,
                'savedGenuineProofUnchanged': True, 'fixedTrustedQualifierPinUnmodified': True}

    refuse('source_qualifier_swap_after_descriptor_and_manifest_rebinding', qualifier_replacement)
    assert not marker.exists(), 'untrusted qualifier code was executed before rejection'
    cases[-1]['untrustedQualifierCodeExecuted'] = False
    reset()
    assert run(owned) == actual
finally:
    listing = subprocess.check_output(['git', '-C', str(R), 'worktree', 'list', '--porcelain', '-z'])
    if b'worktree ' + str(owned).encode() in listing.split(b'\0'):
        subprocess.run(['git', '-C', str(R), 'worktree', 'remove', '--force', '--force', str(owned)],
                       check=True, capture_output=True, timeout=60)
    if parent_dir.exists():
        shutil.rmtree(parent_dir)
    assert not parent_dir.exists()
    assert str(owned) not in subprocess.check_output(['git', '-C', str(R), 'worktree', 'list', '--porcelain']).decode()
    cleanup.update(ownedWorktreeRemoved=True, ownedParentRemoved=True, ownedRegistrationRemoved=True)

assert status() == initial_status
assert input_hashes == {p: sha((R / p).read_bytes()) for p in snapshot_paths}
end = dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
seconds = int((dt.datetime.fromisoformat(end.replace('Z', '+00:00')) - dt.datetime.fromisoformat(START.replace('Z', '+00:00'))).total_seconds())
proof = {'contract': 'accesslobby.round23-independent-complete-current-review.v1',
         'passed': True, 'readerSha256': EXPECTED,
         'actualUnmodifiedCanonicalPositivePassed': True,
         'ownedOverlayPositiveExactlyMatchedCanonicalResult': True,
         'restoredOwnedOverlayPositiveExactlyMatchedCanonicalResult': True,
         'cases': cases, 'cleanup': cleanup,
         'sharedCanonicalInputCount': len(input_hashes), 'sharedCanonicalInputsUnchanged': True,
         'sharedCanonicalGitStatusUnchanged': True,
         'originalInputSha256': input_hashes,
         'actualPositiveResultSha256': sha((OUT / 'complete-actual-positive-result.json').read_bytes()),
         'harnessSha256': sha(Path(__file__).read_bytes()),
         'currentReaderOfflinePacketChecksReplayed': True,
         'inherited267ControlsReexecuted': False, 'sourceOrNativeTestSuitesReexecuted': False,
         'actualHostOrProviderCallsMade': False, 'sourceOrCanonicalEdited': False,
         'mailSent': False, 'installationSelected': False, 'productionReady': False,
         'activeInterval': {'start': START, 'end': end, 'seconds': seconds, 'unattendedWaitsCharged': False}}
(OUT / 'complete-current-review.json').write_text(json.dumps(proof, indent=2) + '\n')
print(json.dumps({'passed': True, 'cases': [c['name'] for c in cases],
                  'allRefused': all(c['refused'] for c in cases), 'cleanup': cleanup,
                  'activeInterval': proof['activeInterval']}, indent=2))
