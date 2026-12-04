#!/usr/bin/env python3
"""Exact R22 source/production-UI CI proof; no native archive or host gate."""
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import zipfile

BASE = 'a90c5ebec0b5ccc17540ad8162526fe3093bbf61'
RUNTIME = 'apps/web/app/style.css'
UI_SCRIPT = 'infra/scripts/ui-browser-smoke.mjs'
SCREENSHOTS = {*(f'home-{width}.png' for width in (360, 390, 412, 768, 1366, 1440)),
    'home-dark.png', 'account-loading.png', 'account-desktop.png', 'account-mobile.png', 'account-text-200.png'}
SOURCE_PATHS = {RUNTIME, UI_SCRIPT, 'docs/consumer-onboarding.md', 'docs/runbooks/reference-consumer-staging.md',
                'docs/runbooks/recovery.md', 'CURRENT-WORK.md', 'docs/production-readiness/round22-major-workflows.md'}


def require(value, message):
    if not value:
        raise ValueError(message)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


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
    phase, source, tree = binding['phase'], binding['source'], binding['tree']
    require(binding['contract'] == 'accesslobby.round22-source-binding.v1' and binding['base'] == BASE
            and phase in ('head', 'main') and all(re.fullmatch(r'[0-9a-f]{40}', v) for v in (source, tree)), 'exact source identities')
    require(git('rev-parse', source + '^{tree}').decode().strip() == tree, 'actual source tree')
    if phase == 'head':
        actual_ui_source = binding['syntheticCommit']
        raw = read('pr-commit-object.txt')
        require(hashlib.sha1(b'commit ' + str(len(raw)).encode() + b'\0' + raw).hexdigest() == actual_ui_source, 'original synthetic commit SHA')
        header = raw.split(b'\n\n', 1)[0].decode().splitlines()
        require([s[5:] for s in header if s.startswith('tree ')] == [tree]
                and [s[7:] for s in header if s.startswith('parent ')] == [BASE, source], 'synthetic PR tree/parents')
        lineage = binding['sourceLineage']
        require(lineage and lineage[-1] == source and git('rev-list', '--reverse', BASE + '..' + source).decode().splitlines() == lineage,
                'complete preserved source lineage')
        for parent, child in zip([BASE, *lineage], lineage):
            require(git('show', '-s', '--format=%P', child).decode().strip().split() == [parent], 'direct source parent')
        event = 'pull_request'
    else:
        actual_ui_source = source
        require(re.fullmatch(r'[0-9a-f]{40}', binding['headSource'])
                and git('show', '-s', '--format=%P', source).decode().strip().split() == [BASE, binding['headSource']]
                and git('rev-parse', binding['headSource'] + '^{tree}').decode().strip() == tree, 'actual main equal-tree merge')
        event = 'push'
    changed = git('diff', '--name-only', BASE, source).decode().splitlines()
    require(all(p in SOURCE_PATHS or p.startswith('docs/qa/round22-2026-12-04/') for p in changed), 'reviewed style/UI/docs scope only')
    require({RUNTIME, UI_SCRIPT} <= set(changed), 'actual web correction and focused browser coverage')
    runtime_changes = git('diff', '--name-only', BASE, source, '--', 'apps').decode().splitlines()
    require(runtime_changes == [RUNTIME], 'only application runtime style changed')
    original = git('show', BASE + ':' + RUNTIME)
    before = b'background: var(--text); color: #fff; font-weight: 700; }'
    after = b'background: var(--text); color: var(--bg); font-weight: 700; }'
    require(original.count(before) == 1 and git('show', source + ':' + RUNTIME) == original.replace(before, after, 1), 'exact focused skip-link inverse foreground correction')
    for path in ('apps/api', 'infra/keycloak', 'infra/iam-gateway', 'examples/reference-consumer', 'infra/operations', 'infra/private-iam',
                 'integrations/wordpress', '.github/workflows', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.gitattributes'):
        require(git('rev-parse', BASE + ':' + path) == git('rev-parse', source + ':' + path), 'unchanged qualified source/control ' + path)
    ui_source = git('show', source + ':' + UI_SCRIPT).decode()
    expected_groups = re.findall(r"await check\('([^']+)'", ui_source)
    expected_groups = [name for name in expected_groups if not name.startswith('automated WCAG checks')]
    require(len(expected_groups) == len(set(expected_groups)) == 15
            and "focused.contrast >= 4.5" in ui_source
            and "[['light', 'system'], ['dark', 'system'], ['light', 'dark'], ['dark', 'light']]" in ui_source,
            '15 focused production browser groups and all four theme choices')
    viewport_poll = """await page.waitForFunction(() => {
        const link = document.querySelector('.skip-link');
        if (!link || document.activeElement !== link) return false;
        const box = link.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && box.top >= 0 && box.left >= 0 &&
          box.right <= innerWidth && box.bottom <= innerHeight;
      }, undefined, { polling: 'raf', timeout: 5000 });"""
    require(ui_source.count(viewport_poll) == 1
            and 'assert(focused.focused && focused.visible && focused.contrast >= 4.5,' in ui_source,
            'bounded actual focused positive viewport observation and final unchanged threshold')
    original_failure = git('show', source + ':docs/qa/round22-2026-12-04/first-head-failure/failure-record.json')
    require(sha(original_failure) == 'b4594861185082e434226742c7ed8d756aaac317fc056d4ae5220b1fcabb561b'
            and json.loads(original_failure)['visibilityFailureCauseEstablished'] is False
            and sha(git('show', source + ':docs/qa/round22-2026-12-04/first-head-failure/archives/ui-refinement.zip'))
                == '2b1a49f4da749a77a954ad779ba3752081939a94efdaf29fcabf719fc9b5144c',
            'original failed head remains exact retained history with unknown visibility cause')

    runs = document('runs.json')['workflow_runs']
    run_ids = binding['runIds']
    require(len(runs) == 2 and {r['name'] for r in runs} == {'CI', 'Keycloak theme'}
            and {r['id'] for r in runs} == {run_ids['ci'], run_ids['theme']}
            and all(r['status'] == 'completed' and r['conclusion'] == 'success' for r in runs), 'both exact applicable workflows complete')
    query = document('run-query-receipt.json')
    require(query['tool'] == 'github.fetch_commit_workflow_runs' and query['repository'] == 'WB-DevWorld/AccessLobby'
            and query['commitSha'] == source and query['event'] == event and query['responseSha256'] == hashes['runs.json'], 'actual source-filtered API query')
    all_jobs = []
    for kind, names in [('ci', {'verify', 'iam-smoke', 'private-iam-console', 'native-postgres-inspection'}), ('theme', {'iam-theme'})]:
        jobs = document(kind + '-jobs.json')['jobs']
        require(len(jobs) == len(names) and {j['name'] for j in jobs} == names
                and {j['id'] for j in jobs} == set(binding['jobIds'][kind]), 'exact complete job set ' + kind)
        require(all(j['run_id'] == run_ids[kind] and j['status'] == 'completed' and j['conclusion'] == 'success'
                    and all(s['conclusion'] in ('success', 'skipped') for s in j['steps']) for j in jobs), 'successful steps ' + kind)
        all_jobs.extend(jobs)
    checkout = document('job-log-source-receipt.json')['jobs']
    require(len(checkout) == 5 and {j['jobId'] for j in checkout} == {j['id'] for j in all_jobs}, 'all five actual checkout receipts')
    require(all(j['checkoutCommit'] == actual_ui_source and re.fullmatch(r'[0-9a-f]{64}', j['decodedLogSha256'])
                and j['decodedLogBytes'] > 0 and actual_ui_source in j['originalCheckoutLine'] for j in checkout), 'actual per-job checkout source')
    verify_job = next(j for j in all_jobs if j['name'] == 'verify')
    verify_checkout = next(j for j in checkout if j['jobId'] == verify_job['id'])
    require(next(s for s in verify_job['steps'] if s['name'] == 'Verify refined production UI and native account actions')['conclusion'] == 'success', 'actual production UI step succeeded')
    metadata = document('ui-artifact-metadata.json')['artifacts']
    require(len(metadata) == 1, 'one original focused production UI artifact')
    artifact = metadata[0]
    require(artifact['id'] == binding['uiArtifactId'] and artifact['name'] == 'accesslobby-ui-refinement'
            and artifact['expired'] is False and artifact['workflow_run']['id'] == run_ids['ci']
            and artifact['workflow_run']['head_sha'] == source, 'actual source/run UI artifact')
    archive = read('archives/ui-refinement.zip')
    require(len(archive) == artifact['size_in_bytes'] and artifact['digest'] == 'sha256:' + sha(archive), 'original UI ZIP API digest and length')
    with zipfile.ZipFile(io.BytesIO(archive)) as opened:
        require(len(opened.namelist()) == 12 and set(opened.namelist()) == {*SCREENSHOTS, 'report.json'}
                and opened.testzip() is None, 'complete original eleven screenshots and report')
        member = opened.read('report.json')
        for name in SCREENSHOTS:
            require(opened.read(name).startswith(b'\x89PNG\r\n\x1a\n'), 'original synthetic production screenshot ' + name)
    require(member == read('originals/ui-refinement-report.json') and json.loads(member) == {
        'fixture': 'Loopback-only synthetic identity API; not live IAM acceptance', 'failures': [], 'consoleErrors': []}, 'exact clean original UI report')
    receipt = document('ui-log-receipt.json')
    require(receipt['source'] == source and receipt['actualUiSource'] == actual_ui_source and receipt['jobId'] == verify_job['id']
            and receipt['uiScriptSha256'] == sha(ui_source.encode()) and receipt['styleCssSha256'] == sha(git('show', source + ':' + RUNTIME))
            and re.fullmatch(r'[0-9a-f]{64}', receipt['decodedLogSha256'])
            and receipt['decodedLogSha256'] == verify_checkout['decodedLogSha256']
            and type(receipt['decodedLogBytes']) is int and receipt['decodedLogBytes'] == verify_checkout['decodedLogBytes'],
            'actual production UI log source/input hashes and exact verify-job decoded bytes')
    lines = receipt['originalGroupPassLines']
    require(len(lines) == 15 and all(line.endswith('Z PASS ' + name) for line, name in zip(lines, expected_groups)), 'all fifteen original same-step PASS observations')
    require('Run node infra/scripts/ui-browser-smoke.mjs' in receipt['originalStepStartLine']
            and receipt['originalSuccessLine'].endswith('Z Production UI browser smoke passed. Screenshots and report: artifacts/ui-refinement'), 'one actual production browser step completed')
    return {'contract': 'accesslobby.round22-source-qualification.v1', 'passed': True, 'phase': phase,
        'source': source, 'tree': tree, 'base': BASE, 'actualUiSource': actual_ui_source, 'applicableJobsPassed': 5,
        'sourceUiBrowserGroupsPassed': 15, 'sourceUiArchiveOriginalVerified': True, 'uiArtifactId': artifact['id'],
        'uiArchiveSha256': sha(archive), 'uiReportSha256': sha(member),
        'uiScriptSha256': sha(ui_source.encode()), 'styleCssSha256': sha(git('show', source + ':' + RUNTIME)),
        'onlyWebRuntimeStyleChanged': True, 'unchangedToolAndEngineBytesVerified': True,
        'boundedFocusedViewportPollingSourceVerified': True, 'focusedViewportPollingTimeoutMs': 5000,
        'originalFirstHeadFailurePreserved': True, 'originalFirstHeadVisibilityCauseEstablished': False,
        'headQualified': phase == 'head', 'mainQualified': phase == 'main', 'toolBundleRequalified': False,
        'newNativeArchiveQualificationClaimed': False, 'webPublishedArtifactQualified': False,
        'wordpressFreshlyQualified': False, 'privateOperatorSixFreshlyQualified': False,
        'hostInstallationAccepted': False, 'liveApi8fCompatibilityAccepted': False, 'mixedDeploymentCompatibilityAccepted': False,
        'operatorToolInstallationSelected': False, 'applicationReleaseSelected': False, 'iamImageSelected': False,
        'physicalDeviceAccepted': False, 'databaseRestored': False, 'productionReady': False, 'liveChanges': False,
        'scope': 'exact_source_five_ci_jobs_and_compiled_production_ui_only', 'evidenceSha256': hashes}


if __name__ == '__main__':
    print(json.dumps(verify(sys.argv[1], sys.argv[2]), indent=2))
