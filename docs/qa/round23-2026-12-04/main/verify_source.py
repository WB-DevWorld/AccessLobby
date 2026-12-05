#!/usr/bin/env python3
"""Exact provider-tool successor source proof; no image, native or host acceptance."""
import ast
from datetime import datetime
import fnmatch
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import zipfile

BASE = '18b1d0ff636d5b37f3620642babf7f65248ccca7'
PRIOR_TOOLS = 'd922c2cecd6d2fdc8c11b89b2c5d291f3d66510d'
PRIOR_EVIDENCE = 'ffef16567e278d5d11896d9fce071c0a00104ca5'
INVENTORY_PATH = 'docs/releases/round21-operator-tools-2026-12-04.json'
PROGRAM = 'infra/operations/diagnose_provider_anonymous.py'
TEST = 'infra/operations/test_diagnose_provider_anonymous.py'
RUNBOOK = 'docs/runbooks/provider-current-key-diagnostic.md'
QA = 'docs/qa/round23-2026-12-04/'
OPS_COMMAND = "python3 -m unittest discover -s infra/operations -p 'test_*.py' -v"
NEW_METHODS = {
    'test_preserved_unversioned_selection_uses_recorded_version_for_zero_request_prepare',
    'test_preserved_unversioned_selection_current_key_400_keeps_original_inputs_and_refusal',
    'test_missing_or_conflicting_recorded_version_refuses_before_native_client',
}


def require(value, message):
    if not value:
        raise ValueError(message)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def parse(raw):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result, 'duplicate JSON key')
            result[key] = value
        return result
    return json.loads(raw, object_pairs_hook=unique,
        parse_constant=lambda _: (_ for _ in ()).throw(ValueError('nonfinite_json')))


def git(repository, *args):
    return subprocess.check_output(['git', '-C', str(repository), *args], stderr=subprocess.PIPE, timeout=30)


def methods(raw):
    return [n.name for n in ast.walk(ast.parse(raw)) if isinstance(n, ast.FunctionDef) and n.name.startswith('test_')]


def operations_count(repository, source):
    files = git(repository, 'ls-tree', '-r', '--name-only', source, 'infra/operations').decode().splitlines()
    return sum(len(methods(git(repository, 'show', source + ':' + path))) for path in files
               if Path(path).name.startswith('test_') and path.endswith('.py'))


def build_inventory(repository, source):
    old = parse(git(repository, 'show', PRIOR_EVIDENCE + ':' + INVENTORY_PATH))
    require(old['source'] == PRIOR_TOOLS and len(old['files']) == 9, 'retained nine-file inventory')
    result = []
    for item in old['files']:
        path = item['path']
        raw = git(repository, 'show', source + ':' + path)
        metadata, actual_path = git(repository, 'ls-tree', source, '--', path).decode().strip().split('\t', 1)
        mode, kind, blob = metadata.split()
        require(actual_path == path and mode == '100644' and kind == 'blob'
                and blob == hashlib.sha1(b'blob ' + str(len(raw)).encode() + b'\0' + raw).hexdigest(), 'exact file blob/mode ' + path)
        if path != PROGRAM:
            require(raw == git(repository, 'show', PRIOR_TOOLS + ':' + path)
                    and len(raw) == item['bytes'] and sha(raw) == item['sha256'] and blob == item['gitBlobSha1'],
                    'unchanged prior qualified input ' + path)
        result.append({'path': path, 'mode': mode, 'gitBlobSha1': blob, 'bytes': len(raw), 'sha256': sha(raw),
                       'purpose': 'corrected_standalone_tool' if path == PROGRAM else 'unchanged_prior_qualified_input'})
    require(sum(item['path'] == PROGRAM for item in result) == 1, 'one corrected provider tool')
    return {'contract': 'accesslobby.round23-provider-tool-inventory.v1', 'source': source,
        'tree': git(repository, 'rev-parse', source + '^{tree}').decode().strip(), 'base': BASE,
        'previousQualifiedToolsSource': PRIOR_TOOLS, 'correctedTools': 1, 'changedToolPath': PROGRAM,
        'files': result, 'allFilesFromOneSource': True, 'allEightRetainedInputsMatchPriorQualification': True,
        'applicationRuntimeChanged': False, 'toolInstallationSelected': False,
        'actualExecutingHostBytesIndependentlyObserved': False, 'productionReady': False}


def verify_head_repeat(read, document, head, tree):
    """One actual failed-job repeat; retained successful aliases are not fresh work."""
    prefix = 'first-head-failure/'
    failure_raw = read(prefix + 'failure-record.json')
    require(sha(failure_raw) == 'f4c50c96f7be9a53c7ef6d15a9755bb6c5b0f260efb3014fa7baec8496f6de7f',
            'exact original first-head failure record')
    failure = parse(failure_raw)
    require(failure['source'] == head and failure['tree'] == tree and failure['base'] == BASE
            and failure['runId'] == 47444585298 and failure['jobId'] == 145430671074
            and failure['underlyingFailureCauseEstablished'] is False
            and failure['sourceHeadQualified'] is failure['unchangedWorkflowRetrySelected'] is False,
            'original dated failed state remains unchanged')
    require(len(failure['files']) == 10, 'all ten original failure references')
    for name, item in failure['files'].items():
        raw = read(prefix + name)
        require(len(raw) == item['bytes'] and sha(raw) == item['sha256'], 'original failure file ' + name)
    archive = read(prefix + 'archives/private-console.zip')
    require(len(archive) == 1817 and sha(archive) == 'dab71a5e1c6b9785da16c30cbdb1081526a856dc06f28ff7ea36aff530ff25c7',
            'exact original failed private-console archive')
    with zipfile.ZipFile(io.BytesIO(archive)) as opened:
        require(opened.namelist() == ['report.json'] and opened.testzip() is None, 'original failure archive member')
        member = opened.read('report.json')
    require(member == read(prefix + 'originals/private-console-report.json')
            and sha(member) == 'e570747b3b6de1cb14b4b9ee7d6e408f631b07f262b7fc99480a9f1e5b7c1835',
            'exact original failed native report')
    report = parse(member)
    require(report['source'] == failure['syntheticCommit'] and report['passed'] is False
            and report['failure']['phase'] == 'trusted_browser_console_navigation'
            and report['browserObservations']['firstRequestFailure']['networkCodes'] == ['ERR_NETWORK_CHANGED']
            and report['browserObservations']['credentialsFilled'] is False
            and report['browserObservations']['masterAuthentication'] is False
            and report['checks']['ownedResourcesCleaned'] is True
            and all(report['lastPrivateProbe'][key]['status'] == 200
                    and report['lastPrivateProbe'][key]['trustedTls'] is True for key in ('nonroot', 'root'))
            and report['connectProxyAtOutcome']['acceptedTunnels'] == report['connectProxyAtOutcome']['upstreamConnected'] == 1,
            'observed network-change category before credentials with TLS and cleanup retained')
    request = document('head-repeat/request.json')
    require(request['contract'] == 'accesslobby.round23-one-failed-job-rerun-request.v1'
            and request['source'] == head and request['tree'] == tree and request['runId'] == failure['runId']
            and request['originalFailedJobId'] == failure['jobId']
            and type(request['maxRerunsSelected']) is int and request['maxRerunsSelected'] == 1
            and request['originalNetworkCategory'] == 'ERR_NETWORK_CHANGED'
            and request['underlyingCauseEstablished'] is request['credentialsHadBeenFilled'] is request['sourceOrChecksChanged'] is False
            and set(request['response']) == {'success'} and request['response']['success'] is True,
            'one actual unchanged failed-job request')
    requested = datetime.fromisoformat(request['observedRequestedAt'])
    require(datetime.fromisoformat(report['completedAt']) < requested, 'repeat requested after retained original failure')
    first = document('head-repeat/ci-run-attempt1.json')
    second = document('head-repeat/ci-run-attempt2.json')
    current = document('head-repeat/ci-run-current.json')
    for run, attempt, conclusion in ((first, 1, 'failure'), (second, 2, 'success'), (current, 2, 'success')):
        require(run['id'] == failure['runId'] and type(run['run_attempt']) is int
                and run['run_attempt'] == attempt and run['head_sha'] == head
                and run['name'] == 'CI' and run['event'] == 'pull_request'
                and run['status'] == 'completed' and run['conclusion'] == conclusion,
                'actual completed CI attempt and no third attempt')
    require(datetime.fromisoformat(second['run_started_at']) >= requested, 'actual repeat start chronology')
    original = document('head-repeat/ci-jobs-attempt1.json')['jobs']
    repeated = document('head-repeat/ci-jobs-attempt2.json')['jobs']
    names = {'verify', 'iam-smoke', 'private-iam-console', 'native-postgres-inspection'}
    require(len(original) == len(repeated) == 4 and {j['name'] for j in original} == {j['name'] for j in repeated} == names,
            'all actual first/second-attempt job metadata')
    require(len({j['id'] for j in original}) == len({j['id'] for j in repeated}) == 4,
            'unique actual job identities per attempt')
    require(all(j['run_id'] == failure['runId'] and j['head_sha'] == head and j['status'] == 'completed'
                and type(j['run_attempt']) is int and j['run_attempt'] == attempt
                for attempt, group in ((1, original), (2, repeated)) for j in group),
            'actual job source, completion and attempt joins')
    failed = next(j for j in original if j['name'] == 'private-iam-console')
    retry = next(j for j in repeated if j['name'] == 'private-iam-console')
    require(failed['id'] == failure['jobId'] and failed['conclusion'] == 'failure'
            and retry['id'] not in {j['id'] for j in original} and retry['conclusion'] == 'success'
            and datetime.fromisoformat(retry['started_at']) >= requested
            and all(s['conclusion'] in ('success', 'skipped') for s in retry['steps']), 'only failed console has a new successful execution')
    retained = [j for j in original if j['id'] != failed['id']]
    require(all(j['conclusion'] == 'success' and datetime.fromisoformat(j['completed_at']) <= requested for j in retained),
            'three completed successful original executions retained')
    selected_jobs = sorted([*retained, retry], key=lambda j: j['id'])
    selected_raw = read('head-repeat/selected-head-checkout-receipts.json')
    selected_checkouts = parse(selected_raw)['jobs']
    selected_names = names | {'iam-theme'}
    require(len(selected_checkouts) == 5 and {row['name'] for row in selected_checkouts} == selected_names
            and len({row['jobId'] for row in selected_checkouts}) == 5,
            'five unique selected head checkout identities')
    theme_jobs = document(prefix + 'theme-jobs-observed-232322.json')['jobs']
    require(len(theme_jobs) == 1 and theme_jobs[0]['name'] == 'iam-theme'
            and theme_jobs[0]['status'] == 'completed' and theme_jobs[0]['conclusion'] == 'success',
            'retained original successful head theme identity')
    metadata = {job['name']: job for job in [*selected_jobs, theme_jobs[0]]}
    def valid_checkout(row):
        return (type(row.get('jobId')) is int and row['jobId'] > 0
            and type(row.get('runId')) is int and row['runId'] > 0
            and type(row.get('decodedLogBytes')) is int and row['decodedLogBytes'] > 0
            and isinstance(row.get('decodedLogSha256'), str)
            and re.fullmatch(r'[0-9a-f]{64}', row['decodedLogSha256']) is not None
            and row.get('checkoutCommit') == failure['syntheticCommit']
            and isinstance(row.get('originalCheckoutLine'), str)
            and row['originalCheckoutLine'].endswith('Z ' + failure['syntheticCommit'])
            and type(row.get('runAttempt')) is int
            and row['runAttempt'] == (2 if row['name'] == 'private-iam-console' else 1))
    require(all(valid_checkout(row) and row['jobId'] == metadata[row['name']]['id']
                and row['runId'] == metadata[row['name']]['run_id'] for row in selected_checkouts),
            'selected head checkout source, role, attempt and strict log identity')
    pairs = document('head-repeat/carried-forward-log-receipt.json')['jobs']
    checkouts = document('head-repeat/original-checkout-receipts.json')['jobs']
    require(len(pairs) == len(checkouts) == 3
            and len({row['jobId'] for row in checkouts}) == 3 and all(valid_checkout(row) for row in checkouts)
            and {p['name'] for p in pairs} == {p['name'] for p in checkouts} == names - {'private-iam-console'},
            'all three retained alias/log pairs')
    for original_job in retained:
        alias = next(j for j in repeated if j['name'] == original_job['name'])
        pair = next(p for p in pairs if p['name'] == original_job['name'])
        checkout = next(p for p in checkouts if p['name'] == original_job['name'])
        selected_checkout = next(p for p in selected_checkouts if p['jobId'] == original_job['id'])
        require(checkout == selected_checkout, 'retained original checkout equals selected actual head checkout')
        require(alias['id'] != original_job['id'] and alias['conclusion'] == 'success'
                and all(alias[key] == original_job[key] for key in ('run_id', 'head_sha', 'name', 'status',
                    'conclusion', 'started_at', 'completed_at', 'steps'))
                and pair['originalJobId'] == original_job['id'] and pair['secondAttemptAliasId'] == alias['id']
                and pair['identicalReturnedDecodedLogBytes'] is True
                and pair['originalDecodedLogSha256'] == pair['aliasDecodedLogSha256'] == checkout['decodedLogSha256']
                and pair['originalDecodedLogBytes'] == pair['aliasDecodedLogBytes'] == checkout['decodedLogBytes']
                and checkout['jobId'] == original_job['id'] and checkout['runId'] == failure['runId']
                and checkout['checkoutCommit'] == failure['syntheticCommit']
                and failure['syntheticCommit'] in checkout['originalCheckoutLine'], 'same original execution behind second-attempt alias')
    return {'ciRunId': failure['runId'], 'jobs': selected_jobs, 'newConsoleJobId': retry['id'],
            'attemptByJobId': {j['id']: (2 if j['id'] == retry['id'] else 1) for j in selected_jobs},
            'selectedHeadCheckoutReceiptsSha256': sha(selected_raw)}


def verify(repository, evidence):
    repository, evidence = Path(repository).resolve(), Path(evidence).resolve()
    hashes = {}

    def read(name):
        relative = PurePosixPath(name)
        require(not relative.is_absolute() and '..' not in relative.parts, 'bounded packet path')
        path = evidence.joinpath(*relative.parts)
        require(path.is_file() and not path.is_symlink(), 'regular packet file ' + name)
        raw = path.read_bytes()
        hashes[name] = sha(raw)
        return raw

    def document(name):
        return parse(read(name))

    binding = document('source-binding.json')
    phase, source, tree = binding['phase'], binding['source'], binding['tree']
    require(binding['contract'] == 'accesslobby.round23-provider-tool-source-binding.v1'
            and binding['base'] == BASE and phase in ('head', 'main')
            and all(isinstance(v, str) and re.fullmatch(r'[0-9a-f]{40}', v) for v in (source, tree)), 'exact source identities')
    require(git(repository, 'rev-parse', source + '^{tree}').decode().strip() == tree, 'actual source tree')
    if phase == 'head':
        actual_source = binding['syntheticCommit']
        raw = read('pr-commit-object.txt')
        require(hashlib.sha1(b'commit ' + str(len(raw)).encode() + b'\0' + raw).hexdigest() == actual_source,
                'original synthetic commit identity')
        header = raw.split(b'\n\n', 1)[0].decode().splitlines()
        require([line[5:] for line in header if line.startswith('tree ')] == [tree]
                and [line[7:] for line in header if line.startswith('parent ')] == [BASE, source], 'actual synthetic tree/parents')
        lineage = binding['sourceLineage']
        require(lineage and lineage[-1] == source
                and git(repository, 'rev-list', '--reverse', BASE + '..' + source).decode().splitlines() == lineage,
                'complete preserved source lineage')
        for parent, child in zip([BASE, *lineage], lineage):
            require(git(repository, 'show', '-s', '--format=%P', child).decode().strip().split() == [parent], 'direct source lineage')
        event = 'pull_request'
    else:
        actual_source = source
        require(git(repository, 'show', '-s', '--format=%P', source).decode().strip().split() == [BASE, binding['headSource']]
                and git(repository, 'rev-parse', binding['headSource'] + '^{tree}').decode().strip() == tree, 'actual equal-tree main merge')
        raw = read('actual-main-commit-object.txt')
        require(hashlib.sha1(b'commit ' + str(len(raw)).encode() + b'\0' + raw).hexdigest() == source,
                'original actual-main commit identity')
        event = 'push'
    changed = git(repository, 'diff', '--name-only', BASE, source).decode().splitlines()
    require({PROGRAM, TEST, RUNBOOK} <= set(changed)
            and all(path in (PROGRAM, TEST, RUNBOOK, 'CURRENT-WORK.md') or path.startswith(QA) for path in changed),
            'reviewed provider helper/test/documentation scope')
    require(git(repository, 'diff', '--name-only', BASE, source, '--', 'infra/operations').decode().splitlines()
            == [PROGRAM, TEST], 'only provider helper and its affected tests changed')
    for path in ('apps', 'examples', 'infra/keycloak', 'infra/iam-gateway', 'infra/private-iam', 'infra/scripts',
                 'integrations/wordpress', '.github/workflows', 'package.json', 'pnpm-lock.yaml',
                 'pnpm-workspace.yaml', '.gitattributes', '.dockerignore'):
        require(git(repository, 'rev-parse', BASE + ':' + path) == git(repository, 'rev-parse', source + ':' + path),
                'unchanged application/control input ' + path)
    original = git(repository, 'show', BASE + ':' + PROGRAM)
    replacements = [
        (b"        version = text(selection.get('version_id'))\n",
         b"        selected_version = text(selection['version_id']) if 'version_id' in selection else None\n"),
        (b"        snapshot = exact(row.get('snapshot'), ['size', 'etag', 'last_modified', 'version_id'])\n",
         b"        snapshot = exact(row.get('snapshot'), ['size', 'etag', 'last_modified', 'version_id'])\n        version = text(snapshot['version_id'])\n"),
        (b"        if (snapshot['etag'] != selection['expected_etag'] or snapshot['version_id'] != version\n",
         b"        if (snapshot['etag'] != selection['expected_etag'] or (selected_version is not None and selected_version != version)\n"),
    ]
    expected = original
    for before, after in replacements:
        require(expected.count(before) == 1, 'one reviewed source correction location')
        expected = expected.replace(before, after, 1)
    current = git(repository, 'show', source + ':' + PROGRAM)
    require(current == expected, 'exact recorded-snapshot fallback, retained original joins')
    prior_methods = set(methods(git(repository, 'show', BASE + ':' + TEST)))
    provider_methods = set(methods(git(repository, 'show', source + ':' + TEST)))
    require(len(prior_methods) == 19 and len(provider_methods) == 22
            and provider_methods == prior_methods | NEW_METHODS, 'all prior cases plus three affected groups retained')
    ops_count = operations_count(repository, source)
    require(operations_count(repository, BASE) == 209 and ops_count == 212, 'actual operations source discovery count')
    private_workflow = git(repository, 'show', source + ':.github/workflows/private-operator-tools.yml').decode()
    private_patterns = set(re.findall(r'^      - (.+)$', private_workflow.split('permissions:', 1)[0], flags=re.M))
    require('infra/operations/*offhost*' in private_patterns
            and not any(fnmatch.fnmatchcase(path, pattern) for path in changed for pattern in private_patterns),
            'no private-operator path trigger; six unchanged jobs not manufactured')
    inventory = document('operator-inventory.json')
    require(inventory == build_inventory(repository, source), 'complete actual nine-file source inventory')
    local_path = binding['localAuthorProofPath']
    require(local_path == QA + 'provider-source/provider-successor-proof.json',
            'bounded source-owned local proof path')
    local_raw = git(repository, 'show', source + ':' + local_path)
    require(local_raw == read('originals/local-author-proof.json'), 'exact committed owned local proof')
    local = parse(local_raw)
    require(local['contract'] == 'accesslobby.round23-provider-selection-successor-proof.v1'
            and local['base'] == BASE and local['sourceFiles'][PROGRAM]['sha256'] == sha(current)
            and local['sourceFiles'][TEST]['sha256'] == sha(git(repository, 'show', source + ':' + TEST))
            and local['originalRealProviderRefusal'] == {'at': '2026-12-04T22:45:38Z',
                'error': 'invalid_object_selection', 'requestsAttempted': 0, 'preservedAsHistory': True}
            and local['before']['newPositiveCasesFailed'] == 2 and local['before']['requestsAttempted'] == 0
            and local['final']['focusedGroupsPassed'] == 5 and local['final']['newGroups'] == 3
            and all(local['final'][key] is True for key in ('zeroRequestPreparePassed', 'actualOwnedTlsCurrentKey400Passed',
                'originalThreeInputBytesUnchanged', 'probeApprovedOriginalConfigDigestMatched',
                'fixedNoAuthRangeQueryOrBodySemanticsPreserved', 'privacyRemainsUnconfirmed'))
            and local['actualProviderRequests'] == local['actualHostCalls'] == 0
            and local['applicationRuntimeChanged'] is local['productionReady'] is False,
            'source-bound before/after proof and original real refusal retained')
    require(set(local['logSha256']) == {'omitted-version-before.log', 'omitted-version-after.log',
                                      'omitted-version-final.log'}, 'complete original local test logs')
    for name, value in local['logSha256'].items():
        log_raw = git(repository, 'show', source + ':' + QA + 'provider-source/' + name)
        require(sha(log_raw) == value and log_raw == read('originals/local/' + name), 'exact source-owned local log ' + name)
    review_path = binding['independentReviewPath']
    require(review_path == QA + 'provider-source/independent-review/review.json', 'bounded independent review path')
    review_raw = git(repository, 'show', source + ':' + review_path)
    require(review_raw == read('originals/independent-review.json'),
            'exact committed independent review identity')
    review = parse(review_raw)
    require(review['contract'] == 'accesslobby.round23-provider-successor-independent-review.v1'
            and review['approvedWithinReviewedScope'] is True and review['base'] == BASE
            and all(review['sourceFiles'][path]['sha256'] == sha(git(repository, 'show', source + ':' + path))
                    for path in (PROGRAM, TEST, RUNBOOK))
            and review['originalRealRefusalPreserved'] == {'at': '2026-12-04T22:45:38Z',
                'error': 'invalid_object_selection', 'requestsAttempted': 0}
            and review['actualPrivateSnapshotVersionExistsEstablished'] is review['upstreamRecordAuthenticityEstablished'] is False
            and review['newBypassFound'] is review['diagnosticPrivacyOrCaptureAcceptanceBroadened'] is False
            and review['actualProviderRequests'] == 0 and review['installationSelected'] is review['productionReady'] is False,
            'independent affected-scope approval and retained limits')
    controls_path = QA + 'provider-source/independent-review/focused-controls.json'
    controls_raw = git(repository, 'show', source + ':' + controls_path)
    require(controls_raw == read('originals/independent-controls.json')
            and review['independentControls']['path'] == 'focused-controls.json'
            and sha(controls_raw) == review['independentControls']['sha256'], 'exact independent control report')
    controls = parse(controls_raw)
    require(controls['contract'] == 'accesslobby.round23-provider-independent-focused-controls.v1'
            and controls['passed'] is True and controls['controlsRun'] == 2
            and all(controls[key] is True for key in ('ownedTlsCurrentKey400PositivePassed',
                'omittedOptionalSelectionVersionPreserved', 'duplicateSnapshotVersionBeforeAnyClientRefused',
                'approvedConfigNotRewrittenDuringDiagnostic', 'originalInspectorResultOrPrivateInputsNotRewrittenDuringDiagnostic',
                'sourceWorktreeUnchanged', 'ownedFixtureDirectoryRemoved'))
            and controls['actualExistingProviderRequests'] == 0 and controls['hostInstallationSelected'] is False
            and controls['productionReady'] is False, 'actual independent positive/refusal and owned cleanup')
    control_log = git(repository, 'show', source + ':' + QA + 'provider-source/independent-review/focused-controls.log')
    require(sha(control_log) == controls['logSha256'] and control_log == read('originals/independent-controls.log'),
            'exact independent actual control log')

    head_source = source if phase == 'head' else binding['headSource']
    repeated_head = verify_head_repeat(read, document, head_source, tree)
    runs = document('runs.json')['workflow_runs']
    run_ids = binding['runIds']
    require(len(runs) == 2 and {r['name'] for r in runs} == {'CI', 'Keycloak theme'}
            and {r['id'] for r in runs} == {run_ids['ci'], run_ids['theme']}
            and all(r['status'] == 'completed' and r['conclusion'] == 'success' for r in runs), 'two exact successful workflows')
    query = document('run-query-receipt.json')
    require(query['tool'] == 'github.fetch_commit_workflow_runs' and query['repository'] == 'WB-DevWorld/AccessLobby'
            and query['commitSha'] == source and query['event'] == event
            and query['responseSha256'] == hashes['runs.json'], 'actual source-filtered run query')
    ci_run, theme_run = document('ci-run.json'), document('theme-run.json')
    expected_ci_attempt = 2 if phase == 'head' else 1
    for run, name, run_id, attempt in ((ci_run, 'CI', run_ids['ci'], expected_ci_attempt),
                                      (theme_run, 'Keycloak theme', run_ids['theme'], 1)):
        require(run['id'] == run_id and run['name'] == name and run['head_sha'] == source
                and run['event'] == event and run['run_attempt'] == attempt
                and run['status'] == 'completed' and run['conclusion'] == 'success', 'exact current stage run/attempt ' + name)
    require(binding['ciExecutionModel'] == ('one_failed_job_repeat' if phase == 'head' else 'single_attempt'),
            'declared actual CI execution origin model')
    all_jobs = []
    for kind, names in [('ci', {'verify', 'iam-smoke', 'private-iam-console', 'native-postgres-inspection'}),
                        ('theme', {'iam-theme'})]:
        jobs = document(kind + '-jobs.json')['jobs']
        require(len(jobs) == len(names) and {j['name'] for j in jobs} == names
                and len({j['id'] for j in jobs}) == len(binding['jobIds'][kind]) == len(names)
                and {j['id'] for j in jobs} == set(binding['jobIds'][kind]), 'complete actual job set ' + kind)
        require(all(j['run_id'] == run_ids[kind] and j['status'] == 'completed' and j['conclusion'] == 'success'
                    and all(s['conclusion'] in ('success', 'skipped') for s in j['steps']) for j in jobs),
                'all actual source job steps passed ' + kind)
        if kind == 'ci' and phase == 'head':
            require(run_ids['ci'] == repeated_head['ciRunId']
                    and jobs == repeated_head['jobs'], 'three first executions plus the one actual repeated console')
        all_jobs.extend(jobs)
    require(len({j['id'] for j in all_jobs}) == 5, 'five distinct successful execution identities')
    outer_checkout_raw = read('job-log-source-receipt.json')
    if phase == 'head':
        require(outer_checkout_raw == read('head-repeat/selected-head-checkout-receipts.json'),
                'embedded selected head checkouts equal actual outer head checkout bytes')
    checkouts = parse(outer_checkout_raw)['jobs']
    require(len(checkouts) == 5 and {j['jobId'] for j in checkouts} == {j['id'] for j in all_jobs},
            'all five actual checkout receipts')
    require(all(j['checkoutCommit'] == actual_source and re.fullmatch(r'[0-9a-f]{64}', j['decodedLogSha256'])
                and type(j['decodedLogBytes']) is int and j['decodedLogBytes'] > 0
                and actual_source in j['originalCheckoutLine'] for j in checkouts), 'actual per-job checkout/log identity')
    job_by_id = {job['id']: job for job in all_jobs}
    require(all(row['runId'] == job_by_id[row['jobId']]['run_id']
                and row['name'] == job_by_id[row['jobId']]['name'] for row in checkouts), 'checkout role/run joins')
    require(all(row['runAttempt'] == (repeated_head['attemptByJobId'][row['jobId']]
                if phase == 'head' and row['name'] != 'iam-theme' else 1) for row in checkouts),
            'actual retained or new execution attempt behind each checkout')
    verify_job = next(j for j in all_jobs if j['name'] == 'verify')
    checkout = next(j for j in checkouts if j['jobId'] == verify_job['id'])
    require(next(s for s in verify_job['steps'] if s['name'] == 'Run ' + OPS_COMMAND)['conclusion'] == 'success',
            'actual affected operations step succeeded')
    receipt = document('provider-operations-log-receipt.json')
    require(receipt['contract'] == 'accesslobby.round23-provider-operations-log-receipt.v1'
            and receipt['source'] == source and receipt['actualSource'] == actual_source
            and receipt['jobId'] == verify_job['id']
            and receipt['decodedLogSha256'] == checkout['decodedLogSha256']
            and type(receipt['decodedLogBytes']) is int and receipt['decodedLogBytes'] == checkout['decodedLogBytes']
            and receipt['providerScriptSha256'] == sha(current)
            and receipt['providerTestSha256'] == sha(git(repository, 'show', source + ':' + TEST)),
            'actual affected step and exact same verify-log bytes/source inputs')
    require('##[group]Run ' + OPS_COMMAND in receipt['originalStepStartLine']
            and '##[group]Run systemd-analyze verify infra/operations/*.service infra/operations/*.timer'
                in receipt['originalNextStepStartLine']
            and re.search(r'Z Ran 212 tests in [0-9.]+s$', receipt['operationsOriginalSummaryLine'])
            and re.search(r'Z OK$', receipt['operationsOriginalOkLine']), 'actual full source-derived operations success')
    observations = receipt['providerOriginalObservations']
    require(len(observations) == 22 and {o['method'] for o in observations} == provider_methods, 'all actual affected provider methods')
    for observed in observations:
        line = observed['originalOutcomeLines']
        require(re.search(r'\b' + re.escape(observed['method']) + r' \(test_diagnose_provider_anonymous\.[^)]+\) \.\.\. ', line)
                and (line.endswith(' ... ok') or re.search(r'\n[^\n]*Z ok$', line))
                and not re.search(r' \.\.\. (?:FAIL|ERROR)', line), 'actual provider test pass ' + observed['method'])
    return {'contract': 'accesslobby.round23-provider-tool-qualification.v1', 'passed': True,
        'phase': phase, 'source': source, 'tree': tree, 'base': BASE, 'actualExecutedSource': actual_source,
        'applicableJobsPassed': 5, 'providerOpsTestsPassed': ops_count, 'providerDiagnosticGroupsPassed': 22,
        'newProviderGroupsPassed': 3, 'operatorInventoryFilesVerified': 9, 'providerToolOnlyScopeVerified': True,
        'onlyProviderDiagnosticProgramChanged': True, 'otherEightToolInputsUnchanged': True,
        'originalProviderRefusalPreserved': True, 'ownedBeforeAndAfterSourceBound': True,
        'independentReviewSourceBound': True, 'independentReviewApprovedWithinScope': True,
        'firstHeadFailurePreserved': True, 'firstHeadFailureUnderlyingCauseEstablished': False,
        'headFailedJobRepeatObservedExactlyOnce': True, 'headCiAttemptsObserved': [1, 2],
        'headSecondAttemptNewExecutions': 1, 'headCarriedForwardSuccessfulExecutions': 3,
        'headRepeatedConsoleJobId': repeated_head['newConsoleJobId'],
        'headSelectedCheckoutReceiptsSha256': repeated_head['selectedHeadCheckoutReceiptsSha256'],
        'providerScriptSha256': sha(current),
        'operatorInventorySha256': hashes['operator-inventory.json'],
        'headQualified': phase == 'head', 'mainQualified': phase == 'main',
        'applicationRuntimeChanged': False, 'newApplicationImageQualificationClaimed': False,
        'nativeArchiveQualificationClaimed': False, 'newNativeArchiveQualificationClaimed': False,
        'hostToolExecutionObserved': False, 'privateOperatorSixFreshlyQualified': False,
        'actualProviderPrivacyAccepted': False, 'originalPrivateSnapshotVersionEstablished': False,
        'operatorToolInstallationSelected': False, 'applicationReleaseSelected': False,
        'iamImageSelected': False, 'hostInstallationAccepted': False, 'productionReady': False,
        'liveChanges': False, 'scope': 'corrected_provider_diagnostic_source_only_eight_inputs_retained',
        'evidenceSha256': hashes}


if __name__ == '__main__':
    print(json.dumps(verify(sys.argv[1], sys.argv[2]), indent=2))
