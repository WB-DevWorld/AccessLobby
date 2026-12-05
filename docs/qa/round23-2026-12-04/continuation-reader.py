"""R23 current operator observations and a separately qualified provider tool."""
import datetime as dt
import hashlib
import io
import json
import math
from pathlib import Path, PurePosixPath
import re
import runpy
import subprocess
import sys
import zipfile

EVIDENCE = 'ffef16567e278d5d11896d9fce071c0a00104ca5'
EVIDENCE_TREE = '702bbcc6386d61e94e81669db13e7d86266f33cd'
BASE = '18b1d0ff636d5b37f3620642babf7f65248ccca7'
BASE_TREE = '2eef6fd5928d4f2847bd7a3bfbf4fa8444a6a805'
TOOLS = 'd922c2cecd6d2fdc8c11b89b2c5d291f3d66510d'
TOOLS_TREE = '3372eff6fd33beebc83d6ec75903ddf1e023bd59'
APPLICATION = 'ebb70ac2826baac072d079d354ac571eeb3c90dd'
APPLICATION_TREE = '2b203863de042f50feb84f7e4276d10d2d38e8bc'
QA = 'docs/qa/round23-2026-12-04/'
CURRENT = 'docs/production-readiness/round23-continuation.json'
PREVIOUS = 'docs/production-readiness/round22-continuation.json'
BATCH = 'docs/production-readiness/cursor-batch-14-preserved-selection-2026-12-04.md'
RETURN = QA + 'cursor-operator-return-2248.json'
RETURN_SHA256 = '095e69d5924b59c089ff14792923703aad5af6d8d637bbca826276d0d2f269aa'
# Filled only after the final standalone reader and next-batch text are reviewed.
QUALIFIER_SHA256 = '749c1563ca72b06890baa166e13fc3c57fccbb054e89337cfff929808b86938b'
BATCH_SHA256 = '5458eb7edfd8a6f730f72b82caaa69d4061f973074921a43467ddfd23350f9cd'
PRIOR_RECEIPT_CANONICAL_SHA256 = 'c764eaa46cfae3adcc46eb14cc17d1f359b5b7f99164a704858055137a21bc77'
RERUN_REQUEST_SHA256 = 'fc7ba9a0cbea9de36c40ba804b0a347997bdeafe49e12a59bb180103a8a7e6c5'
HEAD_SELECTED_CHECKOUT_SHA256 = '0b362c6a186fc0ba67519ab7e7edf0d195b1d741995ad03700800d1f516adc40'
INVENTORY = 'docs/releases/round21-operator-tools-2026-12-04.json'
DIAGNOSTIC = 'infra/operations/diagnose_provider_anonymous.py'
FALSE_FLAGS = ('webInstallationSelected', 'operatorToolInstallationSelected',
    'actualProviderDiagnosticProbeExecuted', 'qualifiedCurlPreflightExecuted',
    'actualNativeArchiveInspected', 'actualProviderPrivacyAccepted', 'actualRecoveryAccepted',
    'coordinatorHostChanged', 'coordinatorMailSent', 'wordpressEstateChanged',
    'engineCompatibilityAccepted', 'iamImageSelected', 'stagingAccepted', 'operationsReady',
    'productionReady', 'productionPromoted')


def need(value):
    if not value:
        raise ValueError('round23_continuation_refused')


def strict_json(raw):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            need(key not in result)
            result[key] = value
        return result
    def finite(value):
        result = float(value)
        need(math.isfinite(result))
        return result
    def constant(_value):
        raise ValueError('round23_continuation_refused')
    return json.loads(raw, object_pairs_hook=unique, parse_float=finite, parse_constant=constant)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False)


def same_json(left, right):
    return canonical(left) == canonical(right)


def utc(value):
    need(isinstance(value, str) and re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z', value))
    return dt.datetime.strptime(value, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=dt.timezone.utc)


def verify_first_head_failure(root, current):
    """Verify the original failed attempt without qualifying a later attempt."""
    root = Path(root).resolve()
    prefix = QA + 'first-head-failure/'
    def file(name):
        relative = PurePosixPath(name)
        need(str(relative) == name and not relative.is_absolute()
             and '..' not in relative.parts and '\\' not in name)
        target = root / relative
        need(target.resolve(strict=True).is_relative_to(root) and target.is_file()
             and all(not item.is_symlink() for item in (target, *target.parents)
                     if item != root and root in item.parents))
        return target.read_bytes()
    def descriptor(item, path, digest):
        need(item['path'] == path and item['sha256'] == digest
             and type(item['bytes']) is int and item['bytes'] > 0)
        raw = file(path)
        need(len(raw) == item['bytes'] and hashlib.sha256(raw).hexdigest() == digest)
        return raw
    record = strict_json(descriptor(current['firstHeadFailure'], prefix + 'failure-record.json',
        'f4c50c96f7be9a53c7ef6d15a9755bb6c5b0f260efb3014fa7baec8496f6de7f'))
    need(record['contract'] == 'accesslobby.round23-first-head-failure.v1'
         and record['source'] == '5efa657787ce2fb858958a66293aa8489e9f7d43'
         and record['tree'] == '5eb91151911ede47553487b8b508107f199c665a'
         and record['base'] == BASE and record['syntheticCommit'] == 'edac84cb9c9b07416b8ce1d580c8da6168e11564'
         and type(record['runId']) is int and record['runId'] == 47444585298
         and type(record['jobId']) is int and record['jobId'] == 145430671074
         and type(record['artifactId']) is int and record['artifactId'] == 15899249184
         and record['failurePhase'] == 'trusted_browser_console_navigation'
         and record['observedBrowserNetworkCodes'] == ['ERR_NETWORK_CHANGED']
         and all(record[key] is False for key in ('underlyingFailureCauseEstablished', 'credentialsFilled',
             'masterAuthenticationObserved', 'browserNavigationReturned', 'sourceHeadQualified',
             'unchangedWorkflowRetrySelected', 'stagingAccepted', 'hostInstallationAccepted', 'productionReady')))
    need(len(record['files']) == 10)
    for name, item in record['files'].items():
        need(set(item) == {'bytes', 'sha256'} and type(item['bytes']) is int and item['bytes'] > 0
             and isinstance(item['sha256'], str) and re.fullmatch(r'[0-9a-f]{64}', item['sha256']))
        raw = file(prefix + name)
        need(len(raw) == item['bytes'] and hashlib.sha256(raw).hexdigest() == item['sha256'])
    archive = descriptor(current['firstHeadFailureArchive'], prefix + 'archives/private-console.zip',
        'dab71a5e1c6b9785da16c30cbdb1081526a856dc06f28ff7ea36aff530ff25c7')
    metadata = strict_json(file(prefix + 'failed-artifact-metadata.json'))['artifacts']
    need(len(metadata) == 1)
    artifact = metadata[0]
    need(artifact['id'] == record['artifactId'] and artifact['name'] == 'accesslobby-private-iam-console'
         and artifact['expired'] is False and artifact['size_in_bytes'] == len(archive) == 1817
         and artifact['digest'] == 'sha256:' + record['artifactArchiveSha256']
         and artifact['workflow_run']['id'] == record['runId']
         and artifact['workflow_run']['head_sha'] == record['source'])
    with zipfile.ZipFile(io.BytesIO(archive)) as opened:
        need(opened.namelist() == ['report.json'] and opened.testzip() is None)
        member = opened.read('report.json')
    need(member == file(prefix + 'originals/private-console-report.json')
         and hashlib.sha256(member).hexdigest() == record['originalReportSha256']
             == 'e570747b3b6de1cb14b4b9ee7d6e408f631b07f262b7fc99480a9f1e5b7c1835')
    report = strict_json(member)
    need(report['contract'] == 'accesslobby.private-iam-native.v1'
         and report['source'] == record['syntheticCommit'] and report['disposable'] is True
         and report['passed'] is report['stagingQualified'] is report['productionQualified'] is False
         and report['failure']['phase'] == record['failurePhase']
         and report['failure']['browser']['networkCodes'] == record['observedBrowserNetworkCodes']
         and report['browserObservations']['firstRequestFailure']['networkCodes'] == record['observedBrowserNetworkCodes']
         and all(report['browserObservations'][key] is False for key in ('credentialsFilled',
             'masterAuthentication', 'navigationReturned'))
         and report['checks']['ownedResourcesCleaned'] is record['ownedCleanupPassed'] is True
         and [report['lastPrivateProbe'][name]['status'] for name in ('nonroot', 'root')]
             == record['privateTrustedTlsProbeStatuses'] == [200, 200]
         and all(report['lastPrivateProbe'][name]['trustedTls'] is True for name in ('nonroot', 'root'))
         and record['allFixtureServicesRunningAndNoOomReported'] is True
         and len(report['servicesAtFailure']) == 5
         and all(item['running'] is True and item['oomKilled'] is False
                 for item in report['servicesAtFailure'].values()))
    proxy = report['connectProxyAtOutcome']
    need(proxy['acceptedTunnels'] == record['acceptedConnectTunnels'] == 1
         and proxy['upstreamConnected'] == record['upstreamConnected'] == 1
         and proxy['firstTunnelCloseClient'] == record['firstTunnelCloseClient'] == 1)
    jobs = strict_json(file(prefix + 'ci-jobs-observed-232322.json'))['jobs']
    failed = [job for job in jobs if job['id'] == record['jobId']]
    need(len(failed) == 1 and failed[0]['run_id'] == record['runId']
         and failed[0]['name'] == 'private-iam-console' and failed[0]['status'] == 'completed'
         and failed[0]['conclusion'] == 'failure'
         and next(step for step in failed[0]['steps'] if step['name'] == record['failedStep'])['conclusion'] == 'failure')
    receipt = strict_json(file(prefix + 'failed-job-log-receipt.json'))
    need(receipt['source'] == record['source'] and receipt['actualSource'] == record['syntheticCommit']
         and receipt['runId'] == record['runId'] and receipt['jobId'] == record['jobId']
         and receipt['decodedLogBytes'] == 1038645
         and receipt['decodedLogSha256'] == 'cb6dee0326a7e354429ae063643ea3c1a37010779a1880395891a458181f6945'
         and receipt['originalCheckoutLine'].endswith('Z ' + record['syntheticCommit']))
    raw_commit = file(prefix + 'pr-commit-object.txt')
    need(hashlib.sha1(b'commit ' + str(len(raw_commit)).encode() + b'\0' + raw_commit).hexdigest()
         == record['syntheticCommit'])
    headers = raw_commit.split(b'\n\n', 1)[0].decode().splitlines()
    need([line[5:] for line in headers if line.startswith('tree ')] == [record['tree']]
         and [line[7:] for line in headers if line.startswith('parent ')] == [BASE, record['source']])
    binding = strict_json(file(prefix + 'source-binding.json'))
    need(binding['source'] == record['source'] and binding['tree'] == record['tree']
         and binding['base'] == BASE and binding['syntheticCommit'] == record['syntheticCommit']
         and binding['runIds']['ci'] == record['runId'] and record['jobId'] in binding['jobIds']['ci'])
    return {'contract': 'accesslobby.round23-first-head-failure-verification.v1', 'passed': True,
        'source': record['source'], 'tree': record['tree'], 'runId': record['runId'], 'jobId': record['jobId'],
        'originalArtifactVerified': True, 'originalFilesVerified': 10,
        'failurePhase': record['failurePhase'], 'underlyingFailureCauseEstablished': False,
        'credentialsFilled': False, 'masterAuthenticationObserved': False,
        'historicalCaptureRetrySelected': False, 'sourceHeadQualifiedByThisCheck': False,
        'hostInstallationAccepted': False, 'productionReady': False}


def verify(root, tasks, verdict, clock):
    root = Path(root).resolve()
    def git(*args):
        return subprocess.check_output(['git', '--no-replace-objects', *args], cwd=root,
                                       stderr=subprocess.PIPE, timeout=30)
    def git_text(*args):
        return git(*args).decode().strip()
    def payload(relative):
        need(isinstance(relative, str))
        name = PurePosixPath(relative)
        need(str(name) == relative and not name.is_absolute() and '..' not in name.parts and '\\' not in relative)
        target = root / name
        need(target.resolve(strict=True).is_relative_to(root) and target.is_file())
        need(all(not item.is_symlink() for item in (target, *target.parents)
                 if item != root and root in item.parents))
        return target
    def read(relative):
        return strict_json(payload(relative).read_bytes())
    def old(relative):
        return strict_json(git('show', EVIDENCE + ':' + relative))
    def bound(item):
        need(isinstance(item, dict) and type(item['bytes']) is int and 0 < item['bytes'] <= 64 * 1024 ** 2
             and isinstance(item['sha256'], str) and re.fullmatch(r'[0-9a-f]{64}', item['sha256']))
        target = payload(item['path'])
        raw = target.read_bytes()
        need(len(raw) == item['bytes'] and hashlib.sha256(raw).hexdigest() == item['sha256'])
        return target

    need(git_text('rev-parse', EVIDENCE + '^{tree}') == EVIDENCE_TREE
         and git_text('rev-parse', BASE + '^{tree}') == BASE_TREE
         and git_text('rev-parse', TOOLS + '^{tree}') == TOOLS_TREE)
    cur = read(CURRENT)
    need(cur['contract'] == 'accesslobby.round23-continuation.v1' and cur['draft'] is False
         and cur['baselineEvidence'] == EVIDENCE and all(cur[key] is False for key in FALSE_FLAGS)
         and cur['actualPrivateReceiptInspectedByOperator'] is True
         and cur['actualConsumerDiagnosticExecutedByOperator'] is True
         and cur['providerDiagnosticPreparationExecutedByOperator'] is True)
    first_failure = verify_first_head_failure(root, cur)
    request_path = bound(cur['boundedRetryRequest'])
    need(cur['boundedRetryRequest']['path'] == QA + 'rerun-request.json'
         and hashlib.sha256(request_path.read_bytes()).hexdigest() == RERUN_REQUEST_SHA256)
    repeat_request = strict_json(request_path.read_bytes())
    need(repeat_request['contract'] == 'accesslobby.round23-one-failed-job-rerun-request.v1'
         and repeat_request['source'] == first_failure['source']
         and repeat_request['tree'] == first_failure['tree']
         and type(repeat_request['runId']) is int and repeat_request['runId'] == first_failure['runId']
         and type(repeat_request['originalFailedJobId']) is int
         and repeat_request['originalFailedJobId'] == first_failure['jobId']
         and type(repeat_request['maxRerunsSelected']) is int and repeat_request['maxRerunsSelected'] == 1
         and repeat_request['originalNetworkCategory'] == 'ERR_NETWORK_CHANGED'
         and repeat_request['underlyingCauseEstablished'] is repeat_request['credentialsHadBeenFilled']
             is repeat_request['sourceOrChecksChanged'] is False
         and set(repeat_request['response']) == {'success'} and repeat_request['response']['success'] is True
         and repeat_request['observedRequestedAt'] == '2026-12-04T23:39:54Z')
    eligibility_path = payload(QA + 'rerun-eligibility-jobs.json')
    need(hashlib.sha256(eligibility_path.read_bytes()).hexdigest()
         == '89a5dec17e6c50388e06e1b556bc8722940a329a2fbacf0469512108ab25e8e5')
    eligible_jobs = strict_json(eligibility_path.read_bytes())['jobs']
    need(len(eligible_jobs) == 4 and {job['id'] for job in eligible_jobs}
         == {145430670626, 145430670990, 145430671074, 145430671112}
         and all(job['run_id'] == repeat_request['runId'] and job['status'] == 'completed'
                 and job['conclusion'] == ('failure' if job['id'] == first_failure['jobId'] else 'success')
                 for job in eligible_jobs)
         and next(job for job in eligible_jobs if job['id'] == first_failure['jobId'])['name'] == 'private-iam-console')
    previous_path = bound(cur['previousRound22'])
    need(cur['previousRound22']['path'] == PREVIOUS
         and previous_path.read_bytes() == git('show', EVIDENCE + ':' + PREVIOUS))
    previous = strict_json(previous_path.read_bytes())
    # Historical source proofs, observations and failures remain byte-exact.
    history_paths = git_text('ls-tree', '-r', '--name-only', EVIDENCE, '--',
                             'docs/qa/round22-2026-12-04').splitlines()
    need(history_paths)
    for name in history_paths:
        need(payload(name).read_bytes() == git('show', EVIDENCE + ':' + name))
    need(cur['currentExecutionBatch']['path'] == BATCH)
    batch_path = bound(cur['currentExecutionBatch'])
    need(isinstance(BATCH_SHA256, str) and re.fullmatch(r'[0-9a-f]{64}', BATCH_SHA256)
         and hashlib.sha256(batch_path.read_bytes()).hexdigest() == BATCH_SHA256)
    returned_path = bound(cur['latestProtectedReturn'])
    need(cur['latestProtectedReturn']['path'] == RETURN
         and hashlib.sha256(returned_path.read_bytes()).hexdigest() == RETURN_SHA256)
    returned = strict_json(returned_path.read_bytes())
    need(returned['contract'] == 'accesslobby.round23-operator-return.v1'
         and returned['attribution'] == 'owner_forwarded_cursor_execution_return'
         and returned['operatorPrivateRawOutputsIndependentlyReadByCoordinator'] is False
         and returned['observedInterval'] == {'start': '2026-12-04T22:40:00Z',
             'end': '2026-12-04T22:48:53Z', 'seconds': 533}
         and returned['firstCoordinatorObservationAt'] == '2026-12-04T22:52:28Z'
         and returned['reviewedToolSource'] == TOOLS and returned['reviewedToolTree'] == TOOLS_TREE
         and returned['actualMainAtExecution'] == BASE
         and returned['toolCustody']['allNineDeclaredFilesMatchedReviewedSourceAndMainReported'] is True
         and returned['toolCustody']['stagedCopiesMatchedBeforeUseReported'] is True
         and returned['toolCustody']['coordinatorObservedExecutedStageBytes'] is False
         and returned['qualification']['updatedLedgerCommitted'] is False
         and returned['qualification']['localQualificationGitReadByCoordinator'] is False)
    need(returned['retainedQualifiedApplication'] == {'source': APPLICATION, 'tree': APPLICATION_TREE,
                                                     'currentInstallationInferred': False})
    custody = strict_json(bound(cur['sourceCustodyVerification']).read_bytes())
    old_inventory = old(INVENTORY)
    need(custody['contract'] == 'accesslobby.round23-source-custody-verification.v1'
         and custody['reviewedSource'] == TOOLS and custody['reviewedTree'] == TOOLS_TREE
         and custody['actualMainAtExecution'] == BASE and custody['sourceIsAncestorOfMain'] is True
         and custody['allNineSourceAndMainBytesMatch'] is True
         and custody['operatorStageExecutionMatchOwnerAttributedOnly'] is True
         and custody['coordinatorObservedExecutedHostBytes'] is custody['sourceOrHostChanged'] is False
         and same_json(custody['files'], old_inventory['files']) and len(custody['files']) == 9)
    subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', TOOLS, BASE],
                   cwd=root, capture_output=True, timeout=30, check=True)
    paths = [item['path'] for item in custody['files']]
    need(len(set(paths)) == 9)
    for item in custody['files']:
        name = item['path']
        raw = git('show', TOOLS + ':' + name)
        need(git('show', BASE + ':' + name) == raw and len(raw) == item['bytes']
             and hashlib.sha256(raw).hexdigest() == item['sha256']
             and git_text('rev-parse', TOOLS + ':' + name) == item['gitBlobSha1']
             and git_text('ls-tree', TOOLS, '--', name).split()[0] == item['mode'] == '100644')

    monitor = cur['monitoring']
    need(same_json(monitor, previous['monitoring']))
    private = returned['monitorReceipt']
    need(private['inspectionCompleteReported'] is True
         and private['toolSha256'] == next(item['sha256'] for item in custody['files']
                                          if item['path'] == 'infra/operations/inspect_monitor_receipt.py')
         and private['reportedDerivedMonitorDeduplicationFingerprint'] == monitor['receiptReference']
         and private['expectedFingerprintArgumentUseReported'] == 'NOT_REPORTED'
         and private['receiptStateReported'] == 'smtp-accepted'
         and all(private[key] is False for key in ('receiptContentDigestEstablished',
             'independentExpectedFingerprintBindingEstablished', 'privateReceiptInboxDeliveryVerified',
             'privateReceiptHumanResponseVerified', 'networkAttempted', 'stateWritten', 'sendAllowed',
             'fullInstalledMonitoringAccepted'))
         and private['receiptConfigEventStateOutboxUnchangedReported'] is True
         and private['ownerArrivalAndReceiptAcknowledgementRemainAccepted'] is True)
    consumer = returned['consumer']
    need(consumer['container'] == 'af72676a6e16'
         and consumer['reportedContainerImageSha256'] == 'sha256:47a02714e4500cb842980b0dbf7d09860ab248b501eb03fd2cb0b5ba342542c5'
         and consumer['reportedImageIdentityModel'] == 'NOT_ESTABLISHED_BY_FORWARDED_RETURN'
         and consumer['sameReferenceOrChangedImageConclusionEstablished'] is False
         and consumer['nodeVersion'] == '24.22.3' and consumer['user'] == 'node'
         and type(consumer['uid']) is type(consumer['gid']) is int and consumer['uid'] == consumer['gid'] == 1000
         and consumer['runningSince'] == '2026-11-30T14:39:30Z'
         and type(consumer['requestsReported']) is int and consumer['requestsReported'] == 4
         and consumer['checks'] == [{'stage': name, 'result': 'pass'}
                                    for name in ('discovery', 'jwks', 'api_live', 'api_ready')]
         and consumer['stderrReportedEmpty'] is True and consumer['originalCallbackCause'] == 'UNKNOWN'
         and consumer['concreteCurrentApiSource'] == 'NOT_REPORTED'
         and consumer['nativeIamEngineVersionObservedByConsumerDiagnostic'] is consumer['authenticationExercised'] is False
         and consumer['activation'] == {'id': '9057fab6-36be-4ece-a58b-85fd8666f72b',
             'state': 'succeeded', 'attempt': 1, 'requeued': False})
    provider = returned['providerBoundary']
    need(provider['preparationErrorReported'] == 'invalid_object_selection'
         and provider['preparationRefusedAt'] == '2026-12-04T22:45:38Z'
         and type(provider['requestsAttempted']) is int and provider['requestsAttempted'] == 0
         and all(provider[key] is False for key in ('preservedSelectionVersionIdReportedPresent',
             'currentKeyProbeStarted', 'qualifiedCurlPreflightRun', 'manualVersionTextEstablishesQualifiedCurlPreflight'))
         and provider['manualCurlVersionReported'] == '8.5.0'
         and provider['manualCurlTlsLibraryReported'] == 'OpenSSL 3.0.13'
         and provider['historicalAnonymous400AndOriginalInspectorRefusalPreserved'] is True)
    native = returned['nativeAndConfiguration']
    need(native['databaseContainerPgRestoreVersionReported'] == '17.11 (Debian 17.11-1.pgdg13+2)'
         and native['jobId'] == 'WlXcBdUVpX9hYTbFBiw0T' and native['typeReported'] == 'database'
         and native['databaseReported'] == 'web-server' and type(native['storedPrefixLength']) is int
         and native['storedPrefixLength'] == 1 and native['normalizedPrefixEmpty'] is True
         and native['providerCategoryReported'] == 'Other' and native['latestDeploymentStatusReported'] == 'done'
         and type(native['logBytesReported']) is int and native['logBytesReported'] == 540
         and native['customFormatDumpCommandReported'] is native['uploadSuccessLineReported'] is True
         and all(native[key] is False for key in ('gzipReaderRun', 'tocReaderRun', 'hostPgRestorePresentReported',
             'trustedElfPathSupplied', 'isCloudTrue', 'additionalFlagsReported',
             'logContainsGzipRcloneOrObjectKeyReported', 'writerFolderListed',
             'objectCaptureOrDownloadOrRestoreRun', 'selectedObjectFormatVerified')))
    baseline = returned['protectedBaseline']
    need(baseline == {'countsReread': False, 'countsObservationAt': '2026-12-03T11:08:11Z',
        'people': 15, 'applications': 7, 'organizations': 2, 'bootstrapGrants': 3,
        'livePinsChanged': False, 'iamVersionReportedUnchanged': '26.7.4', 'new2682ImageOrHelperSelected': False}
         and returned['accountSessionOrganizationWordpressHumanMobileAcceptanceInferred'] is False
         and returned['coordinatorHostChanged'] is returned['coordinatorMailSent'] is returned['productionReady'] is False
         and returned['cleanup']['credentialFileRecreated'] is returned['cleanup']['downloadRetained'] is False
         and returned['cleanup']['originalReceiptConfigEventStateOutboxUnchangedReported'] is True)

    successor = cur['providerSuccessor']
    need(successor['base'] == BASE and successor['qualified'] is True
         and all(isinstance(successor[key], str) and re.fullmatch(r'[0-9a-f]{40}', successor[key])
                 for key in ('head', 'tree', 'main'))
         and type(successor['pr']) is int and successor['pr'] == 132
         and all(successor[key] is False for key in ('applicationRuntimeChanged',
             'newApplicationImageQualificationClaimed', 'hostToolExecutionObserved')))
    head, main, tree = (successor[key] for key in ('head', 'main', 'tree'))
    batch_text = batch_path.read_text()
    need(head in batch_text and tree in batch_text)
    need(git_text('rev-parse', head + '^{tree}') == git_text('rev-parse', main + '^{tree}') == tree
         and git_text('show', '-s', '--format=%P', main).split() == [BASE, head])
    changed = git_text('diff', '--name-only', BASE, head).splitlines()
    need(changed and all(name in (DIAGNOSTIC, 'infra/operations/test_diagnose_provider_anonymous.py',
                                 'CURRENT-WORK.md') or name.startswith('docs/') for name in changed)
         and git_text('diff', '--name-only', BASE, head, '--', 'infra/operations').splitlines()
             == [DIAGNOSTIC, 'infra/operations/test_diagnose_provider_anonymous.py'])
    old_program = git('show', BASE + ':' + DIAGNOSTIC)
    replacements = (
        (b"        version = text(selection.get('version_id'))\n",
         b"        selected_version = text(selection['version_id']) if 'version_id' in selection else None\n"),
        (b"        snapshot = exact(row.get('snapshot'), ['size', 'etag', 'last_modified', 'version_id'])\n",
         b"        snapshot = exact(row.get('snapshot'), ['size', 'etag', 'last_modified', 'version_id'])\n        version = text(snapshot['version_id'])\n"),
        (b"        if (snapshot['etag'] != selection['expected_etag'] or snapshot['version_id'] != version\n",
         b"        if (snapshot['etag'] != selection['expected_etag'] or (selected_version is not None and selected_version != version)\n"))
    for before, after in replacements:
        need(old_program.count(before) == 1)
        old_program = old_program.replace(before, after, 1)
    need(git('show', head + ':' + DIAGNOSTIC) == old_program)
    for name in ('apps', 'examples', 'integrations/wordpress', 'infra/keycloak', 'infra/iam-gateway',
                 'infra/private-iam', '.github/workflows', 'package.json', 'pnpm-lock.yaml',
                 'pnpm-workspace.yaml', '.gitattributes'):
        need(git_text('rev-parse', BASE + ':' + name) == git_text('rev-parse', head + ':' + name))
    inventory = strict_json(bound(successor['inventory']).read_bytes())
    need(inventory['contract'] == 'accesslobby.round23-provider-tool-inventory.v1'
         and inventory['source'] in (head, main) and inventory['tree'] == tree
         and len(inventory['files']) == len({item['path'] for item in inventory['files']}) == 9
         and {item['path'] for item in inventory['files']} == set(paths)
         and all(inventory[key] is False for key in ('applicationRuntimeChanged',
             'toolInstallationSelected', 'actualExecutingHostBytesIndependentlyObserved', 'productionReady')))
    for item in inventory['files']:
        name = item['path']
        raw = git('show', head + ':' + name)
        need(raw == git('show', main + ':' + name) and len(raw) == item['bytes']
             and hashlib.sha256(raw).hexdigest() == item['sha256']
             and git_text('rev-parse', head + ':' + name) == item['gitBlobSha1']
             and git_text('ls-tree', head, '--', name).split()[0] == item['mode'] == '100644')
        if name != DIAGNOSTIC:
            need(raw == git('show', TOOLS + ':' + name))
        else:
            need(item['sha256'] in batch_text)
    qualification = {}
    for phase, source in (('head', head), ('main', main)):
        reader = bound(successor[phase + 'Verifier'])
        need(isinstance(QUALIFIER_SHA256, str) and re.fullmatch(r'[0-9a-f]{64}', QUALIFIER_SHA256)
             and hashlib.sha256(reader.read_bytes()).hexdigest() == QUALIFIER_SHA256)
        saved = bound(successor[phase + 'Qualification'])
        manifest_path = bound(successor[phase + 'PacketManifest'])
        need(reader.parent == saved.parent == manifest_path.parent == root / QA / phase)
        manifest = strict_json(manifest_path.read_bytes())
        need(manifest['contract'] == 'accesslobby.round23-provider-tool-packet.v1'
             and manifest['phase'] == phase and manifest['source'] == source
             and manifest['tree'] == tree and manifest['base'] == BASE
             and manifest['reader']['path'] == reader.name
             and manifest['reader']['sha256'] == successor[phase + 'Verifier']['sha256']
             and manifest['proof']['path'] == saved.name
             and manifest['proof']['sha256'] == successor[phase + 'Qualification']['sha256']
             and manifest['reader']['entryPoint'] == 'verify(repository,evidence)')
        need(reader.name in manifest['files'] and saved.name in manifest['files']
             and 'operator-inventory.json' in manifest['files']
             and 'head-repeat/request.json' in manifest['files']
             and 'head-repeat/selected-head-checkout-receipts.json' in manifest['files'])
        for name, desc in manifest['files'].items():
            need(set(desc) == {'bytes', 'sha256'})
            bound({'path': str(PurePosixPath(successor[phase + 'PacketManifest']['path']).parent / name), **desc})
        result = runpy.run_path(str(reader))['verify'](root, manifest_path.parent)
        need(same_json(result, strict_json(saved.read_bytes()))
             and result['contract'] == 'accesslobby.round23-provider-tool-qualification.v1'
             and result['passed'] is True and result['phase'] == phase
             and result['source'] == source and result['tree'] == tree and result['base'] == BASE
             and type(result['applicableJobsPassed']) is int and result['applicableJobsPassed'] == 5
             and type(result['operatorInventoryFilesVerified']) is int and result['operatorInventoryFilesVerified'] == 9
             and result['providerToolOnlyScopeVerified'] is True
             and result['firstHeadFailurePreserved'] is result['headFailedJobRepeatObservedExactlyOnce'] is True
             and result['firstHeadFailureUnderlyingCauseEstablished'] is False
             and result['headCiAttemptsObserved'] == [1, 2]
             and all(type(attempt) is int for attempt in result['headCiAttemptsObserved'])
             and type(result['headSecondAttemptNewExecutions']) is int and result['headSecondAttemptNewExecutions'] == 1
             and type(result['headCarriedForwardSuccessfulExecutions']) is int
             and result['headCarriedForwardSuccessfulExecutions'] == 3
             and type(result['headRepeatedConsoleJobId']) is int and result['headRepeatedConsoleJobId'] == 145444109178
             and isinstance(result['headSelectedCheckoutReceiptsSha256'], str)
             and re.fullmatch(r'[0-9a-f]{64}', result['headSelectedCheckoutReceiptsSha256'])
             and result['headSelectedCheckoutReceiptsSha256'] == HEAD_SELECTED_CHECKOUT_SHA256
             and all(result[key] is False for key in ('applicationRuntimeChanged',
                 'newApplicationImageQualificationClaimed', 'nativeArchiveQualificationClaimed',
                 'privateOperatorSixFreshlyQualified', 'hostToolExecutionObserved', 'productionReady', 'liveChanges')))
        # Both phases retain the same actual HEAD execution receipt set. The
        # fresh MAIN job receipts remain independently verified by the qualifier.
        retained_head_receipts = payload(QA + phase + '/head-repeat/selected-head-checkout-receipts.json')
        retained_request = payload(QA + phase + '/head-repeat/request.json')
        need(hashlib.sha256(retained_head_receipts.read_bytes()).hexdigest()
                 == result['headSelectedCheckoutReceiptsSha256']
             and retained_request.read_bytes() == request_path.read_bytes())
        if inventory['source'] == source:
            phase_inventory = payload(QA + phase + '/operator-inventory.json')
            need(same_json(inventory, strict_json(phase_inventory.read_bytes()))
                 and result['operatorInventorySha256'] == hashlib.sha256(phase_inventory.read_bytes()).hexdigest())
        qualification[phase] = result
    need(qualification['head']['headSelectedCheckoutReceiptsSha256']
         == qualification['main']['headSelectedCheckoutReceiptsSha256'])

    summary = cur['summary']
    disposition = tasks['current_disposition']
    need(same_json(summary, disposition['latest_round23_environment'])
         and same_json(summary, verdict['latestRound23Environment'])
         and disposition['effective_current_readiness_record'] == verdict['effectiveCurrentReadinessRecord'] == CURRENT
         and disposition['effective_current_execution_batch'] == verdict['effectiveCurrentExecutionBatch'] == BATCH
         and disposition['effective_current_operator_return'] == verdict['effectiveCurrentOperatorReturn'] == RETURN
         and same_json(monitor, disposition['monitoring_current']) and same_json(monitor, verdict['monitoringCurrent'])
         and same_json(verdict['currentNotYetAccepted'], old('docs/production-readiness/readiness-verdict.json')['currentNotYetAccepted'])
         and same_json(disposition['current_not_yet_accepted'], verdict['currentNotYetAccepted']))
    need(summary['status'] == 'OPERATOR_RETURN_AND_PROVIDER_SUCCESSOR_QUALIFIED_INSTALLATION_UNSELECTED'
         and type(summary['sourceAreas']) is int and summary['sourceAreas'] == 12
         and type(summary['newRuntimeFixes']) is int and summary['newRuntimeFixes'] == 0
         and type(summary['newStandaloneTools']) is int and summary['newStandaloneTools'] == 0
         and type(summary['correctedStandaloneTools']) is int and summary['correctedStandaloneTools'] == 1
         and summary['providerSuccessorQualified'] is True
         and summary['qualifiedApplicationSource'] == APPLICATION
         and summary['retainedQualifiedWebSource'] == BASE and summary['qualifiedExecutingToolsSource'] == TOOLS
         and summary['monitoringInboxArrivalObserved'] is summary['monitoringHumanResponseObserved'] is True
         and summary['monitoringReceiptPrivatelyInspectedByOperator'] is True
         and summary['historicalCallbackCause'] == 'UNKNOWN'
         and type(summary['consumerMetadataReadsPassed']) is int and summary['consumerMetadataReadsPassed'] == 4
         and summary['providerPreparationRefused'] is True
         and type(summary['providerDiagnosticRequests']) is int and summary['providerDiagnosticRequests'] == 0
         and all(summary[key] is False for key in ('monitoringResendAllowed', 'providerPrivacyAccepted',
             'nativeArchiveInspected', 'installationSelected', 'operationsReady', 'productionReady'))
         and summary['currentExecutionBatch'] == BATCH and summary['latestOperatorReturn'] == RETURN)
    original_tasks = old('docs/production-readiness/task-ledger.json')['tasks']
    definitions = ('id', 'title', 'required_action', 'acceptance', 'lead_lane', 'owner', 'dependency')
    need(len(tasks['tasks']) == len({item['id'] for item in tasks['tasks']}) == len(original_tasks) == 60
         and same_json({item['id']: {key: item[key] for key in definitions} for item in tasks['tasks']},
                       {item['id']: {key: item[key] for key in definitions} for item in original_tasks})
         and same_json({item['id']: item['state'] for item in tasks['tasks']},
                       {item['id']: item['state'] for item in original_tasks}))

    need(same_json(clock, read('docs/production-readiness/active-work.json'))
         and clock['allowance_seconds'] == 259200
         and len({row['interval_id'] for row in clock['workers']}) == len(clock['workers'])
         and all(row['end'] is not None and row['state'] != 'active' for row in clock['workers']))
    script = payload('infra/scripts/project_active_clock.py')
    need(script.read_bytes() == git('show', EVIDENCE + ':infra/scripts/project_active_clock.py'))
    calculated = strict_json(subprocess.check_output([sys.executable, str(script),
        str(root / 'docs/production-readiness/active-work.json'), 'report'], cwd=root, stderr=subprocess.PIPE, timeout=30))
    need(all(same_json(calculated[key], clock[key]) for key in ('as_of', 'project_active_seconds',
        'remaining_seconds', 'worker_active_seconds', 'allowance_exceeded')))
    checkpoint = {'asOf': clock['as_of'], 'activeSeconds': clock['project_active_seconds'],
        'remainingSeconds': clock['remaining_seconds'], 'sharedAllowanceSeconds': 259200,
        'allRowsClosed': True, 'unattendedWaitsExcluded': True}
    need(same_json(cur['clockCheckpoint'], checkpoint) and same_json(verdict['clockCheckpoint'], checkpoint)
         and summary['asOf'] == clock['as_of'] and summary['clockActiveSeconds'] == clock['project_active_seconds']
         and summary['documentedRemainingSeconds'] == clock['remaining_seconds'])
    proof = strict_json(bound(cur['clockImportProof']).read_bytes())
    prior = proof['priorDeliveryReceipt']
    need(hashlib.sha256(canonical(prior).encode()).hexdigest() == PRIOR_RECEIPT_CANONICAL_SHA256)
    need(prior['contract'] == 'accesslobby.round22-final-delivery-clock-receipt.v1'
         and prior['canonicalEvidenceMerge'] == EVIDENCE and prior['canonicalEvidenceTree'] == EVIDENCE_TREE
         and prior['canonicalCheckpoint'] == {'asOf': '2026-12-04T21:59:06Z',
             'activeSeconds': 134383, 'remainingSeconds': 124817}
         and type(prior['sharedIncrementSeconds']) is int and prior['sharedIncrementSeconds'] == 1230
         and prior['projectedAfterImport'] == {'as_of': '2026-12-04T22:19:36Z',
             'project_active_seconds': 135613, 'remaining_seconds': 123587, 'allowance_exceeded': False}
         and prior['canonicalImported'] is False and prior['nextImportOnce'] is True)
    imported = (
        ('/root/round22-final-delivery-20261204-01', '2026-12-04T21:59:06Z', '2026-12-04T22:19:36Z'),
        ('/root/round22-final-current-review-20261204', '2026-12-04T21:59:52Z', '2026-12-04T22:02:26Z'),
        ('/root/round22-final-issue-governance-20261204', '2026-12-04T22:12:47Z', '2026-12-04T22:15:03Z'))
    need(len(prior['rows']) == 3 and {row['interval_id'] for row in prior['rows']} == {item[0] for item in imported})
    for interval_id, start, end in imported:
        original = next(row for row in prior['rows'] if row['interval_id'] == interval_id)
        rows = [row for row in clock['workers'] if row['interval_id'] == interval_id]
        need(original['start'] == start and original['end'] == end and len(rows) == 1 and same_json(rows[0], original))
    cursor = proof['cursorRow']
    need(cursor['interval_id'] == '/cursor/batch13-bounded-diagnostics-20261204'
         and cursor['start'] == returned['observedInterval']['start'] and cursor['end'] == returned['observedInterval']['end']
         and type(cursor['observedSeconds']) is int and cursor['observedSeconds'] == 533
         and sum(same_json(row, cursor) for row in clock['workers']) == 1)
    original_rows = old('docs/production-readiness/active-work.json')['workers']
    need(all(sum(same_json(row, previous_row) for row in clock['workers']) == 1 for previous_row in original_rows))
    original_ids = {row['interval_id'] for row in original_rows}
    added = [row for row in clock['workers'] if row['interval_id'] not in original_ids]
    import_ids = {item[0] for item in imported} | {cursor['interval_id']}
    need(all(utc(row['start']) <= utc(row['end']) <= utc(clock['as_of'])
             and (row['interval_id'] in import_ids or utc(row['start']) >= utc('2026-12-04T22:52:28Z'))
             for row in added))
    gaps = (('2026-12-04T22:19:36Z', '2026-12-04T22:40:00Z'),
            ('2026-12-04T22:48:53Z', '2026-12-04T22:52:28Z'))
    need(all(not (utc(row['start']) < utc(end) and utc(row['end']) > utc(start))
             for row in added for start, end in gaps)
         and any('round23' in row['interval_id'] and utc(row['start']) < utc(row['end'])
                 for row in added if row['interval_id'] not in import_ids)
         and clock['project_active_seconds'] >= 136146)
    return {'contract': 'accesslobby.round23-current-continuation-verification.v1', 'passed': True,
        'sourceAreas': 12, 'originalTaskDefinitionsPreserved': 60,
        'executedToolsSourceOwnerAttributed': TOOLS, 'executionMainSource': BASE,
        'nineGitToolInputsIndependentlyVerified': True, 'executedPrivateStageIndependentlyObserved': False,
        'qualifiedProviderSuccessorHead': head, 'qualifiedProviderSuccessorMain': main,
        'qualifiedProviderSuccessorTree': tree, 'qualifiedProviderToolOnly': True,
        'originalFirstHeadFailureVerified': first_failure,
        'headFailedJobRepeatedExactlyOnce': True,
        'headCiAttemptsObserved': [1, 2],
        'headSelectedCheckoutReceiptsSha256': HEAD_SELECTED_CHECKOUT_SHA256,
        'sourceQualifications': qualification, 'operatorReceiptReadReported': True,
        'receiptContentDigestEstablished': False, 'ownerInboxAndReceiptAcknowledgementPreserved': True,
        'privateReceiptInboxAndHumanFlagsUnchangedFalse': True,
        'consumerMetadataReadsPassed': 4, 'historicalCallbackCause': 'UNKNOWN',
        'providerPreparationRefused': True, 'providerDiagnosticRequests': 0,
        'qualifiedCurlPreflightExecuted': False, 'providerPrivacyAccepted': False,
        'newNativeOrImageQualificationClaimed': False, 'installationSelected': False,
        'clockActiveSeconds': clock['project_active_seconds'], 'remainingSeconds': clock['remaining_seconds'],
        'productionReady': False}
