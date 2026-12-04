"""Current Round22 source/web-artifact evidence; retained qualification is not installation."""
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

BASE = 'a90c5ebec0b5ccc17540ad8162526fe3093bbf61'
EVIDENCE = '8de68f9003fd9a71e85f72909d0e2688f3362914'
EVIDENCE_TREE = 'f1b1f2858ccd66239e579ccfa63ea0921fec4577'
APPLICATION = 'ebb70ac2826baac072d079d354ac571eeb3c90dd'
APPLICATION_TREE = '2b203863de042f50feb84f7e4276d10d2d38e8bc'
APPLICATION_EVIDENCE = '83db6cb82f00baf666ca834c583e672cde8195be'
TOOLS = 'd922c2cecd6d2fdc8c11b89b2c5d291f3d66510d'
TOOLS_TREE = '3372eff6fd33beebc83d6ec75903ddf1e023bd59'
CURRENT = 'docs/production-readiness/round22-continuation.json'
BATCH = 'docs/production-readiness/cursor-batch-13-bounded-diagnostics-2026-12-04.md'
OWNER = 'docs/qa/round21-2026-12-04/owner-inbox-observation.json'
RETURN = 'docs/qa/round20-2026-12-04/cursor-operator-return-0956.json'
QA = 'docs/qa/round22-2026-12-04/'
FIRST_HEAD = 'edb8e0dcd60a27126f8848d9bba66112bedd7770'
FIRST_TREE = '8de45d627584330b14eb2ffaa8b11b40a512a95c'
STYLE = 'apps/web/app/style.css'
SOURCE_FILES = {STYLE, 'infra/scripts/ui-browser-smoke.mjs', 'docs/consumer-onboarding.md',
                'docs/runbooks/reference-consumer-staging.md', 'docs/runbooks/recovery.md'}
ALLOWED = SOURCE_FILES | {'CURRENT-WORK.md', 'docs/production-readiness/round22-major-workflows.md'}
FALSE_FLAGS = ('operatorToolInstallationSelected', 'webInstallationSelected', 'actualProviderDiagnosticExecuted',
    'actualNativeArchiveInspected', 'actualConsumerDiagnosticExecuted', 'actualPrivateReceiptInspected',
    'actualProviderPrivacyAccepted', 'actualRecoveryAccepted', 'physicalDeviceAccepted',
    'coordinatorHostChanged', 'coordinatorMailSent', 'wordpressEstateChanged', 'engineCompatibilityAccepted',
    'iamImageSelected', 'stagingAccepted', 'operationsReady', 'productionReady', 'productionPromoted')


def need(value):
    if not value:
        raise ValueError('round22_continuation_refused')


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
        raise ValueError('round22_continuation_refused')
    return json.loads(raw, object_pairs_hook=unique, parse_float=finite, parse_constant=constant)


def same_json(left, right):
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
        need(str(path) == relative and not path.is_absolute() and '..' not in path.parts and '\\' not in relative)
        target = root / path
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
    def preserved(item, source=EVIDENCE):
        target = bound(item)
        need(target.read_bytes() == git('show', source + ':' + item['path']))
        return target

    cur = read(CURRENT)
    need(cur['contract'] == 'accesslobby.round22-continuation.v1' and cur['draft'] is False
         and cur['baselineEvidence'] == EVIDENCE and cur['baseSource'] == BASE
         and type(cur['sourceAreas']) is int and cur['sourceAreas'] == 12
         and type(cur['newRuntimeFixes']) is int and cur['newRuntimeFixes'] == 1
         and type(cur['newStandaloneTools']) is int and cur['newStandaloneTools'] == 0
         and cur['historicalRound21ReaderSource'] == EVIDENCE
         and cur['historicalRound21Tree'] == git_text('rev-parse', EVIDENCE + '^{tree}') == EVIDENCE_TREE
         and all(cur[key] is False for key in FALSE_FLAGS))
    source = cur['source']
    need(source['base'] == BASE and type(source['pr']) is int and source['pr'] == 130
         and all(isinstance(source[key], str) and re.fullmatch(r'[0-9a-f]{40}', source[key])
                 for key in ('head', 'tree', 'main'))
         and git_text('rev-parse', source['head'] + '^{tree}') == source['tree'])
    lineage = git_text('rev-list', '--reverse', BASE + '..' + source['head']).splitlines()
    need(len(lineage) >= 2 and lineage[0] == FIRST_HEAD and lineage[-1] == source['head'])
    for parent, child in zip([BASE, *lineage], lineage):
        need(git_text('show', '-s', '--format=%P', child).split() == [parent])
    need(git_text('show', '-s', '--format=%P', source['main']).split() == [BASE, source['head']]
         and git_text('rev-parse', source['main'] + '^{tree}') == source['tree'])
    # Freeze the first hosted failure, including its original archive, rather than replacing its provenance.
    failure_relative = QA + 'first-head-failure/failure-record.json'
    need(cur['firstHeadFailure']['path'] == failure_relative
         and cur['firstHeadFailure']['sha256'] == 'b4594861185082e434226742c7ed8d756aaac317fc056d4ae5220b1fcabb561b')
    failure_path = preserved(cur['firstHeadFailure'], source['head'])
    failure = strict_json(failure_path.read_bytes())
    need(failure['contract'] == 'accesslobby.round22-first-head-failure.v1'
         and failure['source'] == FIRST_HEAD and failure['tree'] == FIRST_TREE and failure['base'] == BASE
         and failure['syntheticCommit'] == '960dfd3b05683598f4a577317f3d0091799c53fc'
         and type(failure['ciRunId']) is int and failure['ciRunId'] == 47416001114
         and type(failure['verifyJobId']) is int and failure['verifyJobId'] == 145331751285
         and type(failure['uiArtifactId']) is int and failure['uiArtifactId'] == 15883947381
         and type(failure['uiGroupsPassed']) is int and failure['uiGroupsPassed'] == 14
         and type(failure['uiGroupsFailed']) is int and failure['uiGroupsFailed'] == 1
         and failure['observedFailedGroup'] == 'keyboard menus, 200% text resize, labels and narrow identity'
         and failure['observedFailedTheme'] == 'light/dark'
         and failure['observedFocused'] is True and failure['observedVisible'] is False
         and failure['observedContrast'] == 17.13038956829212 and failure['contrastThresholdPassed'] is True
         and same_json(failure['consoleErrors'], []) and len(failure['files']) == 16
         and all(failure[key] is False for key in ('visibilityFailureCauseEstablished', 'sourceCodeChangedByQualifier',
             'unchangedRetryRequested', 'headQualified', 'mainQualified', 'webPublishedArtifactQualified',
             'nativeArchiveQualificationClaimed', 'hostInstallationAccepted', 'productionReady', 'liveChanges')))
    failure_parent = PurePosixPath(failure_relative).parent
    for name, item in failure['files'].items():
        need(set(item) == {'bytes', 'sha256'})
        preserved({'path': str(failure_parent / name), **item}, source['head'])
    need(cur['firstHeadFailureArchive']['path'] == str(failure_parent / 'archives/ui-refinement.zip')
         and same_json({key: cur['firstHeadFailureArchive'][key] for key in ('bytes', 'sha256')},
                       failure['files']['archives/ui-refinement.zip']))
    archive = preserved(cur['firstHeadFailureArchive'], source['head']).read_bytes()
    report_bytes = payload(str(failure_parent / 'originals/ui-refinement-report.json')).read_bytes()
    need(hashlib.sha256(archive).hexdigest() == failure['originalArchiveSha256']
         and hashlib.sha256(report_bytes).hexdigest() == failure['originalReportSha256'])
    with zipfile.ZipFile(io.BytesIO(archive)) as original_zip:
        need(len(original_zip.infolist()) == 12 and len({item.filename for item in original_zip.infolist()}) == 12
             and original_zip.getinfo('report.json').file_size == len(report_bytes)
             and original_zip.read('report.json') == report_bytes)
    metadata = read(str(failure_parent / 'ui-artifact-metadata.json'))
    need(len(metadata['artifacts']) == 1)
    artifact = metadata['artifacts'][0]
    need(artifact['id'] == failure['uiArtifactId'] and artifact['name'] == 'accesslobby-ui-refinement'
         and artifact['size_in_bytes'] == len(archive) and artifact['expired'] is False
         and artifact['digest'] == 'sha256:' + failure['originalArchiveSha256']
         and artifact['workflow_run']['id'] == failure['ciRunId']
         and artifact['workflow_run']['head_sha'] == FIRST_HEAD)
    report = strict_json(report_bytes)
    log = read(str(failure_parent / 'failed-ui-log-receipt.json'))
    need(len(report['failures']) == 1 and report['failures'][0]['name'] == failure['observedFailedGroup']
         and same_json(report['consoleErrors'], []) and log['jobId'] == failure['verifyJobId']
         and log['source'] == FIRST_HEAD and log['actualUiSource'] == failure['syntheticCommit']
         and len(log['originalPassLines']) == len(set(log['originalPassLines'])) == 14
         and all(' PASS ' in line for line in log['originalPassLines'])
         and len(log['originalFailureLines']) == 1
         and report['failures'][0]['message'] in log['originalFailureLines'][0]
         and log['decodedLogBytes'] == failure['decodedLogReceipt']['bytes']
         and log['decodedLogSha256'] == failure['decodedLogReceipt']['sha256'])

    changed = set(git_text('diff', '--name-only', BASE, source['head']).splitlines())
    need(SOURCE_FILES <= changed and all(name in ALLOWED or name.startswith(QA) for name in changed))
    # One exact foreground correction; no other web runtime byte changes are admitted.
    before = git('show', BASE + ':' + STYLE)
    old_color = b'background: var(--text); color: #fff; font-weight: 700;'
    new_color = b'background: var(--text); color: var(--bg); font-weight: 700;'
    need(before.count(old_color) == 1 and git('show', source['head'] + ':' + STYLE) == before.replace(old_color, new_color))
    proof_path = bound(cur['sourceProof'])
    need(cur['sourceProof']['path'] == QA + 'source-change-scope.json'
         and proof_path.read_bytes() == git('show', source['head'] + ':' + cur['sourceProof']['path']))
    proof = strict_json(proof_path.read_bytes())
    need(proof['contract'] == 'accesslobby.round22-source-change-scope.v1' and proof['base'] == BASE
         and same_json(proof['runtimeFilesChanged'], [STYLE])
         and same_json(proof['testFilesChanged'], ['infra/scripts/ui-browser-smoke.mjs'])
         and type(proof['runtimeFixes']) is int and proof['runtimeFixes'] == 1
         and type(proof['newStandaloneTools']) is int and proof['newStandaloneTools'] == 0
         and same_json(proof['correctedOperationalTopics'],
             ['consumer_receipt_admission_setup', 'existing_native_producer_log_association'])
         and set(proof['sourceFilesSha256']) == SOURCE_FILES
         and set(proof['unchangedTrees']) == {'apps/api', 'infra/keycloak', 'infra/iam-gateway',
                                              'integrations/wordpress', 'examples/reference-consumer'}
         and set(proof['unchangedFilesSha256']) == {'package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', '.dockerignore'}
         and all(proof[key] is False for key in ('hostChanged', 'installationSelected', 'iamEngineChanged',
                                               'smtpSubmitted', 'productionReady')))
    for name, digest in proof['sourceFilesSha256'].items():
        need(hashlib.sha256(git('show', source['head'] + ':' + name)).hexdigest() == digest)
    for name, tree in proof['unchangedTrees'].items():
        need(git_text('rev-parse', BASE + ':' + name) == git_text('rev-parse', source['head'] + ':' + name) == tree)
    for name, digest in proof['unchangedFilesSha256'].items():
        need(git('show', BASE + ':' + name) == git('show', source['head'] + ':' + name)
             and hashlib.sha256(git('show', source['head'] + ':' + name)).hexdigest() == digest)
    need(git_text('rev-parse', BASE + ':infra/operations') == git_text('rev-parse', source['head'] + ':infra/operations'))
    map_path = bound(cur['workflowMap'])
    need(cur['workflowMap']['path'] == 'docs/production-readiness/round22-major-workflows.md'
         and map_path.read_bytes() == git('show', source['head'] + ':' + cur['workflowMap']['path']))

    historical = old('docs/production-readiness/round21-continuation.json')
    app = cur['retainedQualifiedApplication']
    need(app['source'] == APPLICATION and app['tree'] == APPLICATION_TREE
         and app['evidenceCommit'] == APPLICATION_EVIDENCE and app['retainedReleaseBytesUnchanged'] is True
         and 'runtimeFilesUnchanged' not in app
         and app['newApplicationImageQualificationClaimed'] is app['installationSelected'] is False
         and same_json(app['release'], historical['qualifiedApplication']['release']))
    preserved(app['release'], APPLICATION_EVIDENCE)
    tools = cur['retainedQualifiedTools']
    need(tools['source'] == TOOLS and tools['tree'] == TOOLS_TREE and tools['qualifiedMain'] == BASE
         and same_json(tools['inventory'], historical['toolInventory']))
    inventory = strict_json(preserved(tools['inventory']).read_bytes())
    need(inventory['source'] == TOOLS and inventory['tree'] == TOOLS_TREE
         and inventory['contract'] == 'accesslobby.round21-operator-tool-inventory.v1'
         and inventory['allFilesFromOneSource'] is True and len(inventory['files']) == 9
         and len({item['path'] for item in inventory['files']}) == 9)
    for item in inventory['files']:
        name = item['path']
        original = git('show', TOOLS + ':' + name)
        need(git('show', source['head'] + ':' + name) == git('show', BASE + ':' + name) == original
             and len(original) == item['bytes'] and hashlib.sha256(original).hexdigest() == item['sha256']
             and git_text('rev-parse', TOOLS + ':' + name) == item['gitBlobSha1']
             and git_text('ls-tree', TOOLS, '--', name).split()[0] == item['mode'])
    for key, path in (('currentExecutionBatch', BATCH), ('latestProtectedReturn', RETURN), ('ownerInboxObservation', OWNER)):
        need(cur[key]['path'] == path and same_json(cur[key], historical[key]))
        preserved(cur[key])
    monitor = cur['monitoring']
    need(same_json(monitor, historical['monitoring']))
    observation_path = bound(cur['publicObservation'])
    need(cur['publicObservation']['path'] == QA + 'public-ui-observation.json'
         and observation_path.read_bytes() == git('show', source['head'] + ':' + cur['publicObservation']['path']))
    observation = strict_json(observation_path.read_bytes())
    need(observation['contract'] == 'accesslobby.round22-public-ui-observation.v1'
         and observation['observedPublicHome'] is observation['keyboardSkipLinkFocusedAndVisible'] is True
         and observation['keyboardActivationFollowedByTabFocusInsideMain'] is True
         and observation['systemPrefersDark'] is False and observation['explicitThemeAttribute'] is None
         and observation['skipLinkForegroundObserved'] == 'rgb(255, 255, 255)'
         and observation['skipLinkBackgroundObserved'] == 'rgb(16, 28, 53)'
         and all(observation[key] is False for key in ('signedInLocalWebSessionObserved', 'authenticationAttempted',
             'accountOrIamCredentialRequested', 'installedArtifactSourceObserved', 'privateHostRouteEstablished',
             'hostChanged', 'accountPrivateJourneysAccepted', 'physicalMobileAccepted', 'productionReady')))

    # A dated public API version observation is separate from the unversioned web keyboard observation.
    public = cur['publicBaseline']
    public_reader = bound(public['verifier'])
    public_proof = bound(public['qualification'])
    public_manifest = bound(public['manifest'])
    need(public_reader.parent == public_proof.parent == public_manifest.parent
         and public_reader.parent == root / QA / 'public-preflight'
         and public_reader.name == 'verify_public_preflight.py' and public_proof.name == 'verification.json'
         and public_manifest.name == 'packet-files.json')
    public_files = strict_json(public_manifest.read_bytes())
    need(public_reader.name in public_files and public_proof.name in public_files)
    for name, item in public_files.items():
        need(set(item) == {'bytes', 'sha256'})
        bound({'path': str(PurePosixPath(public['manifest']['path']).parent / name), **item})
    public_result = runpy.run_path(str(public_reader))['verify'](root, public_manifest.parent)
    need(same_json(public_result, strict_json(public_proof.read_bytes()))
         and public_result['contract'] == 'accesslobby.round22-public-preflight-verification.v1'
         and public_result['passed'] is True and public_result['toolSource'] == BASE
         and type(public_result['attempt']) is int and public_result['attempt'] == 1
         and type(public_result['runId']) is int and public_result['runId'] == 47416232669
         and type(public_result['jobId']) is int and public_result['jobId'] == 145332578706
         and type(public_result['artifactId']) is int and public_result['artifactId'] == 15884446692
         and public_result['observedApiSource'] == '8f63578deb485a9457522f2b8ff0d4b89bb2c588'
         and type(public_result['checksPassed']) is int and public_result['checksPassed'] == 11
         and all(public_result[key] is False for key in ('expectedSourcePinned', 'publicSourceAttested',
             'webSourceAttested', 'privateRuntimeInventoryRead', 'iamEngineVersionRead',
             'humanAuthenticationRun', 'consumerChecked', 'consumerHealthChecked', 'authPagesChecked', 'pwaChecked',
             'installedCandidateAccepted', 'imageAttested', 'privateRuntimeAccepted', 'mailAction', 'providerAction',
             'mailOrProviderAction', 'historicalDenialRecordsModified', 'productionReady')))

    qualifications = {}
    for phase, flag in (('head', 'headQualified'), ('main', 'actualMainQualified')):
        need(cur[flag] is True)
        reader = bound(cur[phase + 'Verifier'])
        saved = bound(cur[phase + 'Qualification'])
        manifest_path = bound(cur[phase + 'PacketManifest'])
        need(reader.parent == saved.parent == manifest_path.parent
             and reader.parent == root / QA / phase)
        manifest = strict_json(manifest_path.read_bytes())
        need(manifest['contract'] == 'accesslobby.round22-source-packet.v1'
             and manifest['phase'] == phase and manifest['source'] == source['head' if phase == 'head' else 'main']
             and manifest['tree'] == source['tree'] and manifest['base'] == BASE
             and manifest['reader']['entryPoint'] == 'verify(repository,evidence)'
             and manifest['reader']['path'] == reader.name
             and manifest['reader']['sha256'] == cur[phase + 'Verifier']['sha256']
             and manifest['proof']['path'] == saved.name
             and manifest['proof']['sha256'] == cur[phase + 'Qualification']['sha256'])
        need(reader.name in manifest['files'] and saved.name in manifest['files'])
        for name, item in manifest['files'].items():
            need(set(item) == {'bytes', 'sha256'})
            bound({'path': str(PurePosixPath(cur[phase + 'PacketManifest']['path']).parent / name), **item})
        result = runpy.run_path(str(reader))['verify'](root, manifest_path.parent)
        need(same_json(result, strict_json(saved.read_bytes()))
             and result['contract'] == 'accesslobby.round22-source-qualification.v1'
             and result['passed'] is True and result['phase'] == phase
             and result['source'] == source['head' if phase == 'head' else 'main']
             and result['tree'] == source['tree'] and result['base'] == BASE
             and type(result['applicableJobsPassed']) is int and result['applicableJobsPassed'] == 5
             and type(result['sourceUiBrowserGroupsPassed']) is int and result['sourceUiBrowserGroupsPassed'] == 15
             and result['sourceUiArchiveOriginalVerified'] is result['onlyWebRuntimeStyleChanged'] is True
             and result['unchangedToolAndEngineBytesVerified'] is True
             and result['boundedFocusedViewportPollingSourceVerified'] is result['originalFirstHeadFailurePreserved'] is True
             and type(result['focusedViewportPollingTimeoutMs']) is int and result['focusedViewportPollingTimeoutMs'] == 5000
             and result['originalFirstHeadVisibilityCauseEstablished'] is False
             and result['headQualified'] is (phase == 'head') and result['mainQualified'] is (phase == 'main')
             and result['styleCssSha256'] == proof['sourceFilesSha256'][STYLE]
             and result['uiScriptSha256'] == proof['sourceFilesSha256']['infra/scripts/ui-browser-smoke.mjs']
             and all(result[key] is False for key in ('toolBundleRequalified', 'newNativeArchiveQualificationClaimed',
                 'webPublishedArtifactQualified', 'wordpressFreshlyQualified', 'privateOperatorSixFreshlyQualified',
                 'hostInstallationAccepted', 'liveApi8fCompatibilityAccepted', 'mixedDeploymentCompatibilityAccepted',
                 'operatorToolInstallationSelected', 'applicationReleaseSelected', 'iamImageSelected',
                 'physicalDeviceAccepted', 'databaseRestored', 'productionReady', 'liveChanges')))
        qualifications[phase] = result
    # Published proof has its own reader and web-only scope; source CI does not establish publication.
    need(cur['webPublicationQualified'] is True)
    published_reader = bound(cur['publishedVerifier'])
    published_proof = bound(cur['publishedQualification'])
    published_manifest = bound(cur['publishedManifest'])
    need(published_reader.parent == published_proof.parent == published_manifest.parent
         and published_reader.parent == root / QA / 'published')
    manifest = strict_json(published_manifest.read_bytes())
    need(manifest['contract'] == 'accesslobby.round22-web-publication-packet.v1'
         and manifest['status'] == 'WEB_ARTIFACT_QUALIFIED_INSTALLATION_UNSELECTED'
         and manifest['source'] == source['main'] and manifest['tree'] == source['tree'] and manifest['base'] == BASE
         and manifest['reader']['entryPoint'] == 'verify(repository,evidence)'
         and manifest['reader']['path'] == published_reader.name
         and manifest['reader']['sha256'] == cur['publishedVerifier']['sha256']
         and manifest['proof']['path'] == published_proof.name
         and manifest['proof']['sha256'] == cur['publishedQualification']['sha256']
         and published_reader.name in manifest['files'] and published_proof.name in manifest['files'])
    for name, item in manifest['files'].items():
        need(set(item) == {'bytes', 'sha256'})
        bound({'path': str(PurePosixPath(cur['publishedManifest']['path']).parent / name), **item})
    publication = runpy.run_path(str(published_reader))['verify'](root, published_manifest.parent)
    need(same_json(publication, strict_json(published_proof.read_bytes()))
         and publication['contract'] == 'accesslobby.round22-web-publication-qualification.v1'
         and publication['status'] == 'WEB_ARTIFACT_QUALIFIED_INSTALLATION_UNSELECTED'
         and publication['passed'] is True and publication['source'] == source['main']
         and publication['tree'] == source['tree'] and publication['base'] == BASE
         and all(publication[key] is True for key in ('mainSourceQualified', 'webArtifactQualified',
             'sourceAndWebArtifactQualified', 'allFiveAuditRecordsAndGraphsVerified',
             'freshDatabaseAtLocalAndPublishedAuditCompletion', 'sevenInspectionControlsVerified', 'inspectionOwnedCleanupPassed'))
         and type(publication['originalPublicationContextArchivesVerified']) is int
         and publication['originalPublicationContextArchivesVerified'] == 4
         and isinstance(publication['newWebPublishedReference'], str)
         and re.fullmatch(r'ghcr\.io/wb-devworld/accesslobby-web@sha256:[0-9a-f]{64}', publication['newWebPublishedReference'])
         and publication['newWebPublishedReference'] == manifest['newWebPublishedReference']
         and all(publication[key] is False for key in ('newIamEngineBuildQualified', 'newNativeArchivesQualified',
             'otherNewApplicationImagesSelected', 'applicationReleaseSelected', 'mixedDeploymentCompatibilityAccepted',
             'liveApi8fCompatibilityAccepted', 'operatorToolInstallationSelected', 'iamImageSelected',
             'hostInstallationAccepted', 'databaseRestored', 'productionReady', 'liveChanges')))

    disposition = tasks['current_disposition']
    summary = cur['summary']
    need(same_json(summary, disposition['latest_round22_source']) and same_json(summary, verdict['latestRound22Source'])
         and disposition['effective_current_readiness_record'] == verdict['effectiveCurrentReadinessRecord'] == CURRENT
         and disposition['effective_current_execution_batch'] == verdict['effectiveCurrentExecutionBatch'] == BATCH
         and disposition['effective_current_operator_return'] == verdict['effectiveCurrentOperatorReturn'] == RETURN
         and same_json(monitor, disposition['monitoring_current']) and same_json(monitor, verdict['monitoringCurrent']))
    pending = {'approvedMonitoringDeliveryAndReceiptAcknowledgement': False,
        'fullInstalledMonitoringCoverage': True, 'selectedHostInstallation': True,
        'installedAffectedUserJourneys': True, 'humanMfaAndIndependentRecovery': True,
        'providerPrivacyAndTrustedCaptures': True, 'correspondingStoresRestoreLoginAndRollback': True,
        'installedAndroidAndIos': True}
    need(same_json(verdict['currentNotYetAccepted'], pending)
         and same_json(disposition['current_not_yet_accepted'], pending)
         and summary['sourceHead'] == source['head'] and summary['sourceTree'] == source['tree']
         and summary['sourceMain'] == source['main'] and summary['pr'] == source['pr']
         and summary['qualifiedApplicationSource'] == APPLICATION and summary['qualifiedToolsSource'] == TOOLS
         and summary['status'] == 'WEB_ARTIFACT_QUALIFIED_INSTALLATION_UNSELECTED'
         and type(summary['sourceAreas']) is int and summary['sourceAreas'] == 12
         and type(summary['newRuntimeFixes']) is int and summary['newRuntimeFixes'] == 1
         and type(summary['newStandaloneTools']) is int and summary['newStandaloneTools'] == 0
         and summary['monitoringSmtpAccepted'] is summary['monitoringInboxArrivalObserved'] is summary['monitoringHumanResponseObserved'] is True
         and summary['monitoringResendAllowed'] is False and summary['currentExecutionBatch'] == BATCH)
    for key in ('headQualified', 'actualMainQualified', 'webPublicationQualified', 'webInstallationSelected', 'operationsReady', 'productionReady'):
        need(summary[key] is cur[key])
    definitions = ('id', 'title', 'required_action', 'acceptance', 'lead_lane', 'owner', 'dependency')
    original = old('docs/production-readiness/task-ledger.json')['tasks']
    need(len(tasks['tasks']) == len({task['id'] for task in tasks['tasks']}) == len(original) == 60
         and same_json({task['id']: {key: task[key] for key in definitions} for task in tasks['tasks']},
                       {task['id']: {key: task[key] for key in definitions} for task in original}))
    monitoring_task = next(task for task in tasks['tasks'] if task['id'] == 'R5.08')
    original_monitoring_task = next(task for task in original if task['id'] == 'R5.08')
    need(monitoring_task['state'] == 'BLOCKED' and monitoring_task['evidence_ref'] == OWNER
         and monitoring_task['latest_environment_evidence'] == OWNER
         and same_json(monitoring_task['latest_round21_environment'], original_monitoring_task['latest_round21_environment']))

    need(same_json(clock, read('docs/production-readiness/active-work.json')) and clock['allowance_seconds'] == 259200
         and len({row['interval_id'] for row in clock['workers']}) == len(clock['workers'])
         and all(row['end'] is not None and row['state'] != 'active' for row in clock['workers']))
    clock_script = payload('infra/scripts/project_active_clock.py')
    need(clock_script.read_bytes() == git('show', EVIDENCE + ':infra/scripts/project_active_clock.py'))
    calculated = strict_json(subprocess.check_output([sys.executable, str(clock_script),
        str(root / 'docs/production-readiness/active-work.json'), 'report'], cwd=root, stderr=subprocess.PIPE, timeout=30))
    need(all(same_json(calculated[key], clock[key]) for key in ('as_of', 'project_active_seconds',
        'remaining_seconds', 'worker_active_seconds', 'allowance_exceeded')))
    checkpoint = {'asOf': clock['as_of'], 'activeSeconds': clock['project_active_seconds'],
        'remainingSeconds': clock['remaining_seconds'], 'sharedAllowanceSeconds': 259200,
        'allRowsClosed': True, 'unattendedWaitsExcluded': True}
    need(same_json(cur['clockCheckpoint'], checkpoint) and same_json(verdict['clockCheckpoint'], checkpoint)
         and summary['asOf'] == clock['as_of'] and summary['clockActiveSeconds'] == clock['project_active_seconds']
         and summary['documentedRemainingSeconds'] == clock['remaining_seconds'])
    imported = (
        ('/root/round21-final-delivery-20261204-01', '2026-12-04T14:56:37Z', '2026-12-04T15:09:24Z'),
        ('/root/round20_experience-round21-final-main-current-review-20261204', '2026-12-04T14:57:05Z', '2026-12-04T14:57:41Z'),
        ('/root/round21-evidence-issue-governance-20261204', '2026-12-04T15:05:00Z', '2026-12-04T15:07:04Z'))
    for interval_id, start, end in imported:
        rows = [row for row in clock['workers'] if row['interval_id'] == interval_id]
        need(len(rows) == 1 and rows[0]['start'] == start and rows[0]['end'] == end)
    original_rows = old('docs/production-readiness/active-work.json')['workers']
    need(all(sum(same_json(row, previous) for row in clock['workers']) == 1 for previous in original_rows))
    added = [row for row in clock['workers'] if row['interval_id'] not in {item['interval_id'] for item in original_rows}]
    idle_start, idle_end = utc('2026-12-04T15:09:24Z'), utc('2026-12-04T19:48:46Z')
    need(all(row['interval_id'] in {item[0] for item in imported} or utc(row['start']) >= idle_end for row in added))
    need(all(utc(row['start']) <= utc(row['end']) <= utc(clock['as_of'])
             and not (utc(row['start']) < idle_end and utc(row['end']) > idle_start) for row in added)
         and any('round22' in row['interval_id'] and idle_end <= utc(row['start']) < utc(row['end']) for row in added))
    return {'contract': 'accesslobby.round22-current-continuation-verification.v1', 'passed': True,
        'source': source['head'], 'tree': source['tree'], 'main': source['main'],
        'qualifiedApplicationSource': APPLICATION, 'retainedApplicationReleaseBytesUnchanged': True,
        'qualifiedToolsSource': TOOLS, 'retainedToolInventoryUnchanged': True,
        'sourceAreas': 12, 'newRuntimeFixes': 1, 'newStandaloneTools': 0,
        'qualifiedStages': sorted(qualifications), 'qualification': qualifications,
        'webArtifactQualified': True, 'publicObservationInstalledSourceEstablished': False,
        'publicApiObservedSource': public_result['observedApiSource'], 'publicChecksPassed': 11,
        'ownerInboxAndReceiptAcknowledgementObserved': True, 'mailboxIndependentlyAccessed': False,
        'monitorSendAllowed': False, 'fullInstalledMonitoringAccepted': False,
        'clockActiveSeconds': clock['project_active_seconds'], 'remainingSeconds': clock['remaining_seconds'],
        'installationSelected': False, 'productionReady': False}
