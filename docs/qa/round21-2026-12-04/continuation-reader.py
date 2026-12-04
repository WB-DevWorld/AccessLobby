"""Round21 tool qualification and current owner observations; no host acceptance."""
import datetime as dt
import hashlib
import json
import math
from pathlib import Path, PurePosixPath
import re
import runpy
import subprocess
import sys


BASE = 'ebb70ac2826baac072d079d354ac571eeb3c90dd'
APP_TREE = '2b203863de042f50feb84f7e4276d10d2d38e8bc'
EVIDENCE = '83db6cb82f00baf666ca834c583e672cde8195be'
EVIDENCE_TREE = 'a39675d2fcde7a96186648af5d4383de00aba34a'
SENDING_SOURCE = '3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22'
RECEIPT = '623bc07ca792bc13a293762300af1aabbad1bd314a45132b2be41d40d0aaa55a'
FIRST_HEAD = '17ad45d2929a9a0e36112c667384152def893fd4'
SECOND_HEAD = '6649c11103746d4cb9fd46a39b0f03fa4a742186'
CURRENT = 'docs/production-readiness/round21-continuation.json'
BATCH = 'docs/production-readiness/cursor-batch-13-bounded-diagnostics-2026-12-04.md'
OWNER = 'docs/qa/round21-2026-12-04/owner-inbox-observation.json'
TOOLS = {
    'infra/operations/diagnose_provider_anonymous.py',
    'infra/operations/inspect_native_postgres.py',
    'infra/operations/inspect_monitor_receipt.py',
    'examples/reference-consumer/inspect-runtime.mjs',
}
REFERENCES = {'infra/operations/' + name for name in (
    'ops_core.py', 'inspect_offhost.py', 's3_store.py', 'inspect_native_gzip.py', 'monitor.py')}
SOURCE_PATHS = TOOLS | {
    'infra/operations/ci_native_postgres_inspection.py',
    'infra/operations/native-postgres-fixture/Dockerfile',
    'infra/operations/native-postgres-fixture/run.py',
    'infra/operations/test_ci_native_postgres_inspection.py',
    'infra/operations/test_diagnose_provider_anonymous.py',
    'infra/operations/test_inspect_monitor_receipt.py',
    'infra/operations/test_inspect_native_postgres.py',
    'examples/reference-consumer/test/inspect-runtime.test.mjs',
    '.github/workflows/ci.yml', 'CURRENT-WORK.md',
    'docs/production-readiness/round21-major-workflows.md',
}
APP_TREES = {'apps/api', 'apps/web', 'infra/keycloak', 'infra/iam-gateway', 'integrations/wordpress'}
APP_FILES = {'package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', '.dockerignore'} | {
    'examples/reference-consumer/' + name for name in (
        'Dockerfile', 'package.json', 'server.mjs', 'policy.mjs', 'logout.mjs',
        'account-links.mjs', 'config.mjs', 'diagnostics.mjs', 'memberships.mjs',
        'app-entry.mjs', 'notes.mjs', 'peer-sessions.mjs')}


def need(value):
    if not value:
        raise ValueError('round21_continuation_refused')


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
        raise ValueError('round21_continuation_refused')

    return json.loads(raw, object_pairs_hook=unique, parse_float=finite, parse_constant=constant)


def same_json(left, right):
    # JSON booleans must not silently compare equal to numeric 0/1.
    return json.dumps(left, sort_keys=True, separators=(',', ':'), allow_nan=False) == \
        json.dumps(right, sort_keys=True, separators=(',', ':'), allow_nan=False)


def utc(value):
    need(isinstance(value, str) and value.endswith('Z'))
    parsed = dt.datetime.fromisoformat(value[:-1] + '+00:00')
    need(parsed.utcoffset() == dt.timedelta(0))
    return parsed


def verify(root, tasks, verdict, clock):
    root = Path(root).resolve()

    def git(*args):
        return subprocess.check_output(['git', '--no-replace-objects', *args], cwd=root,
                                       stderr=subprocess.PIPE, timeout=30)

    def git_text(*args):
        return git(*args).decode().strip()

    def payload(relative):
        need(isinstance(relative, str))
        path = PurePosixPath(relative)
        need(str(path) == relative and not path.is_absolute()
             and '..' not in path.parts and '\\' not in relative)
        target = root / path
        need(target.resolve(strict=True).is_relative_to(root) and target.is_file())
        need(all(not item.is_symlink() for item in (target, *target.parents) if item != root and root in item.parents))
        return target

    def read(relative):
        return strict_json(payload(relative).read_bytes())

    def bound(item):
        need(isinstance(item, dict) and type(item['bytes']) is int and 0 < item['bytes'] <= 32 * 1024 ** 2
             and isinstance(item['sha256'], str) and re.fullmatch(r'[0-9a-f]{64}', item['sha256']))
        target = payload(item['path'])
        raw = target.read_bytes()
        need(len(raw) == item['bytes'] and hashlib.sha256(raw).hexdigest() == item['sha256'])
        return target

    current = read(CURRENT)
    need(current['contract'] == 'accesslobby.round21-continuation.v1' and current['draft'] is False
         and current['baselineEvidence'] == EVIDENCE and current['baselineApplicationSource'] == BASE
         and current['sourceAreas'] == 12 and current['newStandaloneTools'] == 4)
    source = current['source']
    need(source['base'] == BASE and type(source['pr']) is int and source['pr'] == 128
         and all(isinstance(source[key], str) and re.fullmatch(r'[0-9a-f]{40}', source[key]) for key in ('head', 'tree'))
         and git_text('rev-parse', source['head'] + '^{tree}') == source['tree'])
    lineage = git_text('rev-list', '--reverse', BASE + '..' + source['head']).splitlines()
    need(lineage[:2] == [FIRST_HEAD, SECOND_HEAD] and lineage[-1] == source['head'])
    for parent, child in zip([BASE, *lineage], lineage):
        need(git_text('show', '-s', '--format=%P', child).split() == [parent])
    if source['main'] is not None:
        need(isinstance(source['main'], str) and re.fullmatch(r'[0-9a-f]{40}', source['main'])
             and git_text('show', '-s', '--format=%P', source['main']).split() == [BASE, source['head']]
             and git_text('rev-parse', source['main'] + '^{tree}') == source['tree'])
    changed = set(git_text('diff', '--name-only', BASE, source['head']).splitlines())
    need(TOOLS <= changed and all(path in SOURCE_PATHS or path.startswith('docs/qa/round21-2026-12-04/') for path in changed))
    need(all(current[key] is False for key in (
        'operatorToolInstallationSelected', 'actualProviderDiagnosticExecuted', 'actualNativeArchiveInspected',
        'actualConsumerDiagnosticExecuted', 'actualPrivateReceiptInspected', 'actualProviderPrivacyAccepted',
        'actualRecoveryAccepted', 'physicalDeviceAccepted', 'coordinatorHostChanged', 'coordinatorMailSent',
        'wordpressEstateChanged', 'engineCompatibilityAccepted', 'iamImageSelected', 'stagingAccepted',
        'operationsReady', 'productionReady', 'productionPromoted')))

    application = current['qualifiedApplication']
    need(application['source'] == BASE and application['tree'] == APP_TREE and application['evidenceCommit'] == EVIDENCE
         and application['runtimeFilesUnchanged'] is True
         and application['newApplicationImageQualificationClaimed'] is application['installationSelected'] is False
         and current['historicalRound20ReaderSource'] == EVIDENCE
         and current['historicalRound20Tree'] == git_text('rev-parse', EVIDENCE + '^{tree}') == EVIDENCE_TREE)
    release_path = bound(application['release'])
    need(release_path.read_bytes() == git('show', EVIDENCE + ':' + application['release']['path']))
    release = read(application['release']['path'])
    need(release['contract'] == 'accesslobby.round20-qualified-release.v1' and release['source'] == BASE
         and release['tree'] == APP_TREE and release['sourceAndArtifactQualified'] is True
         and set(release['published']) == {'api', 'web', 'iam', 'iam-gateway', 'reference-consumer'}
         and all(re.fullmatch(r'ghcr.io/wb-devworld/[a-z-]+@sha256:[0-9a-f]{64}', ref) for ref in release['published'].values())
         and all(release[key] is False for key in ('installationSelected', 'iamImageSelected',
             'engineCompatibilityAccepted', 'hostAccepted', 'stagingAccepted', 'operationsReady',
             'productionReady', 'productionPromoted')))
    for key in ('toolInventory', 'sourceProof', 'workflowMap', 'currentExecutionBatch', 'ownerInboxObservation', 'latestProtectedReturn'):
        bound(current[key])
    need(current['currentExecutionBatch']['path'] == BATCH
         and current['continuationBaseBatch'] == 'docs/production-readiness/cursor-batch-12-independent-recovery-2026-12-04.md')

    inventory = read(current['toolInventory']['path'])
    need(inventory['contract'] == 'accesslobby.round21-operator-tool-inventory.v1'
         and inventory['source'] == source['head'] and inventory['tree'] == source['tree']
         and inventory['applicationQualifiedSource'] == BASE and inventory['applicationQualifiedTree'] == APP_TREE
         and inventory['newStandaloneTools'] == 4 and inventory['allFilesFromOneSource'] is True
         and all(inventory[key] is False for key in ('applicationRuntimeFileChanges', 'toolInstallationSelected',
             'actualExecutingHostBytesIndependentlyObserved', 'productionReady')))
    entries = inventory['files']
    need(len(entries) == len({item['path'] for item in entries}) == 9
         and {item['path'] for item in entries} == TOOLS | REFERENCES)
    source_hashes = {}
    for item in entries:
        path = item['path']
        raw = git('show', source['head'] + ':' + path)
        mode, kind, blob = git_text('ls-tree', source['head'], '--', path).split('\t', 1)[0].split()
        need(mode == item['mode'] == '100644' and kind == 'blob' and blob == item['gitBlobSha1']
             and type(item['bytes']) is int and len(raw) == item['bytes']
             and hashlib.sha256(raw).hexdigest() == item['sha256']
             and item['purpose'] == ('new_standalone_tool' if path in TOOLS else 'unchanged_support_or_hashed_reference'))
        source_hashes[path] = item['sha256']
        if path in REFERENCES:
            need(raw == git('show', BASE + ':' + path))
    proof = read(current['sourceProof']['path'])
    need(proof['contract'] == 'accesslobby.round21-operator-source-verification.v1'
         and proof['sourceBase'] == BASE and proof['baseApplicationTree'] == APP_TREE
         and proof['qualifiedApplicationEvidence'] == EVIDENCE and proof['areaCount'] == 12
         and proof['newStandaloneTools'] == 4 and proof['toolFilesSha256'] == source_hashes
         and proof['applicationRuntimeFilesUnchanged'] is proof['applicationDockerfileInputsUnchanged'] is True
         and proof['bakedSourceStampCanDifferOnRebuild'] is True
         and proof['newApplicationImageQualificationClaimed'] is proof['newApplicationPublicationRequiredForToolBundle'] is False)
    need(set(proof['applicationInputTrees']) == APP_TREES and set(proof['applicationInputFilesSha256']) == APP_FILES)
    for path, tree in proof['applicationInputTrees'].items():
        need(git_text('rev-parse', BASE + ':' + path) == git_text('rev-parse', source['head'] + ':' + path) == tree)
    for path, digest in proof['applicationInputFilesSha256'].items():
        raw = git('show', BASE + ':' + path)
        need(raw == git('show', source['head'] + ':' + path) and hashlib.sha256(raw).hexdigest() == digest)
    need(all(proof[key] is False for key in (
        'localNativePgRestorePerformed', 'existingActualProviderPrivacyAccepted', 'actualArchiveReaderExecuted',
        'actualConsumerDiagnosticExecuted', 'actualPrivateReceiptInspected', 'databaseRestored',
        'genuineIamRecoveryPerformed', 'coordinatorSmtpSubmitted', 'physicalDeviceJourneyPerformed',
        'installationSelected', 'productionReady', 'mailboxIndependentlyAccessed', 'monitorResendAllowed', 'privateInputsCommitted'))
         and proof['ownerForwardedInboxArrivalAndReceiptAcknowledgement'] is True)

    protected = read(current['latestProtectedReturn']['path'])
    need(current['latestProtectedReturn']['path'] == 'docs/qa/round20-2026-12-04/cursor-operator-return-0956.json'
         and bound(current['latestProtectedReturn']).read_bytes()
         == git('show', EVIDENCE + ':' + current['latestProtectedReturn']['path'])
         and protected['executingSource'] == SENDING_SOURCE
         and protected['monitoring']['smtpAcceptedAt'] == '2026-12-04T09:56:00Z'
         and protected['monitoring']['receiptReference'] == RECEIPT
         and protected['monitoring']['directAdapterCalls'] == 1
         and protected['monitoring']['resendAllowed'] is False
         and protected['consumer']['thrownErrorCauseEstablished'] is False
         and protected['provider']['privacyAccepted'] is protected['provider']['recoveryAccepted'] is False)
    owner = read(current['ownerInboxObservation']['path'])
    need(current['ownerInboxObservation']['path'] == OWNER
         and owner['contract'] == 'accesslobby.round21-owner-inbox-observation.v1'
         and owner['evidenceMode'] == 'owner_forwarded_message_fields'
         and owner['displayedArrival']['time'] == '09:57'
         and owner['displayedArrival']['dateContext'] == '2026-12-04'
         and owner['displayedArrival']['precision'] == 'minute'
         and owner['displayedArrival']['headerDateProvided'] is owner['displayedArrival']['exactArrivalInstantKnown'] is False
         and same_json(owner['messageEvent'], {
             'contract': 'accesslobby.operations.v1', 'environment': 'staging-monitor-test', 'task': 'monitor',
             'testOnly': True, 'completedAt': '2026-12-04T09:55:57Z',
             'runId': '43b15e21e32640198a531099f0635798', 'source': SENDING_SOURCE,
             'failures': [{'check': 'owner-approved-monitoring-test', 'error': 'controlled_delivery_test'}]})
         and owner['existingSubmission']['smtpAcceptedAt'] == '2026-12-04T09:56:00Z'
         and owner['existingSubmission']['reportedReceiptReference'] == RECEIPT
         and owner['existingSubmission']['sameSourceEnvironmentTestWindowConsistent'] is True
         and owner['existingSubmission']['referenceIsEstablishedFingerprintOrDigest']
             is owner['existingSubmission']['privateReceiptEventBindingIndependentlyRead'] is False
         and all(owner[key] is True for key in ('inboxArrivalObservedByOwner', 'ownerAcknowledgedInboxArrival',
             'humanReceiptAcknowledgementObserved', 'approvalConsumed', 'addressesOmitted', 'protectedPathsOmitted'))
         and all(owner[key] is False for key in ('mailboxIndependentlyAccessedByCoordinator',
             'inboxArrivalIndependentlyVerifiedByCoordinator', 'separateIncidentResponseObserved',
             'responseTimestampProvided', 'sendAllowed', 'smtpResubmittedByCoordinator', 'rawMessageCommitted',
             'acknowledgementExactArrivalInstantKnown', 'formalReplyEmailRequiredByOriginalTask',
             'nativeIamPasswordRecoveryExercised')))
    monitor = current['monitoring']
    need(monitor['contract'] == 'accesslobby.current-monitoring-observation.v2'
         and monitor['state'] == 'SMTP_ACCEPTED_OWNER_INBOX_AND_RECEIPT_ACK_CONFIRMED'
         and monitor['smtpAcceptedAt'] == owner['existingSubmission']['smtpAcceptedAt']
         and monitor['receiptReference'] == RECEIPT and monitor['sendingSource'] == SENDING_SOURCE
         and type(monitor['directAdapterCalls']) is int and monitor['directAdapterCalls'] == 1
         and monitor['ownerEvidence'] == current['ownerInboxObservation']
         and monitor['humanResponseKind'] == 'owner_receipt_acknowledgement_in_this_chat'
         and all(monitor[key] is True for key in ('approvalConsumed', 'inboxArrivalObserved', 'humanResponseObserved'))
         and all(monitor[key] is False for key in ('receiptReferenceEstablishedAsFingerprintOrDigest',
             'sendAllowed', 'resendAllowed', 'stateResetAllowed', 'newEventAllowed',
             'mailboxIndependentlyAccessedByCoordinator', 'receiptIndependentlyReadByCoordinator',
             'fullInstalledMonitoringAccepted', 'incidentResponseLatencyMeasured', 'formalReplyEmailRequired')))

    qualifications = {}
    for phase, flag in (('head', 'headQualified'), ('main', 'actualMainQualified')):
        need(type(current[flag]) is bool)
        if current[flag]:
            reader = bound(current[phase + 'Verifier'])
            saved = bound(current[phase + 'Qualification'])
            packet = bound(current[phase + 'PacketManifest'])
            need(reader.parent == saved.parent == packet.parent)
            result = runpy.run_path(str(reader))['verify'](root, packet.parent)
            need(same_json(result, strict_json(saved.read_bytes()))
                 and result['contract'] == 'accesslobby.round21-tool-source-qualification.v1'
                 and result['passed'] is True and result['phase'] == phase
                 and result['source'] == source['head' if phase == 'head' else 'main']
                 and result['tree'] == source['tree'] and result['base'] == BASE
                 and result['applicableJobsPassed'] == 5
                 and result['toolSourceSha256'] == {key: source_hashes[key] for key in sorted(TOOLS)}
                 and result['nativeProductionRunnerExercised'] is result['eightNativeCasesIndependentlyChecked'] is True
                 and result['retainedRound20ApplicationBytesVerified'] is True
                 and all(result[key] is False for key in ('newPublishedImagesQualified',
                     'privateOperatorSixFreshlyQualified', 'wordpressFreshlyQualified', 'hostInstallationAccepted',
                     'providerCaptureTrustEstablished', 'databaseRestored', 'recoverabilityAccepted',
                     'productionReady', 'liveChanges')))
            qualifications[phase] = result
    need(type(current['toolBundleQualified']) is bool
         and current['toolBundleQualified'] is (current['headQualified'] and current['actualMainQualified'])
         and (not current['actualMainQualified'] or current['headQualified']))
    failure_path = 'docs/qa/round21-2026-12-04/first-head-failure/failure-record.json'
    original_failure = git('show', source['head'] + ':' + failure_path)
    need(original_failure == git('show', SECOND_HEAD + ':' + failure_path))
    first_failure = strict_json(original_failure)
    need(first_failure['contract'] == 'accesslobby.round21-first-head-failure.v1'
         and first_failure['source'] == FIRST_HEAD and first_failure['base'] == BASE
         and first_failure['underlyingNativeFixtureResult'] == 'UNOBSERVABLE'
         and first_failure['nativeArtifactAvailable'] is first_failure['nativeOriginalReportAvailable'] is False
         and all(first_failure[key] is False for key in ('nativeParserFailureEstablished',
             'readerImportOfSendingModuleEstablished', 'headQualified', 'mainQualified',
             'hostInstallationAccepted', 'databaseRestored', 'recoverabilityAccepted', 'productionReady', 'liveChanges')))
    for filename, digest in first_failure['evidenceSha256'].items():
        need('/' not in filename and hashlib.sha256(git('show', source['head'] + ':'
             + str(PurePosixPath(failure_path).parent / filename))).hexdigest() == digest)
    expected_failures = {
        failure_path: ('accesslobby.round21-first-head-failure.v1', FIRST_HEAD),
        'docs/qa/round21-2026-12-04/second-head-failure/failure-record.json':
            ('accesslobby.round21-second-head-failure.v1', SECOND_HEAD),
    }
    need(len(current['failureRecords']) == 2
         and {descriptor['path'] for descriptor in current['failureRecords']} == set(expected_failures))
    for descriptor in current['failureRecords']:
        record_bytes = bound(descriptor).read_bytes()
        need(record_bytes == git('show', source['head'] + ':' + descriptor['path']))
        failure = strict_json(record_bytes)
        contract, failed_source = expected_failures[descriptor['path']]
        need(failure['contract'] == contract and failure['source'] == failed_source and failure['base'] == BASE
             and all(failure[key] is False for key in ('headQualified', 'mainQualified', 'hostInstallationAccepted',
                 'databaseRestored', 'recoverabilityAccepted', 'productionReady', 'liveChanges', 'nativeParserFailureEstablished')))
        parent = PurePosixPath(descriptor['path']).parent
        for filename, digest in failure['evidenceSha256'].items():
            relative = str(parent / filename)
            raw = payload(relative).read_bytes()
            need(raw == git('show', source['head'] + ':' + relative)
                 and hashlib.sha256(raw).hexdigest() == digest)
        if failed_source == FIRST_HEAD:
            need(same_json(failure, first_failure))
        else:
            need(failure['productionReaderExercised'] is False and failure['ownedCleanupPassed'] is True
                 and failure['failureStage'] == 'native_fixture_input_copy'
                 and failure['failure'] == 'owned_command_failed')
            report = read(str(parent / 'originals/native-postgres-inspection-report.json'))
            need(report['contract'] == 'accesslobby.native-postgres-production-ci.v1'
                 and report['sourceSha'] == failure['syntheticCommit']
                 and report['failureStage'] == failure['failureStage'] and report['failure'] == failure['failure']
                 and all(report[key] is False for key in ('passed', 'nativeProductionRunnerExercised',
                     'nativeAdapterSubstituted', 'databaseRestored', 'recoverabilityAccepted', 'productionReady', 'liveChanges'))
                 and report['cleanup']['passed'] is True)
    need(len(current['failureEvidence']) == 1 and current['failureEvidence'][0]['path'] ==
         'docs/qa/round21-2026-12-04/second-head-failure/archives/native-postgres-inspection.zip')
    for descriptor in current['failureEvidence']:
        need(bound(descriptor).read_bytes() == git('show', source['head'] + ':' + descriptor['path']))

    disposition = tasks['current_disposition']
    summary = current['summary']
    need(same_json(summary, disposition['latest_round21_tools'])
         and same_json(summary, verdict['latestRound21Tools'])
         and disposition['effective_current_readiness_record'] == verdict['effectiveCurrentReadinessRecord'] == CURRENT
         and disposition['effective_current_execution_batch'] == verdict['effectiveCurrentExecutionBatch'] == BATCH
         and same_json(monitor, disposition['monitoring_current']) and same_json(monitor, verdict['monitoringCurrent'])
         and disposition['effective_current_operator_return'] == verdict['effectiveCurrentOperatorReturn']
             == current['latestProtectedReturn']['path'])
    pending = {
        'approvedMonitoringDeliveryAndReceiptAcknowledgement': False,
        'fullInstalledMonitoringCoverage': True, 'selectedHostInstallation': True,
        'installedAffectedUserJourneys': True, 'humanMfaAndIndependentRecovery': True,
        'providerPrivacyAndTrustedCaptures': True, 'correspondingStoresRestoreLoginAndRollback': True,
        'installedAndroidAndIos': True,
    }
    need(same_json(verdict['currentNotYetAccepted'], pending)
         and same_json(disposition['current_not_yet_accepted'], pending))
    need(summary['sourceHead'] == source['head'] and summary['sourceTree'] == source['tree']
         and summary['sourceMain'] == source['main'] and summary['pr'] == source['pr']
         and summary['qualifiedApplicationSource'] == BASE and summary['qualifiedApplicationTree'] == APP_TREE
         and summary['sourceAreas'] == 12 and summary['newStandaloneTools'] == 4
         and summary['status'] == ('TOOL_BUNDLE_QUALIFIED_APPLICATION_UNCHANGED_INSTALLATION_UNSELECTED'
             if current['toolBundleQualified'] else 'TOOL_QUALIFICATION_PENDING'))
    for key in ('headQualified', 'actualMainQualified', 'toolBundleQualified', 'operatorToolInstallationSelected',
                'operationsReady', 'productionReady'):
        need(summary[key] is current[key])
    need(summary['newApplicationImageQualificationClaimed'] is summary['monitoringResendAllowed'] is summary['mailboxIndependentlyAccessed'] is False
         and summary['monitoringSmtpAccepted'] is summary['monitoringInboxArrivalObserved'] is summary['monitoringHumanResponseObserved'] is True
         and summary['currentExecutionBatch'] == BATCH)
    definitions = ('id', 'title', 'required_action', 'acceptance', 'lead_lane')
    original_tasks = strict_json(git('show', EVIDENCE + ':docs/production-readiness/task-ledger.json'))['tasks']
    need(len(tasks['tasks']) == len({task['id'] for task in tasks['tasks']}) == len(original_tasks) == 60
         and {task['id']: {key: task[key] for key in definitions} for task in tasks['tasks']}
             == {task['id']: {key: task[key] for key in definitions} for task in original_tasks})
    monitoring_task = next(task for task in tasks['tasks'] if task['id'] == 'R5.08')
    need(monitoring_task['state'] == 'BLOCKED' and monitoring_task['latest_environment_evidence'] == OWNER
         and monitoring_task['evidence_ref'] == OWNER and same_json(monitoring_task['latest_round21_environment'], {
             'evidence': OWNER, 'state': 'DELIVERY_AND_RECEIPT_ACK_CONFIRMED_INSTALLED_COVERAGE_OPEN',
             'inboxArrivalObserved': True, 'humanResponseObserved': True,
             'fullInstalledMonitoringAccepted': False, 'sendAllowed': False}))

    need(clock == read('docs/production-readiness/active-work.json') and clock['allowance_seconds'] == 259200
         and all(row['end'] is not None and row['state'] != 'active' for row in clock['workers']))
    clock_script = payload('infra/scripts/project_active_clock.py')
    need(clock_script.read_bytes() == git('show', EVIDENCE + ':infra/scripts/project_active_clock.py'))
    calculated = strict_json(subprocess.check_output([sys.executable, str(clock_script),
        str(root / 'docs/production-readiness/active-work.json'), 'report'], cwd=root, stderr=subprocess.PIPE, timeout=30))
    need(all(calculated[key] == clock[key] for key in ('as_of', 'project_active_seconds',
        'remaining_seconds', 'worker_active_seconds', 'allowance_exceeded')))
    checkpoint = {'asOf': clock['as_of'], 'activeSeconds': clock['project_active_seconds'],
        'remainingSeconds': clock['remaining_seconds'], 'sharedAllowanceSeconds': 259200,
        'allRowsClosed': True, 'unattendedWaitsExcluded': True}
    need(same_json(current['clockCheckpoint'], checkpoint) and same_json(verdict['clockCheckpoint'], checkpoint)
         and summary['asOf'] == clock['as_of'] and summary['clockActiveSeconds'] == clock['project_active_seconds']
         and summary['documentedRemainingSeconds'] == clock['remaining_seconds'])
    for interval_id, start, end in (
        ('/root/round20-final-delivery-20261204', '2026-12-04T12:13:05Z', '2026-12-04T12:23:03Z'),
        ('cursor-round20-provider-monitor-consumer-20261204-0946', '2026-12-04T09:46:00Z', '2026-12-04T09:56:26Z')):
        rows = [row for row in clock['workers'] if row['interval_id'] == interval_id]
        need(len(rows) == 1 and rows[0]['start'] == start and rows[0]['end'] == end)
    prior_end = utc('2026-12-04T12:23:03Z')
    need(utc(clock['as_of']) > prior_end
         and any('round21' in row['interval_id'] and utc(row['start']) >= prior_end
                 and utc(row['start']) < utc(row['end']) <= utc(clock['as_of']) for row in clock['workers']))
    return {'contract': 'accesslobby.round21-current-continuation-verification.v1', 'passed': True,
        'source': source['head'], 'tree': source['tree'], 'main': source['main'],
        'qualifiedApplicationSource': BASE, 'applicationRuntimeUnchanged': True,
        'toolBundleQualified': current['toolBundleQualified'], 'qualifiedStages': sorted(qualifications),
        'qualification': qualifications, 'sourceAreas': 12, 'newStandaloneTools': 4,
        'ownerInboxAndReceiptAcknowledgementObserved': True, 'mailboxIndependentlyAccessed': False,
        'monitorSendAllowed': False, 'fullInstalledMonitoringAccepted': False,
        'clockActiveSeconds': clock['project_active_seconds'], 'remainingSeconds': clock['remaining_seconds'],
        'installationSelected': False, 'productionReady': False}
