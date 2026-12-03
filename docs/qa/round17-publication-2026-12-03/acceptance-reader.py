"""Additive round17 source/publication checkpoint; no host acceptance is inferred."""
from pathlib import Path, PurePosixPath
from datetime import datetime
import copy
import hashlib
import json
import runpy

PATH = 'docs/production-readiness/round17-acceptance-2026-12-03.json'
MANIFEST = 'docs/releases/round17-published-images-2026-12-03.json'
CURSOR = 'docs/qa/round17-publication-2026-12-03/cursor-return-ce04.json'
VERIFIER = 'docs/qa/round17-publication-2026-12-03/publication/verify_publication.py'
BATCH = 'docs/production-readiness/cursor-batch-08-round17-2026-12-03.md'
SOURCE = {'head': '5395602a8df7a08db6aa0c213e2c607e02197fd2',
          'main': '9f15350436f20d09552cb75c5af2c4fb034db0ef',
          'tree': 'f29787014945cee62ea5f5462b4b0efbe7349e57'}
STATUS = 'SOURCE_AND_PUBLISHED_IMAGES_QUALIFIED_HOST_SELECTION_PENDING'
INSTALLED = '8f63578deb485a9457522f2b8ff0d4b89bb2c588'
LOCAL = 'ce04d76a43d81186e5544c7bc77fd98feab40b60'
READ_AT = '2026-12-03T11:08:11Z'
INTERVAL = {'id': 'cursor-round17-ce04-read-only-20261203-1104',
            'start': '2026-12-03T11:04:00Z', 'end': '2026-12-03T11:10:00Z',
            'seconds': 360, 'importOnceByIntervalId': True}
OPERATIONAL_GATES = ('installationSelected', 'hostSelectionAccepted',
                     'backupRestoreAccepted', 'privateHumanIamAccepted',
                     'monitoringTestAccepted', 'wordpressEstateAccepted',
                     'physicalDevicesAccepted', 'operationsReady',
                     'productionReady', 'productionPromoted', 'liveChanges')
PUBLICATION_GATES = ('applicationReleaseSelected', 'operatorToolsSelectedForInstallation',
                     'iamImageSelected', 'sourceSelectionMade', 'hostInstallationAccepted',
                     'stagingAccepted', 'operationsReady', 'productionReady',
                     'productionPromoted', 'liveChanges', 'productionPreflightPassed',
                     'allNativeArchivesIndependentlyAccepted')
ACTION_GATES = ('hostChanged', 'backupCreated', 'isolatedRestoreRun', 'mailSent',
                'wordpressChanged', 'requeued', 'installationPerformed',
                'fixtureCreated', 'hostCleanupPerformed')
PACKAGES = (
    ('PASS', 'AUTHENTICATED_CUSTODY_ONLY'),
    ('PASS', 'RUNTIME_INVENTORY_ONLY'),
    ('BLOCKED', 'COMPATIBLE_SELECTION_NOT_ACCEPTED'),
    ('BLOCKED', 'HISTORICAL_CALLBACK_FAILURE_NOT_SUPERSEDED'),
    ('NOT RUN', 'SELECTED_INSTALLED_ARTIFACT_REQUIRED'),
    ('NOT RUN', 'SELECTED_ARTIFACT_AND_FRESH_OWNED_CLIENT_REQUIRED'),
    ('NOT RUN', 'SELECTED_INSTALLED_ARTIFACT_REQUIRED'),
    ('NOT RUN', 'QUALIFIED_INSTALLED_WORDPRESS_CHANGE_REQUIRED'),
    ('BLOCKED', 'TRUSTED_TLS_HUMAN_MFA_ON_ACTUAL_ENGINE_NOT_ACCEPTED'),
    ('BLOCKED', 'FRESH_BACKUP_AND_ISOLATED_RESTORE_NOT_ACCEPTED'),
    ('NOT RUN', 'QUALIFIED_MONITOR_CUSTODY_THEN_ONE_APPROVED_SEND'),
    ('NOT RUN', 'PHYSICAL_INSTALLED_ANDROID_OR_IOS_REQUIRED'),
)
PACKAGE_TITLES = ('Operator custody', 'Runtime and recovery baseline',
                  'Qualified compatible selection', 'Existing consumer',
                  'Account and native authentication', 'Owned session and history',
                  'Organizations and operator actions', 'WordPress estate',
                  'Private human IAM and recovery', 'Provider and restore',
                  'Approved monitoring test', 'Devices and experience')


def need(value):
    if not value:
        raise ValueError('round17_acceptance_refused')


def pairs(items):
    result = {}
    for key, value in items:
        need(key not in result)
        result[key] = value
    return result


def payload(root, path):
    relative = PurePosixPath(path)
    need(not relative.is_absolute() and relative.parts and
         all(part not in {'.', '..'} for part in relative.parts) and str(relative) == path)
    target = root
    for part in relative.parts:
        target = target / part
        need(not target.is_symlink())
    need(target.is_file() and target.stat().st_size <= 16 * 1024 * 1024)
    return target.read_bytes()


def parse(raw):
    return json.loads(raw, object_pairs_hook=pairs,
                      parse_constant=lambda _: need(False))


def read(root, path):
    return parse(payload(root, path))


def instant(value):
    need(type(value) is str and value.endswith('Z'))
    return datetime.strptime(value, '%Y-%m-%dT%H:%M:%SZ')


def summary(record, cursor):
    """The effective current summary, independently derived before mirroring it."""
    return {
        'source': record['source']['main'], 'sourceHead': record['source']['head'],
        'sourceTree': record['source']['tree'], 'status': STATUS,
        'publishedImagesQualified': record['publication']['artifactScopeQualified'],
        'publishedImageManifest': record['publication']['manifestPath'],
        'latestRound17CursorReturn': {
            'path': record['cursorReturn']['path'], 'evidenceCommit': cursor['evidenceCommit'],
            'attribution': cursor['attribution'], 'localCommitPublished': cursor['localCommitPublished'],
            'readAt': cursor['readAt']},
        'reportedInstalledSource': cursor['runtime']['source'],
        'reportedInstalledIamEngine': cursor['runtime']['iamEngine'],
        'packages': [{'number': p['number'], 'status': p['status'], 'scope': p['scope']}
                     for p in cursor['packages']],
        'packageCount': len(cursor['packages']),
        'currentExecutionBatch': record['currentExecutionBatch'],
        'operationalAcceptance': copy.deepcopy(record['operationalAcceptance']),
        'production': cursor['production'],
    }


def validate(root, record, tasks, verdict, clock, manifest, cursor, qualified, hashes):
    need(record['contract'] == 'accesslobby.round17-acceptance.v1' and record['source'] == SOURCE)
    need(record['publication'] == {'manifestPath': MANIFEST, 'manifestSha256': hashes[MANIFEST],
                                   'artifactScopeQualified': True}
         and record['publication']['artifactScopeQualified'] is True)
    need(record['cursorReturn'] == {'path': CURSOR, 'sha256': hashes[CURSOR]})
    gates = record['operationalAcceptance']
    need(set(gates) == set(OPERATIONAL_GATES) and all(gates[k] is False for k in OPERATIONAL_GATES))
    need(record['currentExecutionBatch'] == BATCH)
    payload(root, BATCH)

    # Publication verification is performed once from the retained original reports,
    # then these current cross-document bindings are checked even for agreeing copies.
    need(qualified['passed'] is True and qualified['source'] == SOURCE['main']
         and qualified['sourceHead'] == SOURCE['head'] and qualified['sourceTree'] == SOURCE['tree'])
    need(manifest['contract'] == 'accesslobby.round17-published-image-qualification.v1'
         and manifest['source'] == SOURCE['main'] and manifest['sourceHead'] == SOURCE['head']
         and manifest['sourceTree'] == SOURCE['tree'] and manifest['status'] == STATUS
         and manifest['sourceAndArtifactQualified'] is True)
    need(manifest['published'] == qualified['published']
         and manifest['imageIdentities'] == qualified['imageIdentities']
         and len(manifest['published']) == len(manifest['imageIdentities']) == 5)
    need(all(manifest[k] is False for k in PUBLICATION_GATES))
    need(manifest['iam']['latestReportedInstalledVersion'] == '26.7.4'
         and manifest['iam']['upstreamVersion'] == '26.8.2'
         and manifest['iam']['engineRuntimeAcceptedByThisReader'] is False
         and manifest['iam']['installedCompatibilityAccepted'] is False
         and manifest['iam']['backupAndIsolatedRestoreBeforeTransitionRequired'] is True)

    need(cursor['contract'] == 'accesslobby.cursor-round17-return.v1'
         and cursor['attribution'] == 'OWNER_FORWARDED_UNPUBLISHED_LOCAL_COMMIT'
         and cursor['evidenceCommit'] == LOCAL and cursor['localCommitPublished'] is False
         and cursor['localCommitIndependentlyFetched'] is False
         and cursor['evidenceCommitAncestryIndependentlyEstablished'] is False
         and cursor['qualificationCheckout'] == '3bc6f890b90531a81e211cea801b697a6d7a8a2c'
         and cursor['preservedQualificationAncestor'] == '77fa7f0896311703ee73225bd09ca938785e0f34'
         and cursor['sourceReviewed'] == SOURCE and cursor['readAt'] == READ_AT
         and cursor['operatorCustody'] == 'EXISTING_PRIVATE_SSH_AGENT_WORKING')
    need(cursor['pathsRead'] == [
        'docs/production-readiness/cursor-agent-13-round17-2026-12-03.md',
        'docs/production-readiness/round17-major-workflows.md',
        'docs/qa/round17-2026-12-03/README.md',
        'docs/production-readiness/active-work.json',
        'docs/production-readiness/round17-continuation.json',
        'docs/releases/round17-operator-tools-2026-12-03.json']
        and cursor['authorityPathsRead'] == ['AGENTS.md', 'PROJECT-CONSTITUTION.md',
             'SOURCE-OF-TRUTH.md', 'CURRENT-WORK.md', 'docs/integration-contract-v0.1.md'])
    runtime = cursor['runtime']
    need(runtime['source'] == INSTALLED and runtime['iamEngine'] == '26.7.4'
         and runtime['migrations'] == [f'{n:03}' for n in [1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14, 15, 16, 17]]
         and runtime['reservedMigrationsAbsent'] == ['007', '008']
         and runtime['scope'] == 'ATTRIBUTED_RUNTIME_BASELINE_READ_ONLY'
         and runtime['matchesPriorReportedContainers'] is True
         and runtime['noNewerDeploymentEstablished'] is True
         and runtime['absenceOfAllUserOrHostActivityProved'] is False)
    need(all(type(runtime[k]) is int and runtime[k] == expected for k, expected in
             [('people', 15), ('applications', 7), ('organizations', 2), ('activeBootstrapGrants', 3)])
         and runtime['grantReference'] == 'OWNER-BOOTSTRAP-20261127'
         and runtime['activation'] == {'id': '9057fab6-36be-4ece-a58b-85fd8666f72b',
                                      'status': 'succeeded', 'attempt': 1}
         and type(runtime['activation']['attempt']) is int)
    need(set(cursor['actions']) == set(ACTION_GATES) and all(cursor['actions'][k] is False for k in ACTION_GATES))
    consumer = cursor['historicalConsumer']
    need(type(consumer['httpStatus']) is int and consumer['httpStatus'] == 502
         and consumer['localAccountEstablished'] is False and consumer['supersededByNewAcceptance'] is False)
    backup = cursor['backupObservation']
    need(backup['newestReportedDirectoryDate'] == '2026-11-30'
         and backup['completeProviderInventoryEstablished'] is False
         and backup['freshTwoStoreBackupAccepted'] is False and backup['isolatedRestoreAccepted'] is False
         and backup['scope'] == 'REPORTED_DIRECTORY_OBSERVATION_ONLY')
    need(len(cursor['packages']) == 12)
    for number, (package, (status, scope)) in enumerate(zip(cursor['packages'], PACKAGES), 1):
        need(type(package['number']) is int and package['number'] == number
             and package['status'] == status and package['scope'] == scope
             and package['title'] == PACKAGE_TITLES[number - 1] and bool(package['nextDependency']))
    need(cursor['inertCiContainerCleanupIsHostCleanup'] is False
         and cursor['hostRecoveryAccepted'] is False and cursor['productionReady'] is False
         and cursor['production'] == 'NO_GO')

    interval = cursor['activeInterval']
    need(interval == INTERVAL and type(interval['seconds']) is int
         and interval['importOnceByIntervalId'] is True
         and (instant(interval['end']) - instant(interval['start'])).total_seconds() == interval['seconds'])
    workers = clock['workers']
    need(len({row['interval_id'] for row in workers}) == len(workers))
    rows = [row for row in workers if row['interval_id'] == interval['id']]
    need(len(rows) == 1)
    row = rows[0]
    need(row['worker'] == 'Cursor' and row['start'] == interval['start'] and row['end'] == interval['end']
         and row['last_observed_at'] == interval['end'] and row['state'] == 'paused')
    # An alias must not charge the same owner-forwarded interval a second time.
    need(sum(r['start'] == interval['start'] and r['end'] == interval['end'] for r in workers) == 1)
    need(sum(r['worker'] == 'Cursor' and instant(r['start']) < instant(interval['end'])
             and instant(r['end']) > instant(interval['start']) for r in workers) == 1)
    tail = [r for r in workers if r['interval_id'] == '/root/round17-final-delivery-0583']
    need(len(tail) == 1 and tail[0]['start'] == '2026-12-03T01:20:27Z'
         and tail[0]['end'] == '2026-12-03T01:25:49Z' and tail[0]['state'] == 'paused')
    checkpoint = record['clockCheckpoint']
    need(checkpoint == verdict['clockCheckpoint'] and checkpoint['asOf'] == clock['as_of']
         and checkpoint['activeSeconds'] == clock['project_active_seconds']
         and checkpoint['remainingSeconds'] == clock['remaining_seconds']
         and checkpoint['sharedAllowanceSeconds'] == clock['allowance_seconds'] == 259200
         and checkpoint['allRowsClosed'] is True and checkpoint['unattendedWaitsExcluded'] is True
         and type(checkpoint['activeSeconds']) is int and checkpoint['activeSeconds'] >= 96237
         and instant(checkpoint['asOf']) >= instant(interval['end'])
         and all(r['end'] is not None and r['state'] == 'paused' for r in workers))
    expected = summary(record, cursor)
    need(record['summary'] == expected == tasks['current_disposition']['latest_round17_acceptance']
         == verdict['latestRound17Acceptance'])


def verify(root, tasks, verdict, clock):
    root = Path(root)
    record = read(root, PATH)
    raw_manifest, raw_cursor = payload(root, MANIFEST), payload(root, CURSOR)
    manifest, cursor = parse(raw_manifest), parse(raw_cursor)
    hashes = {MANIFEST: hashlib.sha256(raw_manifest).hexdigest(), CURSOR: hashlib.sha256(raw_cursor).hexdigest()}
    verifier = payload(root, VERIFIER)
    need(manifest['verifier']['path'] == VERIFIER
         and manifest['verifier']['bytes'] == len(verifier)
         and manifest['verifier']['sha256'] == hashlib.sha256(verifier).hexdigest())
    qualified = runpy.run_path(str(root / VERIFIER))['verify'](root)
    base = [record, tasks, verdict, clock, manifest, cursor]

    def check(values):
        validate(root, *values[:4], values[4], values[5], qualified, hashes)

    check(base)
    # Finite contradictions exercise current source, attributed runtime, and
    # agreement between copies. Historical refusal suites remain untouched.
    cases = [
        (0, ('source', 'main'), '0' * 40),
        (0, ('publication', 'manifestSha256'), '0' * 64),
        (0, ('operationalAcceptance', 'hostSelectionAccepted'), True),
        (0, ('operationalAcceptance', 'backupRestoreAccepted'), True),
        (4, ('iamImageSelected',), True),
        (4, ('allNativeArchivesIndependentlyAccepted',), True),
        (4, ('published', 'iam'), manifest['published']['web']),
        (5, ('localCommitPublished',), True),
        (5, ('evidenceCommitAncestryIndependentlyEstablished',), True),
        (5, ('runtime', 'source'), SOURCE['main']),
        (5, ('runtime', 'iamEngine'), '26.8.2'),
        (5, ('runtime', 'absenceOfAllUserOrHostActivityProved'), True),
        (5, ('actions', 'mailSent'), True),
        (5, ('actions', 'requeued'), True),
        (5, ('historicalConsumer', 'supersededByNewAcceptance'), True),
        (5, ('backupObservation', 'completeProviderInventoryEstablished'), True),
        (5, ('packages', 1, 'scope'), 'BACKUP_AND_RESTORE_ACCEPTED'),
        (5, ('packages', 2, 'status'), 'PASS'),
        (5, ('inertCiContainerCleanupIsHostCleanup',), True),
        (5, ('activeInterval', 'seconds'), 720),
        (0, ('clockCheckpoint', 'allRowsClosed'), False),
    ]
    for position, keys, replacement in cases:
        values = copy.deepcopy(base)
        owner = values[position]
        for key in keys[:-1]:
            owner = owner[key]
        owner[keys[-1]] = replacement
        # Refresh every agreeing copy, so the refusal tests semantic scope,
        # rather than merely detecting a stale mirror after a mutation.
        current = summary(values[0], values[5])
        values[0]['summary'] = copy.deepcopy(current)
        values[1]['current_disposition']['latest_round17_acceptance'] = copy.deepcopy(current)
        values[2]['latestRound17Acceptance'] = copy.deepcopy(current)
        if position == 0 and keys[0] == 'clockCheckpoint':
            values[2]['clockCheckpoint'] = copy.deepcopy(values[0]['clockCheckpoint'])
        try:
            check(values)
        except ValueError:
            continue
        raise ValueError('round17_current_contradiction_not_refused')
    agreeing_cases = [('reportedInstalledSource', SOURCE['main']), ('packageCount', 11),
                      ('operationalAcceptance', {**record['operationalAcceptance'], 'productionReady': True})]
    for key, replacement in agreeing_cases:
        values = copy.deepcopy(base)
        for target in (values[0]['summary'], values[1]['current_disposition']['latest_round17_acceptance'],
                       values[2]['latestRound17Acceptance']):
            target[key] = copy.deepcopy(replacement)
        try:
            check(values)
        except ValueError:
            continue
        raise ValueError('round17_agreeing_current_claim_not_refused')
    values = copy.deepcopy(base)
    duplicate = copy.deepcopy(next(r for r in values[3]['workers'] if r['interval_id'] == INTERVAL['id']))
    duplicate['interval_id'] += '-duplicate-alias'
    values[3]['workers'].append(duplicate)
    try:
        check(values)
    except ValueError:
        pass
    else:
        raise ValueError('round17_cursor_double_import_not_refused')
    return {'passed': True, 'source': SOURCE['main'], 'sourceTree': SOURCE['tree'],
            'status': STATUS, 'packageCount': 12, 'publishedImagesQualified': True,
            'publicationCheck': qualified, 'cursorReturn': LOCAL, 'readAt': READ_AT,
            'cursorIntervalImportedOnce': True,
            'contradictionsRefused': len(cases) + len(agreeing_cases) + 1,
            'installationSelected': False, 'hostAccepted': False, 'productionReady': False}


if __name__ == '__main__':
    root = Path.cwd()
    print(json.dumps(verify(root, read(root, 'docs/production-readiness/task-ledger.json'),
                            read(root, 'docs/production-readiness/readiness-verdict.json'),
                            read(root, 'docs/production-readiness/active-work.json')), sort_keys=True))
