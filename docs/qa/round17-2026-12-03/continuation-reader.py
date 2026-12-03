"""Offline round17 continuation checks; historical release contracts stay intact."""
from pathlib import Path
import copy
import hashlib
import json
import subprocess

PATH = 'docs/production-readiness/round17-continuation.json'
FALSE = ('installationSelected', 'hostChanged', 'mailSent', 'providerChanged',
         'wordpressEstateChanged', 'physicalDeviceAccepted', 'operationsReady',
         'productionReady', 'productionPromoted')


def need(value):
    if not value:
        raise ValueError('round17_continuation_refused')


def git(root, *args):
    return subprocess.check_output(['git', '-C', str(root), *args], timeout=30)


def validate(root, value, tasks, verdict, clock):
    need(value['contract'] == 'accesslobby.round17-continuation.v1')
    source = value['source']
    need(source['pr'] == 117 and source['branch'] == 'feat/readiness-round17-20261203')
    need(source['sha'] == '5395602a8df7a08db6aa0c213e2c607e02197fd2'
         and source['tree'] == git(root, 'rev-parse', source['sha'] + '^{tree}').decode().strip()
         and source['localTreeMatchedRemote'] is True)
    need(source['status'] in {'PUBLISHED_HEAD_CI_PENDING', 'HEAD_CI_PASSED', 'MERGED_MAIN_CI_PENDING'})
    need(source['merged'] is (source['status'] == 'MERGED_MAIN_CI_PENDING'))
    runs = source['headRuns']
    need(set(runs) == {'ci', 'wordpress', 'theme'})
    need(all(type(r['id']) is int and r['id'] > 0 and r['head'] == source['sha']
             and r['event'] == 'pull_request' and r['result'] in {'PENDING', 'PASS'} for r in runs.values()))
    if source['status'] != 'PUBLISHED_HEAD_CI_PENDING':
        need(all(r['result'] == 'PASS' for r in runs.values()))
    need(value['publishedArtifactsQualifiedForSuccessor'] is False)
    need(all(value[k] is False for k in FALSE))
    areas = value['areas']
    need(len(areas) == 12 and [r['id'] for r in areas] == [f'{i:02}' for i in range(1, 13)])
    known = {r['id'] for r in tasks['tasks']}
    need(all(r['localResult'] in {'FIXED_AND_VERIFIED', 'VERIFIED_EXISTING'}
             and r['hostAccepted'] is False and r['taskIds'] and set(r['taskIds']) <= known for r in areas))
    local = value['localProof']
    raw = (root / local['path']).read_bytes()
    need(hashlib.sha256(raw).hexdigest() == local['sha256'])
    proof = json.loads(raw)
    need(proof['suites']['api'] == {'pass': 274, 'fail': 0, 'skip': 0, 'realPostgres': True}
         and proof['suites']['web']['pass'] == 277 and proof['suites']['consumer']['pass'] == 83)
    # The one post-freeze runtime-file change is exactly the retained four
    # assignment alignments. Other compiled/runtime component trees are equal.
    path = 'integrations/wordpress/src/Reconciler.php'
    before = git(root, 'show', '8fb3fe07f4195f4548e6612557f9b857d7a19df4:' + path)
    after = git(root, 'show', source['sha'] + ':' + path)
    expected = before
    for left, right in ((b'$age = $now - $checked;', b'$age         = $now - $checked;'),
                       (b"$peer['expiresAt'] = $body['expiresAt'];", b"$peer['expiresAt']         = $body['expiresAt'];"),
                       (b"$data['peer_session'] = $peer;", b"$data['peer_session']      = $peer;"),
                       (b"$data['last_checked'] = $now;", b"$data['last_checked']      = $now;")):
        need(expected.count(left) == 1)
        expected = expected.replace(left, right)
    need(after == expected)
    for binding in proof['sourceComponentBindings']:
        if binding['path'] != 'integrations/wordpress':
            need(git(root, 'rev-parse', source['sha'] + ':' + binding['path']).decode().strip() == binding['gitTreeSha1'])
    need(value['currentExecutionBatch'] == 'docs/production-readiness/cursor-agent-13-round17-2026-12-03.md'
         and (root / value['currentExecutionBatch']).is_file())
    expected_summary = {'source': source['sha'], 'tree': source['tree'], 'pr': source['pr'],
                        'status': source['status'], 'sourceAreas': 12,
                        'publishedArtifactsQualified': False,
                        'currentExecutionBatch': value['currentExecutionBatch'],
                        'installationSelected': False, 'productionReady': False}
    need(value['summary'] == expected_summary)
    need(value['summary'] == tasks['current_disposition']['latest_source_continuation']
         == verdict['latestRound17Source'])
    affected = {task_id for area in areas for task_id in area['taskIds']}
    expected_task = {'source': source['sha'], 'evidence': PATH,
                     'localResult': 'PASS_WITH_SCOPE', 'hostGateUnchanged': True}
    for task in tasks['tasks']:
        if task['id'] in affected:
            need(task.get('latest_source_continuation') == expected_task)
        else:
            need('latest_source_continuation' not in task)
    need(value['clockCheckpoint'] == verdict['clockCheckpoint']
         and value['clockCheckpoint']['asOf'] == clock['as_of']
         and value['clockCheckpoint']['activeSeconds'] == clock['project_active_seconds']
         and value['clockCheckpoint']['remainingSeconds'] == clock['remaining_seconds'])


def verify(root, tasks, verdict, clock):
    root = Path(root)
    value = json.loads((root / PATH).read_bytes())
    validate(root, value, tasks, verdict, clock)
    descriptor = value['candidateToolInventory']
    need(descriptor['path'] == 'docs/releases/round17-operator-tools-2026-12-03.json'
         and descriptor['sourceCustodyOnly'] is True and descriptor['installationSelected'] is False)
    raw = (root / descriptor['path']).read_bytes()
    need(hashlib.sha256(raw).hexdigest() == descriptor['sha256'])
    custody = json.loads(raw)
    need(custody['contract'] == 'accesslobby.round17-candidate-operator-custody.v1'
         and custody['source'] == value['source']['sha'] and custody['tree'] == value['source']['tree']
         and custody['primaryFileCount'] == 78 and custody['uniqueSourceFileCount'] == 161
         and all(custody[k] is False for k in ('engineCompatibilityAccepted', 'actualInstalledToolBytesVerified',
                 'publishedSuccessorImagesQualified', 'installationSelected', 'hostAccepted', 'liveChanges', 'productionReady')))
    entries = custody['files']
    need(len(entries) == 161 and len({e['path'] for e in entries}) == 161)
    primary = {e['path'] for e in entries if e['operatorInventoryEntry'] is True}
    need(len(primary) == 78 and sorted(primary) == custody['primaryPaths'])
    for entry in entries:
        meta = git(root, 'ls-tree', custody['source'], '--', entry['path']).decode().split()
        payload = git(root, 'show', custody['source'] + ':' + entry['path'])
        need(entry['source'] == custody['source'] and meta[0] == entry['mode']
             and meta[1] == 'blob' and meta[2] == entry['gitBlobSha1']
             and len(payload) == entry['bytes'] and hashlib.sha256(payload).hexdigest() == entry['fileSha256'])
    need(len(custody['supportTrees']) == 5 and
         {t['path'] for t in custody['supportTrees']} ==
         {'infra/private-iam', 'infra/operations', 'apps/api/src', 'apps/api/migrations', 'infra/iam-gateway'})
    support_paths = set()
    for tree in custody['supportTrees']:
        members = git(root, 'ls-tree', '-r', '--name-only', custody['source'] + ':' + tree['path']).decode().splitlines()
        need(tree['source'] == custody['source']
             and git(root, 'rev-parse', custody['source'] + ':' + tree['path']).decode().strip() == tree['gitTreeSha1']
             and len(members) == tree['recursiveFileCount']
             and [tree['path'] + '/' + p for p in members] == tree['filePaths'])
        support_paths.update(tree['filePaths'])
    need({e['path'] for e in entries} == primary | support_paths)
    expected = ''.join(e['fileSha256'] + '  ' + e['path'] + '\n' for e in entries).encode()
    checksum = custody['checksumManifest']
    need((root / checksum['path']).read_bytes() == expected and len(expected) == checksum['bytes']
         and hashlib.sha256(expected).hexdigest() == checksum['sha256'] and checksum['records'] == 161)
    mutations = [('source', 'sha'), ('source', 'tree'), ('localProof', 'sha256'),
                 ('installationSelected',), ('mailSent',), ('productionReady',),
                 ('publishedArtifactsQualifiedForSuccessor',)]
    for keys in mutations:
        altered = copy.deepcopy(value)
        owner = altered
        for key in keys[:-1]:
            owner = owner[key]
        owner[keys[-1]] = '0' * 40 if len(keys) > 1 else True
        try:
            validate(root, altered, tasks, verdict, clock)
        except (ValueError, subprocess.CalledProcessError):
            continue
        raise ValueError('round17_contradiction_not_refused')
    # Agreeing copies must still agree with the actual source and scope.
    summary_mutations = {'source': '0' * 40, 'tree': '0' * 40, 'pr': 1,
                         'status': 'UNSUPPORTED_COMPLETE', 'sourceAreas': 11,
                         'publishedArtifactsQualified': True,
                         'currentExecutionBatch': 'docs/old.md',
                         'installationSelected': True, 'productionReady': True}
    for key, replacement in summary_mutations.items():
        altered, copied_tasks, copied_verdict = copy.deepcopy([value, tasks, verdict])
        altered['summary'][key] = replacement
        copied_tasks['current_disposition']['latest_source_continuation'][key] = replacement
        copied_verdict['latestRound17Source'][key] = replacement
        try:
            validate(root, altered, copied_tasks, copied_verdict, clock)
        except ValueError:
            continue
        raise ValueError('round17_agreeing_false_summaries_not_refused')
    task_mutations = {'source': '0' * 40, 'evidence': 'docs/old.json',
                      'localResult': 'HOST_ACCEPTED', 'hostGateUnchanged': False}
    affected = {task_id for area in value['areas'] for task_id in area['taskIds']}
    for key, replacement in task_mutations.items():
        copied_tasks = copy.deepcopy(tasks)
        next(task for task in copied_tasks['tasks'] if task['id'] in affected)['latest_source_continuation'][key] = replacement
        try:
            validate(root, value, copied_tasks, verdict, clock)
        except ValueError:
            continue
        raise ValueError('round17_false_task_continuation_not_refused')
    return {'passed': True, 'source': value['source']['sha'], 'sourceAreas': 12,
            'status': value['source']['status'],
            'contradictionsRefused': len(mutations) + len(summary_mutations) + len(task_mutations),
            'candidatePrimaryToolFiles': 78, 'candidateUniqueSourceFiles': 161, 'candidateSupportTrees': 5,
            'installationSelected': False, 'hostAccepted': False, 'productionReady': False}
