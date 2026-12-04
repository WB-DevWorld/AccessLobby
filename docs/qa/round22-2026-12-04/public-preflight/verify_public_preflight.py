#!/usr/bin/env python3
"""Offline replay of one preserved public preflight; no endpoint or test runs."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import zipfile

CONTRACT = 'accesslobby.round22-public-preflight-verification.v1'
SOURCE = 'a90c5ebec0b5ccc17540ad8162526fe3093bbf61'
RUN, JOB, ARTIFACT = 47416232669, 145332578706, 15884446692
ZIP_SHA = '348726fa49a3316a9483412a699343b9d670608f76239b83ff1d0ce34edceacc'
LOG_SHA = '6b577aa85bc0a193b2d40b6d12aab2b328c25354afebda8eacfd6ab23d580276'
REPORT_SHA = '705c382d47cb2c7a7cb29f97a4c90563309c78735094f11e3153e749ff71f6c4'
SOURCES = [
    ('.github/workflows/staging-preflight.yml', 'source/staging-preflight.yml',
     '0e449dfdfb2a2d10aa8ad201d6995c4b9d4b128a', '79ea49f96dd3a6d391ab66bc9b84c62d78f1735e8d5edbfab7265338b80a81be'),
    ('infra/scripts/staging_preflight.py', 'source/staging_preflight.py',
     '8f50daf2ee0e8c5f949459a49d98f392e722e8e7', 'f9e0d340eff00dc24067209a562b838276d57ad575c7e570ca5f8385773cc74d'),
]
CHECKS = {'web.home': 200, 'api.live': 200, 'api.ready': 200, 'api.unauthenticated_me': 401,
          'issuer.discovery': 200, 'issuer.jwks': 200, 'gateway.denies_root': 404,
          'gateway.denies_admin': 404, 'gateway.denies_master': 404,
          'gateway.denies_metrics': 404, 'gateway.denies_health': 404}


def require(condition, label):
    if not condition:
        raise ValueError('public_preflight_' + label)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def read(evidence, name, maximum=1024 * 1024):
    path = evidence / name
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_size <= maximum, 'regular_bounded_input_required')
    raw = path.read_bytes()
    require(len(raw) == info.st_size and len(raw) <= maximum, 'input_size_changed')
    return raw


def parsed(raw):
    def unique(pairs):
        result = dict(pairs)
        require(len(result) == len(pairs), 'duplicate_json_field')
        return result
    return json.loads(raw, object_pairs_hook=unique,
                      parse_constant=lambda _: (_ for _ in ()).throw(ValueError('public_preflight_nonfinite_json')))


def git_bytes(repository, object_name):
    # Missing objects fail; a partial clone must never fetch during this replay.
    environment = {'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'LANG': 'C',
                   'GIT_NO_LAZY_FETCH': '1', 'GIT_OPTIONAL_LOCKS': '0', 'GIT_CONFIG_NOSYSTEM': '1'}
    return subprocess.check_output(['git', 'cat-file', 'blob', object_name], cwd=repository,
                                   env=environment, stderr=subprocess.DEVNULL, timeout=10)


def verify(repository, evidence):
    repository, evidence = Path(repository), Path(evidence)
    source_rows = []
    for original, local, blob, sha in SOURCES:
        raw = read(evidence, local, 65536)
        require(digest(raw) == sha, 'source_sha_mismatch')
        require(hashlib.sha1(b'blob ' + str(len(raw)).encode() + b'\0' + raw).hexdigest() == blob,
                'source_git_blob_mismatch')
        require(raw == git_bytes(repository, SOURCE + ':' + original), 'repository_source_mismatch')
        source_rows.append({'path': original, 'gitBlob': blob, 'sha256': sha})

    run = parsed(read(evidence, 'run-api-original.json'))
    require(run.get('id') == RUN and run.get('head_sha') == SOURCE and run.get('head_branch') == 'main'
            and run.get('event') == 'workflow_dispatch' and type(run.get('run_attempt')) is int and run['run_attempt'] == 1
            and run.get('status') == 'completed' and run.get('conclusion') == 'success'
            and run.get('path') == '.github/workflows/staging-preflight.yml', 'run_binding_mismatch')
    jobs = parsed(read(evidence, 'jobs-api-original.json'))
    require(type(jobs.get('total_count')) is int and jobs['total_count'] == 1
            and isinstance(jobs.get('jobs'), list) and len(jobs['jobs']) == 1,
            'unique_job_required')
    job = jobs['jobs'][0]
    require(job.get('id') == JOB and job.get('run_id') == RUN and job.get('head_sha') == SOURCE
            and type(job.get('run_attempt')) is int and job['run_attempt'] == 1 and job.get('name') == 'preflight'
            and job.get('status') == 'completed' and job.get('conclusion') == 'success', 'job_binding_mismatch')
    steps = job.get('steps')
    require(isinstance(steps, list) and all(isinstance(step, dict) and isinstance(step.get('name'), str) for step in steps),
            'steps_invalid')
    require(len({step['name'] for step in steps}) == len(steps), 'duplicate_step')
    steps = {step['name']: step for step in steps}
    for name, conclusion in [('Run actions/checkout@v4', 'success'), ('Check public staging endpoints', 'success'),
                              ('Check public PWA HTTP boundary', 'skipped'), ('Run actions/upload-artifact@v4', 'success')]:
        require(steps.get(name, {}).get('status') == 'completed'
                and steps[name].get('conclusion') == conclusion, 'step_scope_mismatch')

    api = parsed(read(evidence, 'artifacts-api-original.json'))
    require(type(api.get('total_count')) is int and api['total_count'] == 1
            and isinstance(api.get('artifacts'), list) and len(api['artifacts']) == 1,
            'unique_artifact_required')
    artifact = api['artifacts'][0]
    require(artifact.get('id') == ARTIFACT and artifact.get('name') == 'accesslobby-staging-preflight'
            and artifact.get('expired') is False and artifact.get('size_in_bytes') == 497
            and artifact.get('digest') == 'sha256:' + ZIP_SHA
            and artifact.get('workflow_run', {}).get('id') == RUN
            and artifact['workflow_run'].get('head_sha') == SOURCE, 'artifact_binding_mismatch')
    archive = read(evidence, 'accesslobby-staging-preflight-original.zip', 65536)
    require(len(archive) == 497 and digest(archive) == ZIP_SHA, 'original_zip_digest_mismatch')
    report_raw = read(evidence, 'report.json', 65536)
    with zipfile.ZipFile(evidence / 'accesslobby-staging-preflight-original.zip') as zipped:
        require(zipped.namelist() == ['report.json'] and zipped.getinfo('report.json').file_size == 1541,
                'zip_member_scope_mismatch')
        require(zipped.read('report.json') == report_raw, 'original_report_member_mismatch')
    require(len(report_raw) == 1541 and digest(report_raw) == REPORT_SHA, 'original_report_digest_mismatch')
    report = parsed(report_raw)
    require(report.get('passed') is True and 'expectedSha' in report and report['expectedSha'] is None,
            'expected_source_not_unpinned')
    checks = report.get('checks')
    require(isinstance(checks, list) and len(checks) == 11
            and all(isinstance(item, dict) and isinstance(item.get('name'), str) for item in checks), 'check_shape_invalid')
    require(len({item['name'] for item in checks}) == 11 and {item['name'] for item in checks} == set(CHECKS),
            'exact_eleven_checks_required')
    checks = {item['name']: item for item in checks}
    for name, expected in CHECKS.items():
        item = checks[name]
        require(item.get('passed') is True and type(item.get('status')) is int and item['status'] == expected
                and type(item.get('durationMs')) is int and item['durationMs'] >= 0, 'check_result_mismatch')
    live, ready = checks['api.live'].get('version'), checks['api.ready'].get('version')
    require(isinstance(live, str) and isinstance(ready, str) and re.fullmatch(r'[0-9a-f]{40}', live)
            and re.fullmatch(r'[0-9a-f]{40}', ready) and live == ready, 'health_version_invalid_or_different')
    require(checks['issuer.discovery'].get('issuerMatched') is True
            and type(checks['issuer.jwks'].get('keyCount')) is int and checks['issuer.jwks']['keyCount'] == 2,
            'discovery_jwks_mismatch')

    log_raw = read(evidence, 'job-145332578706-original-returned.log', 65536)
    require(len(log_raw) == 17514 and digest(log_raw) == LOG_SHA, 'original_returned_log_digest_mismatch')
    log = log_raw.decode('utf-8')
    require(re.search(r'\[command\]/usr/bin/git log -1 --format=%H\n[^\n]* ' + SOURCE + r'\n', log),
            'checkout_log_mismatch')
    require('python3 infra/scripts/staging_preflight.py "${args[@]}"' in log, 'script_execution_log_missing')
    for name, value in {'EXPECTED_SHA': '', 'INCLUDE_CONSUMER': 'false', 'CHECK_AUTH_PAGES': 'false',
                        'CONSUMER_HOME_SAMPLES': '1', 'CHECK_CONSUMER_HEALTH': 'false'}.items():
        require(re.search(r'Z   ' + name + r': ' + re.escape(value) + r'\n', log), 'dispatch_input_scope_mismatch')
    require('SHA256 digest of uploaded artifact zip is ' + ZIP_SHA in log
            and 'Artifact ID ' + str(ARTIFACT) in log, 'upload_log_binding_mismatch')
    plain_log = '\n'.join(re.sub(r'^\d{4}-\d\d-\d\dT[^ ]+Z ', '', line) for line in log.splitlines())
    require(report_raw.decode('utf-8').rstrip('\n') in plain_log, 'stdout_report_differs_from_original_member')

    # These scope limits follow the exact source, logged inputs and check set.
    # Neither the old summary nor a previous verification output is read.
    return {'contract': CONTRACT, 'passed': True, 'toolSource': SOURCE, 'runId': RUN, 'attempt': 1,
            'jobId': JOB, 'artifactId': ARTIFACT, 'observedApiSource': live, 'checksPassed': len(checks),
            'expectedSourcePinned': False, 'reportedCheckedAt': report['checkedAt'],
            'publicStepStartedAt': steps['Check public staging endpoints']['started_at'],
            'publicStepCompletedAt': steps['Check public staging endpoints']['completed_at'],
            'sourceRows': source_rows, 'originalZipSha256': ZIP_SHA, 'originalReportSha256': REPORT_SHA,
            'originalReturnedLogSha256': LOG_SHA, 'separateHttpLogTransferBytesAvailable': False,
            'publicSourceAttested': False, 'webSourceAttested': False, 'privateRuntimeInventoryRead': False,
            'iamEngineVersionRead': False, 'humanAuthenticationRun': False, 'consumerChecked': False,
            'consumerHealthChecked': False, 'authPagesChecked': False, 'pwaChecked': False, 'installedCandidateAccepted': False,
            'imageAttested': False, 'privateRuntimeAccepted': False, 'mailAction': False, 'providerAction': False,
            'mailOrProviderAction': False, 'historicalDenialRecordsModified': False, 'productionReady': False}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repository', type=Path, required=True)
    parser.add_argument('--evidence', type=Path, required=True)
    arguments = parser.parse_args()
    print(json.dumps(verify(arguments.repository, arguments.evidence), indent=2, sort_keys=True))
