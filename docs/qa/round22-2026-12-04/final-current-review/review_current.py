"""Finite independent R22 current-guard review against genuine original packets."""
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
R = W / 'r22-evidence'
OUT = W / 'r22-final-review-runtime'
OUT.mkdir(exist_ok=True)
START = '2026-12-04T21:59:52Z'
READER = 'docs/qa/round22-2026-12-04/continuation-reader.py'
CURRENT = 'docs/production-readiness/round22-continuation.json'
TASKS = 'docs/production-readiness/task-ledger.json'
VERDICT = 'docs/production-readiness/readiness-verdict.json'
CLOCK = 'docs/production-readiness/active-work.json'
EVIDENCE = '8de68f9003fd9a71e85f72909d0e2688f3362914'
expected_reader = 'aef87a760a9e433cd81a2e4497a820e0b5c124351d26f1c5eaccb349c8e9a001'
reader = R / READER
assert hashlib.sha256(reader.read_bytes()).hexdigest() == expected_reader
m = runpy.run_path(str(reader))
parse, verify = m['strict_json'], m['verify']

def read(root, relative):
    return parse((root / relative).read_bytes())

def write(root, relative, value):
    (root / relative).write_text(json.dumps(value, indent=2) + '\n')

def run(root):
    return verify(root, read(root, TASKS), read(root, VERDICT), read(root, CLOCK))

def status():
    return subprocess.check_output(['git', '-C', str(R), 'status', '--porcelain', '-z', '--untracked-files=all'])

initial_status = status()
original_input_hashes = {p: hashlib.sha256((R / p).read_bytes()).hexdigest()
                         for p in (READER, CURRENT, TASKS, VERDICT, CLOCK)}
actual = run(R)
assert actual['passed'] is True and actual['webArtifactQualified'] is True
assert actual['clockActiveSeconds'] == 134383 and actual['remainingSeconds'] == 124817
assert actual['installationSelected'] is actual['productionReady'] is False
(OUT / 'actual-positive-result.json').write_text(json.dumps(actual, indent=2) + '\n')
parent_dir = Path(tempfile.mkdtemp(prefix='owned-current-guard-', dir=OUT))
owned = parent_dir / 'checkout'
registered = False
cases = []
cleanup = {'ownedWorktreeRegistered': False, 'ownedWorktreeRemoved': False,
           'ownedParentRemoved': False, 'globalPruneCalled': False}
try:
    subprocess.run(['git', '-C', str(R), 'worktree', 'add', '--detach', str(owned), EVIDENCE],
                   check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60)
    registered = True
    cleanup['ownedWorktreeRegistered'] = True
    # Only new/current inputs are overlaid; historical public files and Git source
    # identities remain those of the actual common object database.
    shutil.copytree(R / 'docs/qa/round22-2026-12-04', owned / 'docs/qa/round22-2026-12-04')
    for p in (CURRENT, TASKS, VERDICT, CLOCK, 'docs/production-readiness/round22-major-workflows.md'):
        shutil.copyfile(R / p, owned / p)
    overlay = run(owned)
    assert overlay == actual
    pristine = {p: (owned / p).read_bytes() for p in (CURRENT, TASKS, VERDICT, CLOCK)}
    failure_path = 'docs/qa/round22-2026-12-04/first-head-failure/failure-record.json'
    pristine[failure_path] = (owned / failure_path).read_bytes()

    def reset():
        for p, raw in pristine.items():
            (owned / p).write_bytes(raw)

    def refuse(name, mutate, detail):
        reset()
        evidence = mutate()
        try:
            run(owned)
        except ValueError as exc:
            frames = traceback.extract_tb(exc.__traceback__)
            assert str(exc) == 'round22_continuation_refused'
            case = {'name': name, 'refused': True, 'detail': detail,
                    'currentReaderCallSites': [{'line': frame.lineno, 'source': frame.line}
                        for frame in frames if frame.filename == str(reader)], **evidence}
        else:
            raise AssertionError('current_guard_accepted_' + name)
        cases.append(case)

    def update_aliases(cur, tasks, verdict):
        tasks['current_disposition']['latest_round22_source'] = copy.deepcopy(cur['summary'])
        verdict['latestRound22Source'] = copy.deepcopy(cur['summary'])
        write(owned, CURRENT, cur)
        write(owned, TASKS, tasks)
        write(owned, VERDICT, verdict)

    def selection():
        cur, tasks, verdict = (read(owned, p) for p in (CURRENT, TASKS, VERDICT))
        cur['webInstallationSelected'] = cur['summary']['webInstallationSelected'] = True
        update_aliases(cur, tasks, verdict)
        assert cur['summary'] == tasks['current_disposition']['latest_round22_source'] == verdict['latestRound22Source']
        return {'allCurrentSummaryAliasesMatchMutatedClaim': True,
                'changedClaim': 'webInstallationSelected=true'}

    refuse('coherent_web_installation_promotion', selection,
           'A genuine qualified artifact does not authorize an installed selection; matching summary aliases cannot override false acceptance boundaries.')

    def failure_rewrite():
        cur = read(owned, CURRENT)
        failure = read(owned, failure_path)
        assert failure['visibilityFailureCauseEstablished'] is False
        failure['visibilityFailureCauseEstablished'] = True
        write(owned, failure_path, failure)
        raw = (owned / failure_path).read_bytes()
        cur['firstHeadFailure'].update(bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest())
        write(owned, CURRENT, cur)
        assert cur['firstHeadFailure']['bytes'] == len(raw)
        assert cur['firstHeadFailure']['sha256'] == hashlib.sha256(raw).hexdigest()
        assert raw != subprocess.check_output(['git', '-C', str(owned), 'show',
            cur['source']['head'] + ':' + failure_path])
        return {'ordinaryDescriptorRehashedToMatchMutatedBytes': True,
                'retainedSourceHeadGitBytesRemainUnchanged': True,
                'changedClaim': 'original visibilityFailureCauseEstablished=true'}

    refuse('original_H1_cause_rewrite_after_descriptor_rebinding', failure_rewrite,
           'The fixed original failure hash and source-head Git binding reject rewritten history even after its ordinary size/hash descriptor is coherent.')

    def ack_rollback():
        cur, tasks, verdict = (read(owned, p) for p in (CURRENT, TASKS, VERDICT))
        assert cur['monitoring']['humanResponseObserved'] is True
        cur['monitoring']['humanResponseObserved'] = False
        cur['summary']['monitoringHumanResponseObserved'] = False
        tasks['current_disposition']['monitoring_current'] = copy.deepcopy(cur['monitoring'])
        verdict['monitoringCurrent'] = copy.deepcopy(cur['monitoring'])
        update_aliases(cur, tasks, verdict)
        assert cur['monitoring'] == tasks['current_disposition']['monitoring_current'] == verdict['monitoringCurrent']
        assert cur['summary'] == tasks['current_disposition']['latest_round22_source'] == verdict['latestRound22Source']
        return {'allCurrentMonitoringAndSummaryAliasesMatchMutatedClaim': True,
                'acceptedHistoricalOwnerEvidenceUnchanged': True,
                'changedClaim': 'humanResponseObserved=false'}

    refuse('coherent_owner_receipt_acknowledgement_rollback', ack_rollback,
           'The accepted owner observation and historical current-monitoring bytes remain authoritative; matching current aliases cannot erase the ACK.')
    reset()
    assert run(owned) == actual
finally:
    if registered:
        subprocess.run(['git', '-C', str(R), 'worktree', 'remove', '--force', '--force', str(owned)],
                       check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60)
        cleanup['ownedWorktreeRemoved'] = True
    if parent_dir.exists():
        shutil.rmtree(parent_dir)
    cleanup['ownedParentRemoved'] = not parent_dir.exists()
    listing = subprocess.check_output(['git', '-C', str(R), 'worktree', 'list', '--porcelain']).decode()
    assert str(owned) not in listing
    cleanup['ownedRegistrationAbsentAfterCleanup'] = True

assert status() == initial_status, 'Shared canonical Git status changed during independent review; inspect before claiming no edit.'
assert original_input_hashes == {p: hashlib.sha256((R / p).read_bytes()).hexdigest() for p in original_input_hashes}
end = dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
seconds = int((dt.datetime.fromisoformat(end[:-1]) - dt.datetime.fromisoformat(START[:-1])).total_seconds())
proof = {'contract': 'accesslobby.round22-independent-final-current-guard-review.v1',
         'passed': True, 'readerSha256': expected_reader,
         'completeCurrentReaderRead': True, 'actualUnmodifiedCanonicalPositivePassed': True,
         'ownedOverlayPositiveExactlyMatchedActualCanonicalResult': True,
         'restoredOwnedOverlayPositiveExactlyMatchedActualCanonicalResult': True,
         'cases': cases, 'cleanup': cleanup,
         'sharedCanonicalInputsUnchanged': True, 'sharedCanonicalGitStatusUnchanged': True,
         'originalInputSha256': original_input_hashes,
         'actualPositiveResultSha256': hashlib.sha256((OUT / 'actual-positive-result.json').read_bytes()).hexdigest(),
         'harnessSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
         'old267ControlsOrNativeFixturesReplayed': False,
         'fullPacketForgeryAcceptanceClaimed': False,
         'sourceOrHostChanged': False, 'mailSent': False, 'providerAction': False,
         'installationSelected': False, 'productionReady': False,
         'activeInterval': {'start': START, 'end': end, 'seconds': seconds,
             'unattendedWaitsCharged': False}}
(OUT / 'review.json').write_text(json.dumps(proof, indent=2) + '\n')
print(json.dumps({'passed': True, 'cases': [c['name'] for c in cases],
                  'allRefused': all(c['refused'] for c in cases), 'cleanup': cleanup,
                  'activeInterval': proof['activeInterval']}, indent=2))
