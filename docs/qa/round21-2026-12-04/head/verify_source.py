#!/usr/bin/env python3
"""Read-only Round21 tool-source proof; no image/host/recovery acceptance."""
from datetime import datetime
import ast
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import zipfile

BASE = 'ebb70ac2826baac072d079d354ac571eeb3c90dd'
PRODUCTION = {'ops_core.py', 'inspect_native_gzip.py', 'inspect_native_postgres.py'}
FIXTURE = {'ci_native_postgres_inspection.py', 'native-postgres-fixture/Dockerfile', 'native-postgres-fixture/run.py'}
TOOLS = {'infra/operations/inspect_monitor_receipt.py', 'infra/operations/diagnose_provider_anonymous.py',
         'infra/operations/inspect_native_postgres.py', 'examples/reference-consumer/inspect-runtime.mjs'}
NEW_SOURCE = TOOLS | {'infra/operations/test_inspect_monitor_receipt.py',
    'infra/operations/test_diagnose_provider_anonymous.py', 'infra/operations/test_inspect_native_postgres.py',
    'infra/operations/test_ci_native_postgres_inspection.py',
    'examples/reference-consumer/test/inspect-runtime.test.mjs', '.github/workflows/ci.yml',
    'CURRENT-WORK.md', 'docs/production-readiness/round21-major-workflows.md',
    *('infra/operations/' + name for name in FIXTURE)}
CASE_ERRORS = [('valid', None), ('reader_pin_mismatch', 'native_reader_digest_mismatch'),
    ('pgdmp_only', 'native_reader_refused_archive'), ('truncated_genuine_toc', 'native_reader_refused_archive'),
    ('native_toc_version_mismatch', 'matching_native_postgres_version_required'), ('crc_reverified', 'invalid_native_gzip'),
    ('toc_output_limit', 'native_toc_output_limit_exceeded'), ('toc_entry_limit', 'native_toc_entry_limit_exceeded')]
FALSE = ('archiveDataBlocksValidated', 'databaseRestored', 'genuineLoginVerified', 'recoverabilityAccepted',
         'productionReady', 'liveChanges', 'encryptionVerified')
LIMITS = {'max-compressed-bytes': 4 * 1024 ** 2, 'max-plaintext-bytes': 8 * 1024 ** 2,
    'max-toc-bytes': 4 * 1024 ** 2, 'max-toc-entries': 100000, 'total-timeout-seconds': 30,
    'reader-memory-bytes': 256 * 1024 ** 2, 'reader-cpu-seconds': 10}


def require(value, message):
    if not value:
        raise ValueError(message)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def digest(value, prefix=''):
    return isinstance(value, str) and re.fullmatch(re.escape(prefix) + r'[0-9a-f]{64}', value) is not None


def verify_native(repository, report, source, actual_source):
    def git(*args):
        return subprocess.check_output(['git', '-C', str(repository), *args], stderr=subprocess.PIPE)
    require(report['contract'] == 'accesslobby.native-postgres-production-ci.v1' and report['passed'] is True
            and report['sourceSha'] == actual_source and report['nativeProductionRunnerExercised'] is True
            and report['nativeAdapterSubstituted'] is False and report['actualExistingProvider'] == 'NOT_RUN', 'actual native full production runner')
    require(all(report[k] is False for k in FALSE) and report['providerCaptureTrustEstablished'] is False, 'CI structural-only scope')
    require(set(report['sourceFilesSha256']) == PRODUCTION and set(report['fixtureSourceFilesSha256']) == FIXTURE,
            'complete source/fixture byte closures')
    for mapping in (report['sourceFilesSha256'], report['fixtureSourceFilesSha256']):
        for path, value in mapping.items():
            require(value == sha(git('show', source + ':infra/operations/' + path)), 'exact executed source bytes ' + path)
    require(report['serverVersionNum'] == 170011 and report['readerPinProvenance'] == 'independently_observed_owned_postgres17_11_service_image_bytes'
            and digest(report['readerSha256']) and report['producerVersion'].startswith('pg_dump (PostgreSQL) 17.11')
            and report['readerVersion'].startswith('pg_restore (PostgreSQL) 17.11'), 'native service/version/reader pin')
    for kind in ('postgres', 'python'):
        require(digest(report[kind + 'ImageId'], 'sha256:') and re.fullmatch(r'(?:docker.io/library/)?' + kind + r'@sha256:[0-9a-f]{64}', report[kind + 'ImageRepoDigest']), 'immutable fixture base image ' + kind)
    require(digest(report['fixtureImageId'], 'sha256:') and digest(report['ownedArchiveSha256'])
            and 1024 <= report['ownedArchiveBytes'] <= 4 * 1024 ** 2, 'owned genuine custom archive size/digest')
    require(report['isolation'] == {'networkMode': 'none', 'readonlyRootfs': True, 'capabilitiesDropped': 'ALL',
            'privateTmpfs': True, 'memoryBytes': 512 * 1024 ** 2, 'cpus': 1,
            'singleSyntheticArchiveBindObserved': True, 'archiveMountReadOnlyObserved': True,
            'archiveMountSourceMatchedOwnedInput': True,
            'archiveMountDestination': '/fixture-inputs/archive.dump'}, 'actual offline/read-only fixture profile and exact readonly archive bind')
    cleanup = report['cleanup']
    require(cleanup['passed'] is True and cleanup['errors'] == []
            and all(cleanup[k] is True for k in ('ownedDatabaseRemoved', 'ownedContainerRemoved', 'ownedImageRemoved', 'newPythonImageReferenceRemoved', 'privateInputsAbsent'))
            and cleanup['existingServiceRemoved'] is False and cleanup['existingDatabaseTablesChanged'] is False, 'complete owned cleanup')
    fixture = report['fixture']
    require(fixture['contract'] == 'accesslobby.native-postgres-production-runner-fixture.v1' and fixture['passed'] is True
            and fixture['nativeProductionRunnerExercised'] is True and fixture['nativeAdapterSubstituted'] is False
            and fixture['sourceFilesSha256'] == report['sourceFilesSha256'] and fixture['readerSha256'] == report['readerSha256']
            and fixture['fixtureRunnerSha256'] == report['fixtureSourceFilesSha256']['native-postgres-fixture/run.py']
            and re.fullmatch(r'3\.12\.[0-9]+', fixture['pythonVersion']), 'actual Python/native production fixture bindings')
    require(all(fixture[k] is False for k in FALSE) and fixture['providerCaptureTrustEstablished'] is False
            and fixture['actualExistingProvider'] == 'NOT_RUN', 'native fixture structural-only scope')
    require(len(fixture['cases']) == len(fixture['productionReports']) == 8, 'all eight original native cases')
    for index, (name, error) in enumerate(CASE_ERRORS):
        case, production = fixture['cases'][index], fixture['productionReports'][index]
        expected_limits = {**LIMITS, **({'max-toc-bytes': 1024} if name == 'toc_output_limit' else {'max-toc-entries': 1} if name == 'toc_entry_limit' else {})}
        require(case['case'] == name and case['passed'] is True and case['error'] == error
                and case['productionResult'] is (error is None) and case['configuredLimits'] == expected_limits
                and case['fixturePriorCrcClaimIntentionallyContradictory'] is (name == 'crc_reverified'), 'native case result/limit ' + name)
        require(production['contract'] == 'accesslobby.native-postgres-toc-inspection.v1'
                and production['passed'] is (error is None)
                and all(production[k] is False for k in ('plaintextPublished', 'databaseConnectionAttempted', 'databaseRestored', 'recoverabilityAccepted', 'productionReady', 'liveChanges')), 'production negative scope ' + name)
        if error:
            require(production['error'] == error, 'exact production refusal ' + name)
        else:
            require(all(production[k] is True for k in ('readerPinMatched', 'sealedReaderBytesExecuted', 'gzipIntegrityReverified', 'nativeTocParsed', 'temporaryPlaintextRemoved'))
                    and all(production[k] is False for k in ('readerProvenanceIndependentlyVerified', 'archiveDataBlocksValidated', 'sqlValidityVerified', 'producerAuthenticityEstablished', 'captureChecksumProvenanceVerified', 'encryptionVerified', 'genuineLoginVerified')),
                    'positive structural proof with explicit trust limits')
            require(production['scope'] == 'offline_retained_gzip_and_native_custom_archive_default_toc_only'
                    and production['readerSha256'] == report['readerSha256']
                    and production['plaintextSha256'] == report['ownedArchiveSha256']
                    and production['plaintextBytes'] == report['ownedArchiveBytes']
                    and production['readerVersionObserved'] == production['databaseVersionObserved'] == production['dumpVersionObserved'] == '17.11'
                    and production['archiveFormatObserved'] == 'CUSTOM' and production['archiveVersionObserved'] == '1.16-0'
                    and production['compressionObserved'] == 'none', 'genuine uncompressed custom archive profile')
            require(120 <= production['defaultSelectedTocEntryCount'] <= production['reportedTocEntryCount'] <= 100000
                    and production['tocClassPrefixesObserved']['TABLE'] >= 60
                    and production['tocClassPrefixesObserved']['TABLE DATA'] >= 60, 'actual bounded native TOC prefix observations')
            require(all(digest(production[k]) for k in ('inspectionReportSha256', 'gzipReportSha256', 'compressedSha256', 'plaintextSha256', 'tocSha256')), 'native report complete digests')
    return {'passed': True, 'nativeProductionRunnerExercised': True, 'eightNativeCasesIndependentlyChecked': True}


def verify(repository, evidence):
    repository, evidence = Path(repository).resolve(), Path(evidence).resolve()
    hashes = {}

    def read(name):
        raw = (evidence / name).read_bytes()
        hashes[name] = sha(raw)
        return raw

    def document(name):
        return json.loads(read(name))

    def git(*args):
        return subprocess.check_output(['git', '-C', str(repository), *args], stderr=subprocess.PIPE)

    binding = document('source-binding.json')
    require(binding['contract'] == 'accesslobby.round21-source-binding.v1' and binding['base'] == BASE,
            'exact Round20 base')
    phase, source, tree = binding['phase'], binding['source'], binding['tree']
    require(phase in ('head', 'main') and all(re.fullmatch(r'[0-9a-f]{40}', v) for v in (source, tree)), 'source identities')
    require(git('rev-parse', source + '^{tree}').decode().strip() == tree, 'actual source tree')
    if phase == 'head':
        raw = read('pr-commit-object.txt')
        actual_source = binding['syntheticCommit']
        require(hashlib.sha1(b'commit ' + str(len(raw)).encode() + b'\0' + raw).hexdigest() == actual_source,
                'original synthetic commit SHA')
        header = raw.split(b'\n\n', 1)[0].decode().splitlines()
        require([line[5:] for line in header if line.startswith('tree ')] == [tree]
                and [line[7:] for line in header if line.startswith('parent ')] == [BASE, source], 'synthetic tree/parents')
        lineage = binding['sourceLineage']
        require(lineage and lineage[-1] == source and git('rev-list', '--reverse', BASE + '..' + source).decode().splitlines() == lineage,
                'complete observed source lineage')
        for parent, child in zip([BASE, *lineage], lineage):
            require(git('show', '-s', '--format=%P', child).decode().strip().split() == [parent], 'preserved direct source parents')
        event = 'pull_request'
    else:
        actual_source = source
        require(git('show', '-s', '--format=%P', source).decode().strip().split() == [BASE, binding['headSource']],
                'actual main merge parents')
        require(git('rev-parse', binding['headSource'] + '^{tree}').decode().strip() == tree, 'main equals qualified head tree')
        event = 'push'
    changed = git('diff', '--name-only', BASE, source).decode().splitlines()
    require(all(p in NEW_SOURCE or p.startswith('docs/qa/round21-2026-12-04/') for p in changed),
            'only reviewed tools/fixture/workflow/QA changed')
    require(TOOLS <= set(changed), 'four new helper capabilities present')
    retained = ('apps', 'infra/keycloak', 'infra/iam-gateway', 'integrations/wordpress',
                'package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', '.gitattributes',
                '.github/workflows/private-operator-tools.yml', '.github/workflows/wordpress.yml',
                '.github/workflows/keycloak-theme.yml', '.github/workflows/publish.yml', '.github/workflows/publish-iam.yml')
    for path in retained:
        require(git('rev-parse', BASE + ':' + path) == git('rev-parse', source + ':' + path), 'unchanged application/control ' + path)
    old_consumer = git('ls-tree', '-r', '--name-only', BASE, 'examples/reference-consumer').decode().splitlines()
    for path in old_consumer:
        require(git('show', BASE + ':' + path) == git('show', source + ':' + path), 'retained consumer application bytes ' + path)
    consumer_docker = git('show', source + ':examples/reference-consumer/Dockerfile')
    require(b'inspect-runtime' not in consumer_docker and b'COPY examples/reference-consumer/ .' not in consumer_docker,
            'new consumer helper excluded from retained explicit runtime COPY')

    runs = document('runs.json')['workflow_runs']
    require(len(runs) == 2 and {r['name'] for r in runs} == {'CI', 'Keycloak theme'}, 'only two applicable source workflows')
    expected_runs = binding['runIds']
    require({r['id'] for r in runs} == {expected_runs['ci'], expected_runs['theme']}, 'exact observed run IDs')
    # The connector deliberately returns normalized run/job fields. Preserve
    # those exact originals; source/event are bound by the actual filtered
    # request plus independent original artifact and checkout-log evidence.
    query = document('run-query-receipt.json')
    require(query['tool'] == 'github.fetch_commit_workflow_runs'
            and query['repository'] == 'WB-DevWorld/AccessLobby' and query['commitSha'] == source
            and query['event'] == event and query['responseSha256'] == hashes['runs.json'], 'exact source-filtered API request receipt')
    require(all(r['status'] == 'completed' and r['conclusion'] == 'success' for r in runs), 'all source-filtered runs successful')
    all_jobs = []
    for kind, expected_names in [('ci', {'verify', 'iam-smoke', 'private-iam-console', 'native-postgres-inspection'}),
                                 ('theme', {'iam-theme'})]:
        group = document(kind + '-jobs.json')['jobs']
        require(len(group) == len(expected_names) and {j['name'] for j in group} == expected_names,
                'complete applicable job names ' + kind)
        require({j['id'] for j in group} == set(binding['jobIds'][kind]), 'exact observed job IDs ' + kind)
        require(all(j['run_id'] == expected_runs[kind]
                    and j['status'] == 'completed' and j['conclusion'] == 'success'
                    and all(s['conclusion'] in ('success', 'skipped') for s in j['steps'])
                    for j in group), 'successful source-bound jobs ' + kind)
        all_jobs.extend(group)
    checkout = document('job-log-source-receipt.json')['jobs']
    require(len(checkout) == 5 and {j['jobId'] for j in checkout} == {j['id'] for j in all_jobs}, 'all five independent checkout log receipts')
    for item in checkout:
        require(item['checkoutCommit'] == actual_source and digest(item['decodedLogSha256'])
                and type(item['decodedLogBytes']) is int and item['decodedLogBytes'] > 0
                and actual_source in item['originalCheckoutLine'], 'actual per-job source checkout observation')
    native_job = next(j for j in all_jobs if j['name'] == 'native-postgres-inspection')
    require(next(s for s in native_job['steps'] if s['name'] == 'Inspect real native gzip archives without a database connection')['conclusion'] == 'success',
            'actual native runner step ran')
    artifacts = document('native-artifact-metadata.json')['artifacts']
    require(len(artifacts) == 1, 'one original native artifact')
    artifact = artifacts[0]
    require(artifact['id'] == binding['nativeArtifactId'] and artifact['name'] == 'accesslobby-native-postgres-inspection'
            and artifact['expired'] is False and artifact['workflow_run']['id'] == expected_runs['ci']
            and artifact['workflow_run']['head_sha'] == source, 'native artifact API source binding')
    archive = read('archives/native-postgres-inspection.zip')
    require(len(archive) == artifact['size_in_bytes'] and artifact['digest'] == 'sha256:' + sha(archive), 'original archive length/API SHA256')
    with zipfile.ZipFile(io.BytesIO(archive)) as opened:
        require(opened.namelist() == ['report.json'] and opened.testzip() is None, 'exact original native archive member/CRC')
        raw = opened.read('report.json')
    require(raw == read('originals/native-postgres-inspection-report.json'), 'exact native original member bytes')
    report = json.loads(raw)
    verify_native(repository, report, source, actual_source)
    log = document('verify-log-receipt.json')
    verify_job = next(j for j in all_jobs if j['name'] == 'verify')
    require(log['jobId'] == verify_job['id'] and log['source'] == source and digest(log['decodedLogSha256'])
            and log['newPythonGroupsPassed'] == {'monitor': 19, 'provider': 19, 'archiveOwnedElf': 10}
            and log['operationsDiscoveryGroupsPassed'] == 209 and log['newFixtureReporterGroupsPassed'] == 1
            and re.search(r'Z Ran 209 tests in [0-9.]+s$', log['operationsOriginalSummaryLine'])
            and log['consumerReaderObservedPassed'] is True and log['consumerReaderGroupsPassed'] == 31
            and log['observedNodeVersion'] == '24.22.3'
            and log['scope'] == 'narrow_new_tool_test_log_observations_only', 'narrow actual CI test log observations')
    modules = {'monitor': 'test_inspect_monitor_receipt', 'provider': 'test_diagnose_provider_anonymous',
               'archiveOwnedElf': 'test_inspect_native_postgres', 'nativeFixtureReporter': 'test_ci_native_postgres_inspection'}
    require(set(log['pythonOriginalObservations']) == set(modules), 'only four new Python suite scopes')
    for kind, module in modules.items():
        source_methods = {n.name for n in ast.walk(ast.parse(git('show', source + ':infra/operations/' + module + '.py')))
                          if isinstance(n, ast.FunctionDef) and n.name.startswith('test_')}
        observations = log['pythonOriginalObservations'][kind]
        require(len(observations) == len(source_methods) and {o['method'] for o in observations} == source_methods,
                'complete actual new Python source method names ' + kind)
        for item in observations:
            outcome = item['originalOutcomeLines']
            require(re.search(r'\b' + re.escape(item['method']) + r' \(' + re.escape(module) + r'\.[^)]+\) \.\.\. ', outcome)
                    and (outcome.endswith(' ... ok') or re.search(r'\n[^\n]+Z ok$', outcome))
                    and not re.search(r' \.\.\. (?:FAIL|ERROR)', outcome), 'original successful new Python observation')
    node_source = git('show', source + ':examples/reference-consumer/test/inspect-runtime.test.mjs').decode()
    node_literals = re.findall(r"(?:^test|await t\.test)\('([^']+)'", node_source, flags=re.M)
    node_matrix = node_source.split('for (const [value, stage, category] of [', 1)[1].split(']) await t.test(value', 1)[0]
    node_names = node_literals + re.findall(r"\['([^']+)',", node_matrix) + ['discovery_slow_headers', 'discovery_slow_body']
    node_observations = log['nodeOriginalObservations']
    require(len(node_names) == len(set(node_names)) == len(node_observations) == 31
            and {o['name'] for o in node_observations} == set(node_names), '31 actual current Node case names')
    require(all(o['name'] in o['originalOutcomeLine'] and 'not ok' not in o['originalOutcomeLine']
                and ('✔' in o['originalOutcomeLine'] or '✓' in o['originalOutcomeLine'] or re.search(r'\bok [0-9]+ - ', o['originalOutcomeLine']))
                for o in node_observations) and re.search(r'\bnode: v24\.22\.3\b', log['originalNodeVersionLine']),
            'actual original Node pass/version observations')
    return {'contract': 'accesslobby.round21-tool-source-qualification.v1', 'passed': True, 'phase': phase,
            'source': source, 'tree': tree, 'base': BASE, 'actualNativeSource': actual_source, 'applicableJobsPassed': 5,
            'nativeArtifactId': artifact['id'], 'nativeArchiveSha256': sha(archive), 'nativeOriginalReportSha256': sha(raw),
            'toolSourceSha256': {p: sha(git('show', source + ':' + p)) for p in sorted(TOOLS)},
            'nativeProductionRunnerExercised': True, 'eightNativeCasesIndependentlyChecked': True,
            'retainedRound20ApplicationBytesVerified': True, 'newPublishedImagesQualified': False,
            'scope': 'standalone_operator_tool_source_and_owned_ci_only',
            'headQualified': phase == 'head', 'mainQualified': phase == 'main',
            'allNativeArchivesIndependentlyAccepted': False,
            'privateOperatorSixFreshlyQualified': False, 'wordpressFreshlyQualified': False,
            'hostInstallationAccepted': False, 'providerCaptureTrustEstablished': False, 'databaseRestored': False,
            'recoverabilityAccepted': False, 'productionReady': False, 'liveChanges': False, 'evidenceSha256': hashes}


if __name__ == '__main__':
    print(json.dumps(verify(sys.argv[1], sys.argv[2]), indent=2) + '\n')
