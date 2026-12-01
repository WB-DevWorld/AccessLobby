#!/usr/bin/env python3
"""Strict offline Round14 report-body reader; never runs a producer or its helpers.

Usage: --selected-source SHA --report-kind KIND --report-path FILE --source-checkout DIR
Kinds: experience, account, registry, postgres-backup, deployment-inspection, operator-console.
Archive/API digest, run identity and origin must be verified separately. A selected
Git object and matching local helper bytes do not attest which code ran remotely.
"""
import argparse
import ast
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import stat
import subprocess
import sys

ROLES = ('api', 'web', 'iam', 'iam-gateway', 'reference-consumer')
SCRIPTS = {
    'experience': 'infra/scripts/round14-experience-browser.mjs',
    'account': 'infra/scripts/round14-account-browser-smoke.mjs',
    'registry': 'infra/scripts/round14-registry-ui.mjs',
    'postgres-backup': 'infra/operations/ci_postgres_backup.py',
    'deployment-inspection': 'infra/operations/ci_deployment_inspection.py',
    'operator-console': 'infra/scripts/operator-console-smoke.mjs',
}
OPERATOR_HELPERS = tuple('infra/scripts/' + name + '.mjs' for name in (
    'operator-console-worker-smoke', 'operator-round4-smoke', 'operator-round5-smoke',
    'operator-round5-receipts-smoke', 'application-grants-smoke', 'organization-journeys-smoke',
    'round14-org-workspace-smoke', 'production-authorization-smoke', 'production-capacity-smoke',
    'round14-operator-investigation-smoke', 'fixture-process-cleanup'))
ARTIFACTS = {
    'experience': ('accesslobby-round14-experience', 'round14-experience'),
    'account': ('accesslobby-round14-account', 'round14-account'),
    'registry': ('accesslobby-round14-registry', 'round14-registry'),
    'postgres-backup': ('accesslobby-operations-postgresql', 'operations'),
    'deployment-inspection': ('accesslobby-round14-deployment-inspection', 'deployment-inspection'),
    'operator-console': ('accesslobby-operator-console', 'operator-console'),
}
ACCOUNT = [
    'expired account resumes exact history through real local Code+PKCE without JavaScript',
    'native app search and browser filter preserve their query across25-row pages',
    'native keyboard confirmation ends one record and returns to first matching page without replay',
    'expired pagination returns to current matching sessions instead of retrying a stale anchor',
    'filtered empty state and hostile continuation have precise safe outcomes',
]
REGISTRY = [
    'signed-out owner pages do not assert owned applications',
    'portfolio native search/filter/pagination is bounded and never falls back to legacy',
    'owner progress reaches the existing deliberate DNS action',
    'owner progress distinguishes current review, changed authority, queue and unavailable snapshots',
    'registered detail links to existing grant form and native POST works with scripts disabled',
    'new owner views remain usable at mobile widths without hydration errors',
]
EXPERIENCE = ['three responsive operator placements share one render-local access request']
for width in (390, 768, 1366):
    EXPERIENCE.append(f'operator can discover and keyboard-open the console at {width}px')
    EXPERIENCE.extend(f'{state} access cannot obtain an operator navigation link at {width}px'
                      for state in ('ordinary', 'revoked', 'unavailable'))
EXPERIENCE.extend([
    'existing step-up remedy remains discoverable from the mobile menu',
    'a delayed navigation hint does not hide the account content',
    'a visible old navigation link cannot preserve revoked console access',
])
EXPERIENCE.extend(f'blocked preference {fault} preserves {surface} controls and current theme'
                  for fault in ('getter', 'writer') for surface in ('public', 'account'))
EXPERIENCE.extend(f'denied preference writes retain {selected} over stale {stored} storage on {surface} client navigation'
                  for stored, selected in (('light', 'dark'), ('dark', 'system')) for surface in ('public', 'account'))
EXPERIENCE.append('without JavaScript the ordinary public sign-in entry remains a native link')
NEGATIVES = ('durableDriftRefused', 'runtimeIdentityDriftRefused', 'wrongPlatformManifestRefused',
             'wrongRolePublicationRefused', 'preservedScopeRemainsUnqualified')
SHA = re.compile(r'[0-9a-f]{40}\Z')
DIGEST = re.compile(r'sha256:[0-9a-f]{64}\Z')


def need(value, why):
    if not value:
        raise ValueError('major_workflows_read_refused: ' + why)


def keys(value, expected):
    need(type(value) is dict and set(value) == set(expected), 'exact report fields')


def equal(left, right, why):
    need(type(left) is type(right) and left == right, why)


def flags(value, true=(), false=()):
    need(all(value.get(key) is True for key in true), 'required true controls')
    need(all(value.get(key) is False for key in false), 'unqualified scope boundaries')


def integer(value, low, high):
    need(type(value) is int and low <= value <= high, 'integer bounds')


def when(value):
    need(type(value) is str and re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z', value), 'UTC timestamp')
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    need(parsed.tzinfo == timezone.utc, 'UTC timezone')
    return parsed


def parse(raw):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            need(key not in result, 'duplicate JSON member')
            result[key] = value
        return result
    return json.loads(raw, object_pairs_hook=unique,
                      parse_constant=lambda _: (_ for _ in ()).throw(ValueError('nonfinite JSON')))


def checks(report, expected, account=False):
    values = report['checks']
    need(type(values) is list and len(values) == len(expected), 'exact check count')
    for row, name in zip(values, expected):
        keys(row, ('name', 'result' if account else 'passed'))
        equal(row['name'], name, 'exact ordered check identity')
        if account:
            equal(row['result'], 'PASS', 'account check outcome')
        else:
            need(row['passed'] is True, 'check outcome')


def report_semantics(kind, report, source, tree, context=None):
    need(type(report) is dict, 'report object')
    result = {'checkCount': None, 'ownedCleanupReported': False,
              'reportSourceClaimMatched': False, 'rawRecoveryReceiptsPresent': False}
    if kind == 'experience':
        keys(report, ('contract', 'passed', 'checks', 'pageErrors', 'scope', 'sourceCodeExecutedFrom',
                      'liveChanges', 'physicalDeviceAccepted', 'productionAccepted'))
        equal(report['contract'], 'accesslobby.round14-experience-browser.v1', 'experience contract')
        equal(report['scope'], 'compiled production UI with loopback-only synthetic identity API', 'synthetic experience scope')
        flags(report, ('passed',), ('liveChanges', 'physicalDeviceAccepted', 'productionAccepted'))
        equal(report['pageErrors'], [], 'no browser errors')
        path = report['sourceCodeExecutedFrom']
        need(type(path) is str and len(path) <= 4096 and Path(path).is_absolute() and
             Path(path).parts[-2:] == ('apps', 'web') and '..' not in Path(path).parts and
             not re.search(r'[\x00-\x1f\x7f]', path), 'declared web source path')
        checks(report, EXPERIENCE)
        result.update(checkCount=25, runtimeErrorsReported=True, nativeIamAccepted=False, actualApiAccepted=False)
    elif kind == 'account':
        keys(report, ('contract', 'productionNextRuntime', 'syntheticLoopbackIssuer', 'syntheticApi',
                      'nativeIamQualified', 'actualApiQualified', 'liveChanges', 'startedAt', 'checks',
                      'passed', 'ownedCleanupPassed', 'finishedAt', 'runtimeErrors',
                      'confirmedSubmissionInput', 'confirmedPointerSubmissionQualified'))
        equal(report['contract'], 'accesslobby.round14-account-browser.v1', 'account contract')
        flags(report, ('passed', 'productionNextRuntime', 'syntheticLoopbackIssuer', 'syntheticApi', 'ownedCleanupPassed'),
              ('nativeIamQualified', 'actualApiQualified', 'liveChanges', 'confirmedPointerSubmissionQualified'))
        equal(report['confirmedSubmissionInput'], 'native-keyboard', 'account confirmation input scope')
        equal(report['runtimeErrors'], 0, 'zero typed runtime errors')
        need(when(report['startedAt']) <= when(report['finishedAt']), 'account time order')
        checks(report, ACCOUNT, account=True)
        result.update(checkCount=5, ownedCleanupReported=True, runtimeErrorsReported=True,
                      nativeIamAccepted=False, actualApiAccepted=False, confirmedSubmissionInput='native-keyboard',
                      confirmedPointerSubmissionQualified=False)
    elif kind == 'registry':
        keys(report, ('contract', 'passed', 'checks', 'scope', 'liveChanges'))
        equal(report['contract'], 'accesslobby.round14-registry-ui.v1', 'registry contract')
        equal(report['scope'], 'production Next presentation and native POST with synthetic loopback API; no live IAM/host evidence', 'synthetic registry scope')
        flags(report, ('passed',), ('liveChanges',))
        checks(report, REGISTRY)
        result.update(checkCount=6, runtimeErrorsReported=False, nativeIamAccepted=False, actualApiAccepted=False)
    elif kind == 'postgres-backup':
        expected = {'contract': 'accesslobby.operations-ci.v1', 'status': 'pass', 'serverVersionNum': 170011,
                    'actualCustomDumps': 2, 'decryptedAndRestored': 2, 'identityMigrationCount': 15,
                    'authenticatedRecoveryExtractions': 2, 'readerDoesNotRestoreDatabases': True,
                    'identityLinkCount': 1, 'iamStorageFixtureEventCount': 1,
                    'genuineIamLoginPerformed': False, 'remoteService': 'isolated TLS SigV4 fixture'}
        keys(report, expected)
        for key, value in expected.items():
            equal(report[key], value, 'exact PostgreSQL17.11 CI proof identity/count/scope')
        result.update(actualCustomDumps=2, authenticatedRecoveryExtractions=2, originalIsolatedDatabaseRestores=2,
                      migrationCount=15, serverVersionNum=170011, nativeIamAccepted=False,
                      actualOffhostAccepted=False, producerCleanupBeforePassVerified=True,
                      producerAuthenticatedExtractionBeforeRestoreVerified=True)
    elif kind == 'deployment-inspection':
        keys(report, ('contract', 'passed', 'source', 'tree', 'startedAt', 'scope', 'positiveComparisonPassed',
                      *NEGATIVES, 'configBytesReadBack', 'applicationProgramBehaviorVerified',
                      'durableStateReadbackAccepted', 'hostRolloutAccepted', 'liveChanges', 'productionReady',
                      'cleanup', 'positive', 'completedAt'))
        equal(report['contract'], 'accesslobby.deployment-inspection-ci.v1', 'deployment CI contract')
        equal(report['scope'], 'five owned inert published-image containers in GitHub-hosted CI only', 'inert CI scope')
        equal(report['source'], source, 'deployment selected source')
        equal(report['tree'], tree, 'deployment selected tree')
        flags(report, ('passed', 'positiveComparisonPassed', *NEGATIVES),
              ('configBytesReadBack', 'applicationProgramBehaviorVerified', 'durableStateReadbackAccepted',
               'hostRolloutAccepted', 'liveChanges', 'productionReady'))
        start, end = when(report['startedAt']), when(report['completedAt'])
        need(start <= end, 'deployment time order')
        cleanup = report['cleanup']
        keys(cleanup, ('passed', 'containersRemoved', 'newImageReferencesRemoved', 'privateInputsRemoved', 'privateInputsCleanupFailed'))
        flags(cleanup, ('passed', 'privateInputsRemoved'), ('privateInputsCleanupFailed',))
        equal(cleanup['containersRemoved'], 5, 'all five owned containers removed')
        integer(cleanup['newImageReferencesRemoved'], 0, 5)
        positive = report['positive']
        keys(positive, ('contract', 'observedAt', 'passed', 'readOnly', 'candidateSource', 'candidateTree',
                        'components', 'observationsAtomic', 'configBytesReadBack', 'durableProvenance',
                        'durableStateReadbackAccepted', 'releaseProvenanceIndependentlyVerified',
                        'sourceSelectionMade', 'deploymentAccepted', 'hostRolloutAccepted', 'liveChanges',
                        'productionReady', 'failures'))
        equal(positive['contract'], 'accesslobby.deployment-inspection.v1', 'positive comparison contract')
        equal(positive['candidateSource'], source, 'positive source')
        equal(positive['candidateTree'], tree, 'positive tree')
        equal(positive['durableProvenance'], 'operator-supplied-private-file', 'supplied durable provenance')
        flags(positive, ('passed', 'readOnly'), ('observationsAtomic', 'configBytesReadBack',
              'durableStateReadbackAccepted', 'releaseProvenanceIndependentlyVerified', 'sourceSelectionMade',
              'deploymentAccepted', 'hostRolloutAccepted', 'liveChanges', 'productionReady'))
        equal(positive['failures'], [], 'positive failures empty')
        need(start <= when(positive['observedAt']) <= end, 'positive observation time')
        components = positive['components']
        need(type(components) is list and len(components) == 5, 'five component observations')
        for row, role in zip(components, ROLES):
            keys(row, ('role', 'selection', 'expectedReference', 'observedReference', 'observedImageId',
                       'observedSource', 'imageIdModel', 'qualifiedManifestConfigBindingSupplied',
                       'configDigestObservedAsImageId', 'platformDigestObservedAsImageId',
                       'candidateRuntimeIdentityMatched', 'preservedPinMatched', 'preservedRegistryDigestPinned',
                       'preservedRuntimeIdentityVerified', 'passed', 'failures'))
            equal(row['role'], role, 'ordered unique role identities')
            equal(row['selection'], 'candidate', 'positive selection')
            need(type(row['expectedReference']) is str and re.fullmatch(
                r'ghcr\.io/wb-devworld/accesslobby-' + role + r'@sha256:[0-9a-f]{64}', row['expectedReference']), 'role-bound immutable reference')
            equal(row['observedReference'], row['expectedReference'], 'observed immutable reference')
            need(type(row['observedImageId']) is str and DIGEST.fullmatch(row['observedImageId']), 'runtime image digest')
            equal(row['observedSource'], source if role in ('api', 'web') else None, 'runtime source projection')
            need(row['imageIdModel'] in ('classic-config-digest', 'containerd-manifest-digest'), 'Docker image identity model')
            equal(row['configDigestObservedAsImageId'], row['imageIdModel'] == 'classic-config-digest', 'config identity model flag')
            equal(row['platformDigestObservedAsImageId'], row['imageIdModel'] == 'containerd-manifest-digest', 'platform identity model flag')
            flags(row, ('passed', 'qualifiedManifestConfigBindingSupplied', 'candidateRuntimeIdentityMatched'),
                  ('preservedPinMatched', 'preservedRegistryDigestPinned', 'preservedRuntimeIdentityVerified'))
            equal(row['failures'], [], 'component failures empty')
        result.update(checkCount=6, negativeControlCount=5, componentCount=5, ownedCleanupReported=True,
                      reportSourceClaimMatched=True, applicationProgramBehaviorAccepted=False,
                      durableStateReadbackAccepted=False, publishedImageProvenanceIndependentlyVerified=False)
    elif kind == 'operator-console':
        result.update(operator_semantics(report, source, context))
    else:
        raise ValueError('unsupported report kind')
    return result


def not_run(value, names=('liveIam', 'staging', 'production')):
    for name in names:
        equal(value[name], 'NOT RUN', 'unrun external scope')


def fixed_summary(value, fields, zeros=(), true=(), false=(), strings=None):
    keys(value, fields)
    flags(value, true, false)
    for name in zeros:
        equal(value[name], 0, 'zero mutation/error/cache count')
    for name, expected in (strings or {}).items():
        equal(value[name], expected, 'fixed summary identity/scope')


def operator_semantics(report, source, context):
    need(type(context) is dict and len(context.get('operatorChecks', [])) == 87, 'selected87-group operator source context')
    summaries = ('workerSummary', 'roundFourSummary', 'roundFiveSummary', 'grantsSummary',
                 'organizationJourneysSummary', 'productionAuthorizationSummary', 'capacitySummary', 'investigationSummary')
    keys(report, ('source', 'dirtyWorktree', 'observedAt', 'scope', 'liveIam', 'staging', 'production', 'result', 'checks', *summaries))
    equal(report['source'], source, 'operator selected source')
    need(report['dirtyWorktree'] is False, 'clean operator source checkout')
    when(report['observedAt']); not_run(report)
    equal(report['scope'], 'synthetic OIDC issuer; real isolated PostgreSQL, compiled API and production Next browser', 'operator runtime scope')
    equal(report['result'], 'PASS', 'operator outcome')
    values = report['checks']
    need(type(values) is list and len(values) == 87, 'exact87 operator checks')
    for row in values:
        keys(row, ('name', 'result')); equal(row['result'], 'PASS', 'operator check outcome')
        need(type(row['name']) is str, 'operator check name')
    equal(set(row['name'] for row in values), set(context['operatorChecks']), 'complete unique operator identities')
    org = report['organizationJourneysSummary']
    fixed_summary(org, ('scope', 'nativeWithoutJavaScript', 'organizationWorkspace', 'organizations', 'currentSessionFence',
        'appEntryIndependence', 'browserRuntimeErrors', 'liveIam', 'staging', 'production'), ('browserRuntimeErrors',),
        ('nativeWithoutJavaScript',), strings={'scope': 'isolated PostgreSQL, Nest, production Next and Chromium; synthetic local authentication',
        **dict.fromkeys(('organizations', 'currentSessionFence', 'appEntryIndependence'), 'PASS')})
    not_run(org)
    workspace = org['organizationWorkspace']
    controls = ('boundedMemberPages', 'nativeFilters', 'invitationHistory', 'deliberateReplacement', 'managerAndRecipientBoundaries')
    scope = 'owned loopback PostgreSQL/Nest/production Next/Chromium; synthetic local authentication'
    fixed_summary(workspace, ('scope', *controls, 'nativeWithoutJavaScript', 'browserRuntimeErrors', 'strictWorkspaceDtoContracts',
        'liveIam', 'staging', 'production'), ('browserRuntimeErrors',), ('nativeWithoutJavaScript', 'strictWorkspaceDtoContracts'),
        strings={'scope': scope, **dict.fromkeys(controls, 'PASS')}); not_run(workspace)
    investigation = report['investigationSummary']
    controls = ('typedRecordNavigation', 'unknownTargetsInert', 'typedCsvScope', 'acknowledgedQueueFilters',
                'nativeQueuePaginationAndReset', 'currentReadAuthority')
    fixed_summary(investigation, ('scope', *controls, 'nativeWithoutJavaScript', 'browserMutations', 'browserRuntimeErrors',
        'workerExecutionVerified', 'liveIam', 'staging', 'production'), ('browserMutations', 'browserRuntimeErrors'),
        ('nativeWithoutJavaScript',), ('workerExecutionVerified',), {'scope': scope, **dict.fromkeys(controls, 'PASS')})
    not_run(investigation)
    round4, round5 = report['roundFourSummary'], report['roundFiveSummary']
    for value, controls, extra in (
        (round4, ('recordedSessionEnd', 'freshRetryPreserved', 'admissionGatedCards', 'nativeCsvDownload', 'activeWorker', 'personalHistory'), ()),
        (round5, ('directoryFilters', 'readiness', 'personRelationships', 'invitationLinks', 'ownApplicationAccess',
                  'operatorDirectory', 'rosterFilters', 'ownerGrantCsv', 'ownerGrantCsvTruncation'), ('receipts',))):
        fixed_summary(value, ('syntheticIssuer', 'liveIam', 'staging', 'production', *controls, 'privateCacheEntries', 'browserRuntimeErrors', *extra),
                      ('privateCacheEntries', 'browserRuntimeErrors'), ('syntheticIssuer', *controls)); not_run(value)
    receipts = round5['receipts']
    controls = ('genuineCodePkce', 'syntheticIssuer', 'webRecorded', 'referenceRecorded', 'selectiveEnding', 'controlsPreserved',
                'expiredReplayDenied', 'absentLegacy', 'malformedRefused', 'rollbackReaderDenied', 'staleDenialPreservesFreshLogin',
                'genuineInvitationReturn', 'receiptEnvelopeSharedLogout')
    fixed_summary(receipts, (*controls, 'liveIam', 'staging', 'receiptCapabilitiesInUi', 'runtimeErrors', 'outageGraceRuntime',
        'pkceExchanges', 'actualStatusRequests'), ('receiptCapabilitiesInUi', 'runtimeErrors'), controls,
        strings={'outageGraceRuntime': 'NOT RUN; deterministic client tests cover the full90second policy'})
    not_run(receipts, ('liveIam', 'staging')); integer(receipts['pkceExchanges'], 4, 100); integer(receipts['actualStatusRequests'], 1, 10000)
    grants = report['grantsSummary']
    controls = ('nativeUtcGrant', 'realClockExpiryDenied', 'nativeRenewal', 'nativeRevocation', 'paginatedOwnerList', 'foreignOwnerDenied', 'csrfDenied')
    fixed_summary(grants, (*controls, 'runtimeErrors', 'liveIam', 'staging', 'production'), ('runtimeErrors',), controls); not_run(grants)
    authority = report['productionAuthorizationSummary']
    controls = ('approvedIndependentControl', 'publicRecoveryWithoutScripts', 'endedCookieRecovery', 'sameActiveWorkerRecovery')
    fixed_summary(authority, ('scope', 'httpCurrentActorFences', *controls, 'privateCacheEntries', 'browserRuntimeErrors',
        'apiOutage', 'nativeIam', 'physicalDevices', 'staging', 'production'), ('privateCacheEntries', 'browserRuntimeErrors'), controls,
        strings={'scope': 'isolated PostgreSQL, Nest HTTP and production Next/Chromium; caller synthetic issuer'})
    equal(authority['httpCurrentActorFences'], 6, 'six actual HTTP current actor fences')
    not_run(authority, ('apiOutage', 'nativeIam', 'physicalDevices', 'staging', 'production'))
    worker_semantics(report['workerSummary'])
    capacity = report['capacitySummary']
    keys(capacity, ('contract', 'result', 'startedAt', 'scope', 'staging', 'production', 'liveIam',
        'productionCapacity', 'sla', 'syntheticTokenLifetimeSeconds', 'requestDeadlineMs', 'responseLimitsBytes',
        'requestAccounting', 'configuredApiPoolMax', 'latencyDefinition', 'cleanup', 'checks', 'workloads',
        'source', 'environment', 'dataBefore', 'fixture', 'dataWithFixture', 'dataAfter', 'sourceUnchanged',
        'completedAt', 'http', 'interpretation', 'apiProcess'))
    capacity_process_semantics(capacity['apiProcess'])
    equal(capacity['contract'], 'accesslobby.production-capacity.v0.1', 'capacity summary contract')
    equal(capacity['result'], 'PASS', 'capacity summary outcome'); need(capacity['sourceUnchanged'] is True, 'capacity source unchanged')
    equal(capacity['scope'], 'owned isolated local API and PostgreSQL; synthetic signed issuer; controlled cohort only', 'controlled capacity scope')
    not_run(capacity); equal(capacity['productionCapacity'], 'NOT QUALIFIED', 'no production capacity qualification')
    equal(capacity['sla'], 'NOT DEFINED', 'no production SLA claim')
    need(when(capacity['startedAt']) <= when(capacity['completedAt']) <= when(report['observedAt']), 'capacity time order')
    equal(capacity['cleanup'], 'caller drops its entire owned schema; no shared rows changed', 'owned capacity cleanup scope')
    equal(capacity['interpretation'], 'Single short local controlled-cohort observation. No saturation point, sustained demand, production hardware, distributed network, live IAM or production SLA is qualified.', 'capacity qualification limits')
    keys(capacity['source'], ('commit', 'dirtyWorktree', 'helperSha256', 'apiSourceSha256', 'apiCompiledSha256', 'dependencyLockSha256'))
    equal(capacity['source']['commit'], source, 'capacity selected source'); need(capacity['source']['dirtyWorktree'] is False, 'capacity clean checkout')
    equal(capacity['source']['helperSha256'], context['capacityHelperSha256'], 'capacity selected helper bytes')
    equal(capacity['source']['dependencyLockSha256'], context['dependencyLockSha256'], 'capacity selected dependency lock')
    equal(capacity['environment']['postgresVersionNum'], 170011, 'operator actual PostgreSQL17.11')
    flags(capacity['environment'], ('loopbackOnly', 'schemaIsolationVerified'))
    need(len(capacity['checks']) == 6, 'six capacity controls')
    for row in capacity['checks']:
        keys(row, ('name', 'result')); equal(row['result'], 'PASS', 'capacity control outcome')
    equal(set(row['name'] for row in capacity['checks']), {name for name in context['operatorChecks'] if name.startswith('capacity ')}, 'capacity control identities')
    return {'checkCount': 87, 'organizationWorkspaceCheckCount': 6, 'operatorInvestigationCheckCount': 5,
            'reportSourceClaimMatched': True, 'newWorkspaceAndInvestigationNativeWithoutJavaScript': True,
            'operatorInvestigationBrowserMutations': 0,
            'nativeIamAccepted': False, 'workerExecutionAcceptedByInvestigation': False,
            'ownedCleanupReported': False, 'producerSchemaTeardownBeforeReportVerified': True,
            'capacityOwnedApiStoppedBeforeReport': True, 'capacityRequestBudgetConfigurationChanged': False,
            'capacityBrowserApiRestarted': False, 'producerCapacityCleanupOrderVerified': True,
            'producerAllCleanupFailuresRetained': True, 'producerOwnedStopBoundsMs': {'graceful': 5000, 'afterKill': 1000},
            'productionCapacityAccepted': False}


def capacity_process_semantics(value):
    fixed_summary(value, ('scope', 'requestBudgetConfigurationChanged', 'browserApiRestarted', 'stoppedBeforeReport'),
        true=('stoppedBeforeReport',), false=('requestBudgetConfigurationChanged', 'browserApiRestarted'),
        strings={'scope': 'separate caller-owned compiled API process; same schema, issuer and startup environment except port'})


def worker_semantics(worker):
    keys(worker, ('scope', 'controlledHardReload', 'clientNavigationSettled', 'revokedRoleDenied', 'expiredBearerDenied',
                  'privateCacheEntries', 'approvedStaticCacheEntries', 'storageFaults', 'revealFrameFault',
                  'scriptExecutionFault', 'staticFailureClassification'))
    flags(worker, ('controlledHardReload', 'clientNavigationSettled', 'revokedRoleDenied', 'expiredBearerDenied'))
    equal(worker['scope'], 'active production service worker; real isolated API/database; synthetic signed OIDC', 'worker synthetic scope')
    equal(worker['privateCacheEntries'], 0, 'no private worker cache'); integer(worker['approvedStaticCacheEntries'], 1, 10000)
    modes = ('open-throws', 'match-throws', 'put-throws', 'put-never-settles')
    need(type(worker['storageFaults']) is list and len(worker['storageFaults']) == 4, 'four worker storage faults')
    for row, mode in zip(worker['storageFaults'], modes):
        fixed_summary(row, ('mode', 'result', 'workerControlled', 'scriptDelivered', 'stylesheetDelivered', 'overviewVisible', 'loadingVisible'),
            true=('workerControlled', 'scriptDelivered', 'stylesheetDelivered', 'overviewVisible'), false=('loadingVisible',),
            strings={'mode': mode, 'result': 'PASS'})
    for name in ('revealFrameFault', 'scriptExecutionFault'):
        value = worker[name]
        controls = ('injected', 'overviewVisible', 'nestedOrganizationVisible') + (('ordinaryDenied', 'revokedDenied', 'expiredDenied') if name == 'scriptExecutionFault' else ())
        keys(value, (*controls, 'liveCauseEstablished', 'directoryTablesVisible'))
        flags(value, controls, ('liveCauseEstablished',)); equal(value['directoryTablesVisible'], 4, 'four visible server directories')
    need(type(worker['staticFailureClassification']) is list and len(worker['staticFailureClassification']) <= 100, 'bounded static diagnostics')
    for row in worker['staticFailureClassification']:
        need(type(row) is dict and set(row) <= {'started', 'failed', 'resource', 'kind', 'browserCode', 'exactCode',
            'reasonFlags', 'reasonMissing', 'count', 'expected'}, 'bounded diagnostic fields')
        need(row.get('expected') is True and row.get('resource') == 'script' and row.get('kind') in ('aborted', 'script-disabled-policy') and
             'page-script-disabled' in (row.get('started'), row.get('failed')), 'only deliberate disabled-script failures allowed')
        integer(row['count'], 1, 100000)


def source_context(checkout, source, kind):
    need(type(source) is str and SHA.fullmatch(source), 'full selected source SHA')
    root = Path(checkout).resolve(strict=True)
    def git(*args):
        return subprocess.check_output(['git', '-C', str(root), *args], timeout=20, stderr=subprocess.DEVNULL)
    equal(git('rev-parse', source + '^{commit}').decode().strip(), source, 'selected commit object')
    tree = git('rev-parse', source + '^{tree}').decode().strip()
    paths = [SCRIPTS[kind], '.github/workflows/publish.yml' if kind == 'deployment-inspection' else '.github/workflows/ci.yml']
    if kind == 'postgres-backup':
        paths += ['infra/operations/' + name + '.py' for name in ('backup', 'monitor', 'recover_archive', 'ops_core', 'test_operations')]
        paths.append('apps/api/src/migration-files.ts')
    elif kind == 'deployment-inspection':
        paths += ['infra/operations/inspect_deployment.py', 'infra/operations/ops_core.py']
    elif kind == 'operator-console':
        paths += [*OPERATOR_HELPERS, 'infra/scripts/fixture-process-cleanup.test.mjs',
                  'pnpm-lock.yaml', 'apps/web/lib/organization-workspace.ts']
    raw = {path: git('show', source + ':' + path) for path in paths}
    context = {}
    workflow_path = paths[1]
    workflow = raw[workflow_path].decode()
    job = 'published-image-audit' if kind == 'deployment-inspection' else 'verify'
    match = re.search(r'^  ' + job + r':\n([\s\S]*?)(?=^  \S|\Z)', workflow, re.MULTILINE)
    need(match is not None, 'expected producer workflow job')
    artifact_name, artifact_directory = ARTIFACTS[kind]
    need(SCRIPTS[kind] in match[1] and 'name: ' + artifact_name in match[1] and
         'path: artifacts/' + artifact_directory + '/' in match[1], 'producer job/script/artifact path identities')
    if kind == 'deployment-inspection':
        need('ref: ${{ github.event.workflow_run.head_sha }}' in match[1], 'published job exact CI source checkout')
    if kind == 'postgres-backup':
        names = re.findall(r"'(\d{3}_[a-z0-9_]+\.sql)'", raw['apps/api/src/migration-files.ts'].decode())
        equal([name[:3] for name in names], ['001', '002', '003', '004', '005', '006', '009', '010', '011', '012', '013', '014', '015', '016', '017'], 'fifteen migration identities')
        for name in names:
            path = 'apps/api/migrations/' + name
            raw[path] = git('show', source + ':' + path)
        pg_source_guards(raw[SCRIPTS[kind]])
    for path, data in raw.items():
        local = root / path
        need(not local.is_symlink() and local.read_bytes() == data, 'selected source/helper checkout bytes differ')
    script = raw[SCRIPTS[kind]].decode()
    if kind in ('account', 'registry'):
        expected = ACCOUNT if kind == 'account' else REGISTRY
        equal(re.findall(r"await check\('([^']+)'", script), expected, 'producer check identities')
    elif kind == 'experience':
        need(re.search(r'const expectedChecks = 25;', script), 'producer25-group contract')
        for fragment in ('three responsive operator placements share one render-local access request',
                         'denied preference writes retain ${selected} over stale ${stored} storage',
                         "for (const width of [390, 768, 1366])", "for (const stored of ['light', 'dark'])"):
            need(fragment in script, 'producer experience control identities')
    elif kind == 'operator-console':
        capacity_source_guards(raw[SCRIPTS[kind]], raw['infra/scripts/production-capacity-smoke.mjs'],
                               raw['infra/scripts/fixture-process-cleanup.mjs'])
        need('node --test infra/scripts/fixture-process-cleanup.test.mjs' in match[1], 'CI-owned cleanup regressions selected')
        context = {'operatorChecks': operator_check_names(raw),
                   'capacityHelperSha256': hashlib.sha256(raw['infra/scripts/production-capacity-smoke.mjs']).hexdigest(),
                   'dependencyLockSha256': hashlib.sha256(raw['pnpm-lock.yaml']).hexdigest()}
    return tree, {path: hashlib.sha256(data).hexdigest() for path, data in raw.items()}, context


def capacity_source_guards(caller_raw, helper_raw, cleanup_raw):
    """Finite source guards for the owned-process callback; no JavaScript execution."""
    caller = re.sub(r'\s+', ' ', caller_raw.decode())
    helper = re.sub(r'\s+', ' ', helper_raw.decode())
    captured = "const apiEnvironment = { ...process.env, DATABASE_URL: database.href, OIDC_ISSUER: issuer, OIDC_API_AUDIENCE: 'accesslobby-api', ALLOWED_CLIENT_IDS: 'accesslobby-web,console-peer', GIT_SHA: 'operator-console-fixture' };"
    need(captured in caller and caller.count('apiEnvironment') == 3, 'one unchanged captured API startup environment')
    browser = "const apiChild = start(process.execPath, ['dist/main.js'], apiDirectory, { ...apiEnvironment, PORT: String(apiPort) });"
    cohort = "const capacityChild = start(process.execPath, ['dist/main.js'], apiDirectory, { ...apiEnvironment, PORT: String(capacityPort) });"
    need(browser in caller and cohort in caller and 'assert.notEqual(capacityOrigin, apiOrigin);' in caller,
         'separate compiled API with the same startup settings except port')
    callback = "capacitySummary = await runProductionCapacitySmoke({ pool, issuer, apiOrigin: capacityOrigin, mint, check, noPrivateValues, completeOwnedApi: async () => { await stop(capacityChild); assert(capacityChild.exitCode !== null || capacityChild.signalCode !== null, 'Owned capacity API must exit before its report'); } });"
    need(callback in caller and "} finally { await stop(capacityChild); } investigationSummary =" in caller,
         'awaited callback exit verification and local cleanup fallback before investigation')
    need("import { cleanupFixtureResources, stopOwnedFixtureProcess } from './fixture-process-cleanup.mjs';" in caller and
         'const stop = child => stopOwnedFixtureProcess(child);' in caller and 'children.push(child);' in caller,
         'caller uses the bounded owned child helper')
    cleanup_call = "const cleanupFailures = await cleanupFixtureResources(["
    failure_loop = "for (const failure of cleanupFailures) { checks.push({ name: 'cleanup ' + failure.name, result: 'FAIL', error: failure.code }); process.exitCode = 1; }"
    need(cleanup_call in caller and failure_loop in caller and
         caller.index(cleanup_call) < caller.index(failure_loop) < caller.index("writeFileSync(resolve(artifacts, 'report.json')"),
         'every cleanup failure forces failure before report publication')
    for resource in ("contexts.map((context, index) => ({ name: 'browser context ' + index, run: () => context.close() }))",
                     "{ name: 'browser', run: async () => { await browser?.close(); } }",
                     "...[...children].reverse().map((child, index) => ({ name: 'fixture process ' + index, run: () => stop(child) }))",
                     "{ name: 'issuer', run: async () => { if (issuerServer) await new Promise((resolve, reject) => issuerServer.close(error => error ? reject(error) : resolve())); } }",
                     "{ name: 'schema pool', run: () => pool.end() }",
                     "{ name: 'isolated schema', run: async () => { if (schemaCreated) await adminDatabase.query(`DROP SCHEMA ${schema} CASCADE`); } }",
                     "{ name: 'admin pool', run: () => adminDatabase.end() }"):
        need(resource in caller, 'all original owned resources retained in failure-preserving teardown')
    bounded_cleanup_source_guards(cleanup_raw)
    completion = "if (completeOwnedApi !== undefined) { report.apiProcess = { scope: 'separate caller-owned compiled API process; same schema, issuer and startup environment except port', requestBudgetConfigurationChanged: false, browserApiRestarted: false, stoppedBeforeReport: false }; try { await completeOwnedApi(); report.apiProcess.stoppedBeforeReport = true; } catch { report.result = 'FAIL'; report.failure = { phase: 'owned_api_cleanup', category: 'owned_capacity_api_cleanup_failed' }; } }"
    need(completion in helper, 'completion failure refuses a pass and stopped proof follows awaited callback')
    completion_at = helper.index(completion)
    need(helper.rfind('} finally {', 0, completion_at) >= 0 and
         completion_at < helper.index('report.completedAt = new Date().toISOString();') < helper.index('writeFileSync(output,'),
         'owned API completion precedes final timestamp and report publication')


def bounded_cleanup_source_guards(raw):
    text = re.sub(r'\s+', ' ', raw.decode())
    for fragment in ('gracefulMs = 5000, killedMs = 1000',
                     'Number.isSafeInteger(value) && value >= 1 && value <= 30000',
                     "const exitedState = () => typeof child.exitCode === 'number' || typeof child.signalCode === 'string';",
                     "const ownsPid = () => Number.isSafeInteger(child.pid) && child.pid > 0;",
                     "const onError = () => { if (!ownsPid()) { spawnFailed = true; wake?.(); } };",
                     'timer = setTimeout(finish, milliseconds);',
                     "if (spawnFailed) throw new FixtureProcessCleanupError('fixture_process_spawn_failed');",
                     "signal('SIGTERM'); await wait(gracefulMs); if (confirmed()) return { exitConfirmed: true, escalated: false }; signal('SIGKILL'); await wait(killedMs); if (confirmed()) return { exitConfirmed: true, escalated: true }; throw new FixtureProcessCleanupError('fixture_process_exit_unconfirmed');",
                     "} finally { clearTimeout(timer); wake = undefined; child.off('exit', onExit); child.off('error', onError); }"):
        need(fragment in text, 'bounded owned process exit, post-kill confirmation and failure classification')
    aggregation = "for (const { name, run } of resources) { try { await run(); } catch (error) { failures.push({ name, code: typeof error?.code === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(error.code) ? error.code : 'fixture_cleanup_failed' }); } } return failures;"
    need(aggregation in text, 'every cleanup attempted with only bounded categorical failures retained')


def operator_check_names(raw):
    names = []
    for path in (SCRIPTS['operator-console'], *OPERATOR_HELPERS):
        text = raw[path].decode()
        names.extend(re.findall(r"await (?:check|runCheck)\('([^']+)'", text))
        for template in re.findall(r'await check\(`([^`]+)`', text):
            if '${mode}' in template:
                need(path.endswith('operator-console-worker-smoke.mjs'), 'worker template owner')
                names.extend(template.replace('${mode}', value) for value in ('open-throws', 'match-throws', 'put-throws', 'put-never-settles'))
            elif '${position}' in template:
                need(path.endswith('production-authorization-smoke.mjs'), 'actor fence template owner')
                names.extend(template.replace('${position}', value) for value in ('actor', 'target', 'audit'))
            elif '${read.name}' in template:
                need(path.endswith('production-authorization-smoke.mjs'), 'private read template owner')
                names.extend(template.replace('${read.name}', value) for value in ('private person detail', 'private audit history', 'private audit CSV'))
            else:
                raise ValueError('unknown operator check template')
    need(len(names) == len(set(names)) == 87, 'selected producer87-group identities')
    return names


def pg_source_guards(raw):
    """Read AST structure only; do not import or execute source helpers."""
    try:
        _pg_source_guards(raw)
    except StopIteration as error:
        raise ValueError('major_workflows_read_refused: required PostgreSQL source guard missing') from error


def _pg_source_guards(raw):
    module = ast.parse(raw)
    main = next(node for node in module.body if isinstance(node, ast.FunctionDef) and node.name == 'main')
    outer = next(node for node in main.body if isinstance(node, ast.Try) and node.finalbody)
    loops = [node for node in ast.walk(outer) if isinstance(node, ast.For) and
             isinstance(node.iter, ast.List) and ast.literal_eval(node.iter) == ['identity', 'iam']]
    loop = next(node for node in loops if any(isinstance(child, ast.Assign) and
                ast.unparse(child.targets[0]) == 'recovered' for child in node.body))
    statements = [ast.unparse(node) for node in loop.body]
    recovery = next(i for i, value in enumerate(statements) if value.startswith('recovered = recover_archive.recover('))
    guard = next(i for i, value in enumerate(statements) if value.startswith("if not recovered['passed'] or not recovered['authenticatedDecryption'] or recovered['databaseRestored'] is not False:"))
    need(any(isinstance(node, ast.Raise) for node in ast.walk(loop.body[guard])), 'authenticated extraction refusal')
    restore = next(i for i, value in enumerate(statements) if value.startswith('run_tool(') and "'pg_restore'" in value)
    need(recovery < guard < restore, 'authenticated recovery must precede original restore')
    need(any(ast.unparse(node).startswith('cleanup_owned(') for node in outer.finalbody), 'owned cleanup in finally')
    after = main.body[main.body.index(outer) + 1:]
    need(after and ast.unparse(after[0]) == 'print(json.dumps(outcome))', 'pass summary only after finally cleanup')
    text = ast.unparse(main)
    need("calls.count('pg_dump') != 2" in text and "calls.count('pg_restore') != 6" in text and
         'len(recovery_reads) != 2' in text and "version != '170011'" in text, 'real two-store PG17.11 producer guards')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--selected-source', required=True)
    parser.add_argument('--report-kind', choices=tuple(SCRIPTS), required=True)
    parser.add_argument('--report-path', required=True)
    parser.add_argument('--source-checkout', required=True)
    args = parser.parse_args(argv)
    tree, files, context = source_context(args.source_checkout, args.selected_source, args.report_kind)
    path = Path(args.report_path)
    need(stat.S_ISREG(path.lstat().st_mode) and 0 < path.stat().st_size <= 1024 * 1024, 'bounded regular report file')
    raw = path.read_bytes()
    details = report_semantics(args.report_kind, parse(raw), args.selected_source, tree, context)
    result = {'contract': 'accesslobby.offline-round14-major-workflows.v1', 'passed': True,
              'reportKind': args.report_kind, 'selectedSource': args.selected_source, 'selectedTree': tree,
              'expectedWorkflowPath': '.github/workflows/publish.yml' if args.report_kind == 'deployment-inspection' else '.github/workflows/ci.yml',
              'expectedJob': 'published-image-audit' if args.report_kind == 'deployment-inspection' else 'verify',
              'expectedArtifactName': ARTIFACTS[args.report_kind][0], 'expectedReportMember': 'report.json',
              'selectedSourceFileSha256': files, 'selectedCheckoutBytesMatched': True,
              'reportSha256': hashlib.sha256(raw).hexdigest(), 'reportBytes': len(raw),
              'scope': 'offline report-body semantics and selected-source inspection only',
              'archiveProvenanceIndependentlyVerified': False, 'runtimeSourceIndependentlyBound': False,
              'producerOrHelperExecutedByReader': False, 'liveChanges': False,
              'physicalDeviceAccepted': False, 'actualHostRolloutAccepted': False,
              'productionRecoveryAccepted': False, 'applicationReleaseSelected': False, 'productionReady': False,
              **details}
    print(json.dumps(result, sort_keys=True, separators=(',', ':'), allow_nan=False))
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (ValueError, KeyError, TypeError, AttributeError, IndexError, OSError, subprocess.SubprocessError,
            StopIteration, SyntaxError, RecursionError):
        print(json.dumps({'contract': 'accesslobby.offline-round14-major-workflows.v1', 'passed': False,
                          'reason': 'report_or_selected_source_refused', 'liveChanges': False, 'productionReady': False}), file=sys.stderr)
        raise SystemExit(1)
