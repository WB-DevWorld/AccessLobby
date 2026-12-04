"""Current Round20 source/tool/clock custody, independent of frozen prior readers."""
import hashlib
import json
from pathlib import Path, PurePosixPath
import runpy
import subprocess
import zipfile


def need(value):
    if not value:
        raise ValueError('round20_continuation_refused')


def unique(pairs):
    result = {}
    for key, value in pairs:
        need(key not in result)
        result[key] = value
    return result


def verify(root, tasks, verdict, clock):
    root = Path(root)
    def read(path):
        return json.loads((root / path).read_bytes(), object_pairs_hook=unique,
                          parse_constant=lambda _: (_ for _ in ()).throw(ValueError('nonfinite_json')))
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=root, timeout=30).decode().strip()
    def bound(item):
        relative = PurePosixPath(item['path'])
        need(not relative.is_absolute() and '..' not in relative.parts)
        target = root / relative
        need(target.is_file() and not target.is_symlink())
        raw = target.read_bytes()
        need(len(raw) == item['bytes'] and hashlib.sha256(raw).hexdigest() == item['sha256'])
        return target
    path = 'docs/production-readiness/round20-continuation.json'
    current = read(path)
    need(current['contract'] == 'accesslobby.round20-continuation.v1'
         and current['baselineEvidence'] == 'f9968c4c7cf3b228960dc34a35603f69ce54d29d'
         and current['baselineSource'] == '2ef8d757799d0f64acb7ce8b6209649fc17104ce'
         and current['sourceAreas'] == 12 and current['changedRuntimeCapabilities'] == 3)
    source = current['source']
    need(source['head'] == '52fcabbfc9945dce58f28974f2991c82d2fc92ba'
         and source['tree'] == '2b203863de042f50feb84f7e4276d10d2d38e8bc'
         and source['pr'] == 126 and git('rev-parse', source['head'] + '^{tree}') == source['tree'])
    need(all(current[key] is False for key in ('installationSelected', 'coordinatorHostChanged', 'coordinatorMailSent',
         'providerChanged', 'wordpressEstateChanged', 'physicalDeviceAccepted', 'operationsReady',
         'productionReady', 'productionPromoted', 'engineCompatibilityAccepted', 'iamImageSelected',
         'actualProviderPrivacyAccepted', 'actualRecoveryAccepted')))
    for key in ('workflowMap', 'sourceProof', 'toolInventory', 'currentExecutionBatch', 'clockImportProof'):
        bound(current[key])
    proof = read(current['sourceProof']['path'])
    need(proof['areaCount'] == 12 and proof['changedRuntimeCapabilities'] == 3
         and proof['unchangedControlReviewsNotCountedAsFixes'] is True
         and proof['rootValidation']['productionNextBuild']['exitCode'] == 0
         and proof['rootValidation']['webTypecheck']['exitCode'] == 0
         and proof['rootValidation']['nativeGzipAndActualTlsIntegration'] == {'tests': 15, 'pass': 15, 'fail': 0}
         and proof['rootValidation']['signedHttpCallbackDiagnostics'] == {'tests': 7, 'pass': 7, 'fail': 0}
         and proof['privateAuthorityAbsentFromChangedFiles'] is True
         and proof['privateHandoffRestored'] is True
         and proof['privateHandoffApplicationObserved'] is False
         and all(proof[key] is False for key in ('actualProviderPrivacyAccepted',
             'actualCaptureIntegrityVerified', 'databaseRestored', 'humanRecoveryAccepted',
             'smtpSubmitted', 'physicalDevicesAccepted', 'hostChanged', 'productionReady')))
    for relative, digest in proof['sourceFileSha256'].items():
        raw = subprocess.check_output(['git', 'show', source['head'] + ':' + relative], cwd=root, timeout=30)
        need(hashlib.sha256(raw).hexdigest() == digest)
    need(current['ciObservabilityCorrections'] == proof['ciObservabilityCorrections'] == 1
         and current['initialHeadFailureCauseEstablished'] is False
         and proof['initialPrivateConsoleHeadFailed'] is True
         and proof['initialPrivateConsoleFailureCauseEstablished'] is False
         and proof['rootValidation']['privateConsoleDiagnosticWire'] == {'tests': 15, 'pass': 15, 'fail': 0})
    bound(current['consoleDiagnosticRecord'])
    for key in ('consoleOwnedBrowserProof', 'consoleRootBrowserProof'):
        bound(current[key])
        browser = read(current[key]['path'])
        need(browser['contract'] == 'accesslobby.round20-connect-browser-diagnostic.v1'
             and browser['passed'] is True and browser['ownedResourcesCleaned'] is True
             and browser['installedIamContacted'] is False and browser['nativeIamAuthenticated'] is False
             and browser['productionQualified'] is False)
        for relative, digest in browser['inputSha256'].items():
            raw = subprocess.check_output(['git', 'show', source['head'] + ':' + relative], cwd=root, timeout=30)
            need(hashlib.sha256(raw).hexdigest() == digest)
    tools = read(current['toolInventory']['path'])
    need(tools['contract'] == 'accesslobby.round20-offline-tool-source.v1'
         and tools['source'] == source['head'] and tools['tree'] == source['tree']
         and tools['installationSelected'] is False
         and tools['actualExecutedHostBytesVerified'] is False and len(tools['files']) == 2
         and {item['path'] for item in tools['files']} == {
             'infra/operations/inspect_native_gzip.py', 'infra/operations/ops_core.py'})
    for item in tools['files']:
        raw = subprocess.check_output(['git', 'show', source['head'] + ':' + item['path']], cwd=root, timeout=30)
        mode, kind, blob = git('ls-tree', source['head'], '--', item['path']).split('\t', 1)[0].split()
        need(mode == item['mode'] == '100644' and kind == 'blob' and blob == item['gitBlobSha1']
             and len(raw) == item['bytes'] and hashlib.sha256(raw).hexdigest() == item['fileSha256'])
    bound(current['operatorReturn'])
    returned = read(current['operatorReturn']['path'])
    need(current['operatorReturn'] == tasks['current_disposition']['latest_round20_operator_return']
         == verdict['latestRound20OperatorReturn']
         and current['operatorReturn']['path'] == tasks['current_disposition']['effective_current_operator_return']
             == verdict['effectiveCurrentOperatorReturn']
             == current['summary']['latestAttributedOperatorReturn']
         and returned['contract'] == 'accesslobby.cursor-round20-operator-return.v1'
         and returned['executingSource'] == '3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22'
         and returned['executingTree'] == '06f7836cabe2eb8832e70e32125ebd8017f15cda'
         and returned['qualificationHead'] == '57d68797d519021b2ffe2dac609a834675a20484'
         and returned['newEvidenceCommitProvided'] is False
         and returned['qualificationIndependentlyFetched'] is False
         and returned['baseline']['countsReread'] is False)
    provider = returned['provider']
    need(len(provider['anonymousChecks']) == 4
         and {(row['role'], row['form'], row['status']) for row in provider['anonymousChecks']} == {
             (role, form, 400) for role in ('iam', 'identity') for form in ('selected-version', 'current-key')}
         and provider['sameIamAndIdentityKeysEtagsVersionIds'] is True
         and provider['onlyRangeHeaderRemoved'] is True
         and provider['originalInspectorResult'] == 'REFUSED'
         and provider['prior1159And1623ReportsPreserved'] is True
         and provider['nativeBackupMetadataFieldsReported'] == ['postgres.databaseUser']
         and all(provider[key] is False for key in ('anonymousBodiesRetained', 'privacyAccepted',
             'rangeCausedOriginal400Established', 'downloadFollowed', 'restoreFollowed',
             'producerChecksumAvailable', 'producerObjectKeyAvailable', 'producerUploadReceiptAvailable',
             'producerBindingAccepted', 'configurationJobInspected', 'recoveryAccepted')))
    for key in ('upstreamWriterProof', 'upstreamWriterReview', 'anonymousSerializationProof', 'anonymousResponseFollowup'):
        bound(current[key])
    upstream = read(current['upstreamWriterProof']['path'])
    need(upstream['scope'] == 'OFFICIAL_PINNED_UPSTREAM_SOURCE_EXPECTATION_ONLY'
         and upstream['commit'] == '68dd5fa59d2218dc39c1e732e3c72c426293839c'
         and upstream['tree'] == 'bb20f8bbccf9ab6fd6f0e02f0def9921b93cd74d'
         and upstream['genericSearchWithoutSlashListsBucketRoot'] is True
         and upstream['composeParentUsedByWebServerWriter'] is False
         and all(upstream[key] is False for key in ('actualTargetJobFieldsObserved',
             'installedWriterBytesMatchedToUpstream', 'actualEffectiveFolderSelected',
             'actualArchiveFormatVerified', 'recoveryAccepted', 'productionReady'))
         and all(upstream[key] == 0 for key in ('liveHostReads', 'providerLists', 'objectGets',
             'backupExecutions', 'liveWrites', 'smtpSubmissions')))
    monitor = returned['monitoring']
    need(monitor['submissionState'] == 'smtp-accepted'
         and monitor['smtpAcceptedAt'] == '2026-12-04T09:56:00Z'
         and monitor['receiptReference'] == '623bc07ca792bc13a293762300af1aabbad1bd314a45132b2be41d40d0aaa55a'
         and type(monitor['directAdapterCalls']) is int and monitor['directAdapterCalls'] == 1
         and monitor['approvalConsumed'] is True
         and monitor['privateHandoffSha256'] == '6458672e92d724811acc4556a30541defe1c01d4f6c4fc6192d527863fd30bec'
         and monitor['currentManifestUsed'] is True and monitor['realmSmtpRead'] is True
         and all(monitor[key] is False for key in ('historicalRecipeUsed', 'realmSmtpChanged',
             'priorRecordsAndSearchedLogsNotificationsRealmEventsShowedEarlierSubmission',
             'receiptIndependentlyReadByCoordinator', 'sentAgain', 'inboxArrivalObserved',
             'humanResponseObserved', 'resendAllowed', 'recipientAndPrivatePathsIncluded'))
         and current['privateHandoffApplicationObserved'] is current['monitoringSubmissionObserved'] is True
         and current['monitoring'] == tasks['current_disposition']['monitoring_current'] == verdict['monitoringCurrent']
         and current['monitoring']['resendAllowed'] is False)
    monitored = current['monitoring']
    need(monitored['source'] == returned['executingSource']
         and monitored['operatorReturn'] == current['operatorReturn']['path']
         and monitored['submissionState'] == monitor['submissionState']
         and monitored['smtpAcceptedAt'] == monitor['smtpAcceptedAt']
         and monitored['receiptReference'] == monitor['receiptReference']
         and type(monitored['adapterCalls']) is int and monitored['adapterCalls'] == monitor['directAdapterCalls']
         and monitored['approvalConsumed'] is monitor['approvalConsumed'] is True
         and monitored['receiptIndependentlyReadByCoordinator'] is monitor['receiptIndependentlyReadByCoordinator'] is False
         and monitored['inboxArrivalObserved'] is monitor['inboxArrivalObserved'] is False
         and monitored['humanResponseObserved'] is monitor['humanResponseObserved'] is False
         and monitored['resendAllowed'] is monitor['resendAllowed'] is False)
    monitoring_task = next(row for row in tasks['tasks'] if row['id'] == 'R5.08')
    need(monitoring_task['state'] == 'BLOCKED'
         and monitoring_task['latest_environment_evidence'] == monitoring_task['evidence_ref']
             == current['operatorReturn']['path']
         and monitoring_task['latest_round20_environment'] == {
             'source': returned['executingSource'], 'evidence': current['operatorReturn']['path'],
             'state': 'SMTP_ACCEPTED_INBOX_AND_HUMAN_RESPONSE_OPEN',
             'nextAction': 'OBSERVE_EXISTING_MESSAGE_NO_RESEND',
             'receiptIndependentlyReadByCoordinator': False}
         and monitoring_task['next_action'] == 'Observe only the already accepted test message and its existing delivery/inbox/human-response evidence. Preserve its event, state, outbox and receipt. Do not resend, reset state or create another monitoring event. Qualify remaining installed monitoring separately without another test send.')
    consumer = returned['consumer']
    need(consumer['applicationGenerated502Observed'] is True
         and consumer['ownCallbackLog'] == {'method': 'GET', 'path': '/callback', 'status': 502,
             'completedAt': '2026-11-30T14:43:37.036Z', 'failureKind': 'Error', 'messageRecorded': False}
         and consumer['recentProxySampleContainedConsumerHost502'] is False
         and consumer['recentProxySampleProvesHistoricalProxyState'] is False
         and consumer['registeredRedirectMatchesConfiguredCallback'] is True
         and consumer['issuerDiscoveryStatus'] == 200 and consumer['discoveryIssuerMatches'] is True
         and consumer['thrownErrorCauseEstablished'] is consumer['newSuccessfulConsumerSessionObserved'] is False
         and returned['activation'] == {'id': '9057fab6-36be-4ece-a58b-85fd8666f72b',
             'state': 'succeeded', 'attempt': 1, 'requeued': False}
         and returned['productionReady'] is returned['productionPromoted'] is returned['operationsReady'] is False)
    interval = returned['observedInterval']
    rows = [row for row in clock['workers'] if row['interval_id'] == interval['intervalId']]
    need(len(rows) == 1 and rows[0]['start'] == interval['start'] == '2026-12-04T09:46:00Z'
         and rows[0]['end'] == interval['end'] == '2026-12-04T09:56:26Z' and interval['seconds'] == 626)
    # WordPress did not trigger: retain original qualified scope, never fabricate fresh jobs.
    need(git('rev-parse', source['head'] + ':integrations/wordpress')
         == git('rev-parse', current['baselineSource'] + ':integrations/wordpress')
         and current['applicableHeadJobCount'] == 10
         and current['freshWordpressRunClaimed'] is False)
    results = {}
    for prefix, flag in (('head', 'exactHeadQualified'), ('main', 'actualMainQualified'),
                         ('published', 'publishedArtifactsQualified')):
        need(type(current[flag]) is bool)
        if current[flag]:
            reader = bound(current[prefix + 'Verifier'])
            bound(current[prefix + 'Qualification'])
            function = runpy.run_path(str(reader))['verify']
            if prefix == 'published':
                bound(current['publishedPacket'])
                result = function(root, (root / current['publishedPacket']['path']).parent)
            else:
                result = function(root)
            need(result['source'] == (source['head'] if prefix == 'head' else source['main'])
                 and result['sourceTree'] == source['tree'])
            results[prefix] = result
    need(not current['actualMainQualified'] or current['exactHeadQualified'])
    need(not current['publishedArtifactsQualified'] or current['actualMainQualified'])
    if current['publishedArtifactsQualified']:
        bound(current['qualifiedRelease'])
        qualified = read(current['qualifiedRelease']['path'])
        need(qualified['source'] == source['main'] and qualified['tree'] == source['tree']
             and qualified['sourceAndArtifactQualified'] is True
             and qualified['appPublisherAttempt'] == 2 and qualified['iamPublisherAttempt'] == 1
             and qualified['boundedAdditionalPublisherAttemptsUsed'] == current['boundedAdditionalPublisherAttemptsUsed'] == 1
             and qualified['furtherAutomaticRepeatAuthorized'] is current['furtherAutomaticRepeatAuthorized'] is False
             and qualified['firstHeadFailureRetained'] is qualified['firstPublicationFailureRetained'] is True
             and qualified['originalFailureCausesEstablished'] is False
             and all(qualified[key] is False for key in ('installationSelected', 'iamImageSelected',
                 'engineCompatibilityAccepted', 'hostAccepted', 'stagingAccepted', 'operationsReady',
                 'productionReady', 'productionPromoted', 'allNativeArchivesIndependentlyAccepted')))
    if current['exactHeadQualified']:
        for key in ('headPacketManifest', 'headNativeOperatorVerifier', 'headNativeOperatorQualification',
                    'headPrivateConsoleVerifier', 'headPrivateConsoleQualification'):
            bound(current[key])
        evidence = (root / current['headVerifier']['path']).parent
        native = runpy.run_path(str(root / current['headNativeOperatorVerifier']['path']))['verify'](root, evidence)
        console = runpy.run_path(str(root / current['headPrivateConsoleVerifier']['path']))['verify'](evidence)
        need(native['passed'] is console['passed'] is True and native['source'] == source['head'])
        results['nativeOperators'] = native
        results['privateConsole'] = console
    if current['actualMainQualified']:
        for key in ('mainNativeOperatorVerifier', 'mainNativeOperatorQualification',
                    'mainPrivateConsoleVerifier', 'mainPrivateConsoleQualification'):
            bound(current[key])
        evidence = (root / current['mainVerifier']['path']).parent
        native = runpy.run_path(str(root / current['mainNativeOperatorVerifier']['path']))['verify'](root, evidence)
        console = runpy.run_path(str(root / current['mainPrivateConsoleVerifier']['path']))['verify'](evidence)
        need(native['passed'] is console['passed'] is True and native['source'] == source['main'])
        results['mainNativeOperators'] = native
        results['mainPrivateConsole'] = console
    held_path = bound(current['firstPublicationHeldPacket'])
    held = read(current['firstPublicationHeldPacket']['path'])
    repeat = read(current['publicationRepeatRequest']['path'])
    bound(current['publicationRepeatRequest'])
    need(held['status'] == 'MAIN_SOURCE_QUALIFIED_PUBLISHED_IMAGE_AUDIT_FAILED'
         and held['source'] == source['main'] and held['sourceTree'] == source['tree']
         and held['mainQualified'] is True
         and all(held[key] is False for key in ('publishedImagesQualified', 'ownedPublishedInspectionQualified',
             'sourceAndArtifactQualified', 'applicationReleaseSelected', 'iamImageSelected',
             'hostInstallationAccepted', 'operationsReady', 'productionReady', 'productionPromoted'))
         and held['appPublisher']['run'] == repeat['run'] == 47325299909
         and held['appPublisher']['auditJobPassed'] is False
         and held['appPublisher']['causeEstablished'] is False
         and current['publicationFailureCauseEstablished'] is False
         and current['publishedImageAuditFirstAttemptPassed'] is False
         and repeat['source'] == source['main'] and repeat['maxAdditionalPublisherAttempts'] == 1
         and current['additionalPublicationAttemptsAuthorized'] == 1
         and repeat['codeOrGuardsChanged'] is repeat['originalCauseEstablished'] is False
         and repeat['originalArchiveRetained'] is True and repeat['realMonitoringSendAuthorized'] is False)
    first_pub = held_path.parent / 'failures/ebb70ac-publisher-47325299909'
    old_archive = (first_pub / 'original.zip').read_bytes()
    old_report = json.loads((first_pub / 'original-report.json').read_bytes(), object_pairs_hook=unique)
    need(len(old_archive) == 954 and hashlib.sha256(old_archive).hexdigest()
             == held['appPublisher']['failedArchiveSha256']
             == 'c0f817c6c81d311a6d7dd0cfbe5a733c5992367b196e77c1355b02572db5c82a'
         and old_report['passed'] is False and old_report['sourceCommit'] == source['main']
         and old_report['images'] == [] and old_report['failures'] == ['command_failed']
         and old_report['rawTemporaryDataRemoved'] is old_report['ownedImagesRemoved'] is True)
    with zipfile.ZipFile(first_pub / 'original.zip') as zipped:
        need(zipped.namelist() == ['report.json']
             and zipped.read('report.json') == (first_pub / 'original-report.json').read_bytes())
    # The original failed browser navigation remains an original failure, even
    # after a separately changed diagnostic source completes new qualification.
    failure = read(current['firstHeadFailure']['path'])
    bound(current['firstHeadFailure'])
    for descriptor in current['firstHeadEvidence']:
        bound(descriptor)
    failed = root / 'docs/qa/round20-2026-12-04/first-head-failure'
    original = read('docs/qa/round20-2026-12-04/first-head-failure/original-report.json')
    metadata = read('docs/qa/round20-2026-12-04/first-head-failure/artifact-metadata.json')
    archive = (failed / 'original.zip').read_bytes()
    report_bytes = (failed / 'original-report.json').read_bytes()
    need(failure['head'] == 'b20afa7c47212dd8e99328963b3a560eaeaec79b'
         and failure['sourceTree'] == 'b0877c23cea70792d4a91e3a79cce84e9ef7b082'
         and failure['actualSyntheticSource'] == original['source'] == '2fb619e77543d5b0ac564c733698f436f6cbe6d6'
         and metadata['id'] == failure['artifact'] == 15829756961
         and metadata['workflow_run']['head_sha'] == failure['head']
         and metadata['workflow_run']['id'] == failure['run'] == 47312587883
         and failure['job'] == 144971424526
         and len(archive) == failure['archiveBytes'] == metadata['size_in_bytes'] == 1524
         and hashlib.sha256(archive).hexdigest() == failure['archiveSha256']
             == metadata['digest'].removeprefix('sha256:')
             == '232eedf36963658d4bcbe90cb23a9ec539950da173be01f996b49be567e6d1cd'
         and len(report_bytes) == failure['originalReportBytes'] == 7226
         and hashlib.sha256(report_bytes).hexdigest() == failure['originalReportSha256']
             == '6321a31070e13bf0801827230c2bfbecc3d84a41c1b6183905e1d037fba64d26'
         and original['passed'] is False and failure['headQualified'] is False
         and original['failure']['phase'] == failure['failedPhase'] == 'trusted_browser_console_navigation'
         and original['browserObservations']['credentialsFilled'] is False
         and original['checks']['ownedResourcesCleaned'] is True
         and all(failure[key] is False for key in ('causeEstablished', 'credentialRejectionEstablished',
             'unchangedRerunPerformed', 'hostInstallationAccepted', 'productionReady', 'liveChanges')))
    with zipfile.ZipFile(failed / 'original.zip') as zipped:
        need(zipped.namelist() == ['report.json'] and zipped.read('report.json') == report_bytes)
    for relative, digest in failure['fixtureSourceUnchangedFromQualifiedBase'].items():
        for revision in (failure['head'], current['baselineSource']):
            raw = subprocess.check_output(['git', 'show', revision + ':' + relative], cwd=root, timeout=30)
            need(hashlib.sha256(raw).hexdigest() == digest)
    summary = current['summary']
    need(summary['sourceHead'] == source['head'] and summary['sourceTree'] == source['tree']
         and summary['sourceMain'] == source['main'] and summary['pr'] == source['pr']
         and summary['sourceAreas'] == current['sourceAreas']
         and summary['changedRuntimeCapabilities'] == current['changedRuntimeCapabilities']
         and summary['ciObservabilityCorrections'] == current['ciObservabilityCorrections']
         and summary['status'] == source['status'])
    for key in ('exactHeadQualified', 'actualMainQualified', 'publishedArtifactsQualified',
                'installationSelected', 'operationsReady', 'productionReady', 'productionPromoted',
                'privateHandoffApplicationObserved', 'actualProviderPrivacyAccepted',
                'actualRecoveryAccepted', 'physicalDeviceAccepted'):
        need(summary[key] is current[key])
    need(summary['hostAccepted'] is False and summary['monitoringSubmissionObserved'] is True
         and summary['monitoringSmtpAccepted'] is True and summary['monitoringResendAllowed'] is False
         and summary['monitoringInboxArrivalObserved'] is summary['monitoringHumanResponseObserved'] is False
         and summary['privateHandoffRecovered'] is current['privateHandoffRecovered'] is True
         and summary['currentExecutionBatch'] == current['currentExecutionBatch']['path']
         and summary['clockActiveSeconds'] == clock['project_active_seconds']
         and summary['documentedRemainingSeconds'] == clock['remaining_seconds']
         and summary['asOf'] == clock['as_of'])
    need(current['summary'] == tasks['current_disposition']['latest_round20_source']
         == verdict['latestRound20Source']
         and tasks['current_disposition']['effective_current_readiness_record'] == path
         == verdict['effectiveCurrentReadinessRecord']
         and tasks['current_disposition']['effective_current_execution_batch']
             == current['currentExecutionBatch']['path'] == verdict['effectiveCurrentExecutionBatch']
         and current['clockCheckpoint'] == verdict['clockCheckpoint']
         and clock['as_of'] == current['clockCheckpoint']['asOf'])
    need(sum(row['interval_id'] == '/root/round19-final-delivery-20261203' for row in clock['workers']) == 1)
    return {'passed': True, 'source': source['head'], 'sourceTree': source['tree'],
            'twelveExistingAreasPreserved': True, 'changedRuntimeCapabilities': 3,
            'currentAliasesAgree': True, 'approvedMonitorSmtpAcceptedNoResend': True,
            'qualifiedStages': sorted(results), 'qualification': results,
            'sourceAndAttributedOperatorScopesPreserved': True,
            'coordinatorLiveChanges': False, 'productionReady': False}
