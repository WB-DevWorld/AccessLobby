#!/usr/bin/env python3
"""Observe the resolved OCI child separately; retain ORIGINAL F5 comparisons."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import uuid

sys.dont_write_bytecode = True
import ci_deployment_inspection as fixture
from ops_core import OpsError, bounded, run_tool, secure_path, timestamp

ROOT = Path(__file__).resolve().parents[2]
SOURCE = 'f5c86cfbea3b36bca16be7e75dd076d540cfe9cb'
TREE = '5e9b63caf8aa6677524bdd80a27b832dd16e888e'
BRANCH = 'refs/heads/diagnose/round16-resolved-platform-20261202'
FILES = ['.github/workflows/diagnose-published-inspection.yml', 'infra/operations/diagnose_published_inspection.py']
PINS = {'ci_deployment_inspection.py': '9d42de2b0e14c2eaa29235a1a58e886fbda94969bf9da0acecfd4a8fe28a5e12',
        'inspect_deployment.py': '10fa1436705ea9da9a60a495abdb6fd9ec6710fc1b4335daa6f12c6bd8d99bc4',
        'ops_core.py': '78fa232b818ad37b0ed9af5fd2a64cf39f4efe9ceddd0c27280346a357e371ad'}
REPORT_SHA = '6ae7bd9eb90fe73ed2853f211b3f963c715c53c30b5c41d04698e9fdcc1a7f59'
inspection = fixture.inspection
# Docker's CLI template input is the API JSON map; OCI descriptor fields are
# lower-case. Read only the child digest/platform, never annotations or Env.
RESOLVED = ('{"id":{{json .Id}},"imageId":{{json .Image}},"imageRef":{{json .Config.Image}},'
            '"descriptorPresent":{{if index . "ImageManifestDescriptor"}}true{{else}}false{{end}},'
            '"manifestDigest":{{with index . "ImageManifestDescriptor"}}{{json (index . "digest")}}{{else}}null{{end}},'
            '"manifestOs":{{with index . "ImageManifestDescriptor"}}{{with index . "platform"}}{{json (index . "os")}}{{else}}null{{end}}{{else}}null{{end}},'
            '"manifestArchitecture":{{with index . "ImageManifestDescriptor"}}{{with index . "platform"}}{{json (index . "architecture")}}{{else}}null{{end}}{{else}}null{{end}}}')


def resolved_observation(raw, found):
    value = inspection.exact(inspection.parse(raw), ['id', 'imageId', 'imageRef', 'descriptorPresent',
                                                    'manifestDigest', 'manifestOs', 'manifestArchitecture'])
    if (any(value[k] != found[k] for k in ('id', 'imageId', 'imageRef'))
            or type(value['descriptorPresent']) is not bool
            or (value['manifestDigest'] is not None and
                (not isinstance(value['manifestDigest'], str) or not inspection.DIGEST.fullmatch(value['manifestDigest'])))
            or any(value[k] is not None and (not isinstance(value[k], str) or
                   not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,63}', value[k]))
                   for k in ('manifestOs', 'manifestArchitecture'))
            or (not value['descriptorPresent'] and any(value[k] is not None for k in
                                                       ('manifestDigest', 'manifestOs', 'manifestArchitecture')))):
        raise OpsError('bounded_owned_resolved_projection_required')
    return {k: value[k] for k in ('descriptorPresent', 'manifestDigest', 'manifestOs', 'manifestArchitecture')}


def git(*args):
    return run_tool(['git', '-C', str(ROOT), *args], timeout=15).decode().strip()


def context():
    expected = {'GITHUB_ACTIONS': 'true', 'CI': 'true', 'RUNNER_ENVIRONMENT': 'github-hosted',
                'RUNNER_OS': 'Linux', 'GITHUB_REPOSITORY': 'WB-DevWorld/AccessLobby',
                'GITHUB_EVENT_NAME': 'push', 'GITHUB_REF': BRANCH}
    if any(os.environ.get(k) != v for k, v in expected.items()):
        raise OpsError('exact_github_diagnostic_push_required')
    head = git('rev-parse', 'HEAD')
    if (head != os.environ.get('GITHUB_SHA') or git('rev-parse', 'HEAD^') != SOURCE
            or git('rev-parse', SOURCE + '^{tree}') != TREE
            or sorted(git('diff', '--name-only', SOURCE, 'HEAD').splitlines()) != FILES
            or git('status', '--porcelain', '--untracked-files=normal')):
        raise OpsError('exact_two_file_diagnostic_successor_required')
    for name, digest in PINS.items():
        path = 'infra/operations/' + name
        raw = (ROOT / path).read_bytes()
        selected = run_tool(['git', '-C', str(ROOT), 'show', SOURCE + ':' + path], timeout=15)
        if raw != selected or hashlib.sha256(raw).hexdigest() != digest:
            raise OpsError('original_f5_helper_bytes_required')
    return head


@bounded(900)
def execute(audit_path, output):
    head = context()
    audit_path, output = Path(audit_path), Path(output)
    if audit_path.is_symlink() or audit_path.stat().st_size != 134717:
        raise OpsError('exact_original_f5_audit_required')
    raw = audit_path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != REPORT_SHA:
        raise OpsError('exact_original_f5_audit_required')
    secure_path(audit_path, private=False)
    release = fixture.projection(inspection.parse(raw), SOURCE, TREE)
    if output != ROOT / 'artifacts/f5-resolved-platform-diagnostic' or output.exists() or output.is_symlink():
        raise OpsError('new_diagnostic_output_required')
    output.mkdir(mode=0o700, parents=True)
    docker = str(Path(shutil.which('docker') or '/missing-docker').resolve())
    secure_path(docker, private=False)
    temporary = secure_path(os.environ['RUNNER_TEMP'], private=False, directory=True)
    tool_env = {}
    config = Path(os.environ.get('DOCKER_CONFIG', str(Path.home() / '.docker')))
    if config.exists():
        secure_path(config, private=False, directory=True)
        tool_env['DOCKER_CONFIG'] = str(config)
    def command(*args, timeout=30):
        return run_tool([docker, *args], timeout=timeout, env=tool_env, output_limit=1024 * 1024)
    token = uuid.uuid4().hex
    projects = {'main': 'al-inspect-' + token[:20], 'consumer': 'al-consumer-' + token[:20]}
    names = {'/al-inspect-' + token[:20] + '-' + role:
             (projects['consumer'] if role == 'reference-consumer' else projects['main'],
              'consumer' if role == 'reference-consumer' else role) for role in inspection.ROLES}
    def labelled():
        ids = command('container', 'ls', '--all', '--quiet', '--no-trunc',
                      '--filter=label=' + fixture.LABEL + '=' + token).decode().split()
        if len(ids) > 5 or len(set(ids)) != len(ids) or any(not inspection.CONTAINER.fullmatch(i) for i in ids):
            raise OpsError('owned_container_listing_invalid')
        return ids
    report = {'contract': 'accesslobby.f5-resolved-platform-diagnostic.v1', 'diagnosticOnly': True,
              'diagnosticHead': head, 'diagnosticEvent': 'push', 'source': SOURCE, 'tree': TREE,
              'originalAuditRun': 46962236809, 'originalAuditArtifact': 15650336367,
              'originalAuditReportSha256': REPORT_SHA, 'originalAuditReportBytes': len(raw),
              'startedAt': timestamp(), 'collected': False, 'comparisonPassed': None, 'passed': False,
              'inspectionQualificationAccepted': False, 'applicationReleaseSelected': False,
              'hostRolloutAccepted': False, 'liveChanges': False, 'productionReady': False,
              'cleanup': {'passed': False, 'containersRemoved': 0, 'newImageReferencesRemoved': 0}}
    private = fixture.PrivateInputs(temporary)
    added, phase, role = [], 'initial-owned-list', None
    try:
        if labelled(): raise OpsError('fresh_owned_fixture_required')
        try:
            version = inspection.parse(command('version', '--format={{json .Server.Version}}'))
            report['dockerServerVersion'] = version if isinstance(version, str) and re.fullmatch(r'[0-9][0-9A-Za-z.+-]{0,79}', version) else 'UNKNOWN'
        except (OpsError, ValueError, TypeError):
            report['dockerServerVersion'] = 'UNKNOWN'
        try:
            drivers = inspection.parse(command('info', '--format={{json .DriverStatus}}'))
            report['storageDriverDiagnosticAvailable'] = isinstance(drivers, list)
            report['storageDriverTypes'] = [r[1] for r in (drivers if isinstance(drivers, list) else []) if isinstance(r, list) and len(r) == 2 and r[0] == 'driver-type' and r[1] == 'io.containerd.snapshotter.v1']
        except (OpsError, ValueError, TypeError):
            report.update(storageDriverTypes=[], storageDriverDiagnosticAvailable=False)
        for role in inspection.ROLES:
            ref, name = release['published'][role], '/al-inspect-' + token[:20] + '-' + role
            project, service = names[name]
            phase = 'image-presence'
            try: command('image', 'inspect', '--format={{.Id}}', ref)
            except OpsError as error:
                if error.code != 'operation_command_failed': raise
                added.append(ref)
            phase = 'image-pull'; command('pull', '--platform=linux/amd64', ref, timeout=180)
            args = ['create', '--pull=never', '--name=' + name[1:], '--label=' + fixture.LABEL + '=' + token,
                    '--label=com.docker.compose.project=' + project, '--label=com.docker.compose.service=' + service,
                    '--read-only', '--network=none', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--no-healthcheck']
            if role in {'api', 'web'}: args.append('--env=GIT_SHA=' + SOURCE)
            args += ['--entrypoint=node', ref, '-e', 'setInterval(()=>{},1000)'] if role in {'api', 'web', 'reference-consumer'} else ['--entrypoint=/bin/sh', ref, '-c', 'while :; do sleep 30; done']
            phase = 'container-create'; created = command(*args).decode().strip()
            if not inspection.CONTAINER.fullmatch(created): raise OpsError('owned_container_creation_invalid')
            phase = 'container-start'; command('container', 'start', created)
        if len(labelled()) != 5: raise OpsError('five_owned_containers_required')
        with private as work:
            package, pins = work / 'package.json', work / 'pins.json'
            fixture.write(package, release)
            fixture.write(pins, {'contract': inspection.DURABLE, 'provenance': 'operator-supplied-private-file',
                                'images': dict(release['published']), 'sources': {'api': SOURCE, 'web': SOURCE}})
            plan = inspection.validate_plan({'contract': inspection.INPUT, 'qualified_package': str(package), 'docker': docker,
                'main_project': projects['main'], 'consumer_project': projects['consumer'],
                'components': {r: {'selection': 'candidate'} for r in inspection.ROLES},
                'durable_pins': str(pins), 'output': str(work / 'positive.json')})
            selected, identities = inspection.validate_release(inspection.parse(inspection.read_private(package)))
            durable, observed = inspection.load_durable(pins), {}
            for role in inspection.ROLES:
                phase = 'original-f5-observe'
                project, service = names['/al-inspect-' + token[:20] + '-' + role]
                observed[role] = inspection.observe(docker, project, service, role)
            phase, role = 'original-f5-assess', None
            positive = inspection.assess(plan, selected, identities, durable, observed)
            report['originalPositive'] = positive
            report['observations'] = {r: {k: v[k] for k in ('imageRef', 'imageId', 'state', 'health', 'os', 'architecture', 'observedSource')} for r, v in observed.items()}
            report['comparisonPassed'] = positive['passed'] is True
            report['resolvedPlatformObservations'] = {}
            for role in inspection.ROLES:
                phase = 'resolved-platform-projection'
                found = observed[role]
                fixture.owned_container(inspection.parse(command('container', 'inspect', '--format',
                    fixture.CLEANUP_FORMAT, found['id'])), token, names)
                resolved = resolved_observation(command('container', 'inspect', '--format', RESOLVED, found['id']), found)
                check = inspection.parse(command('container', 'inspect', '--format', inspection.INSPECT, found['id']))
                if check != {k: found[k] for k in ('id', 'project', 'service', 'imageRef', 'imageId',
                                                 'state', 'health', 'startedAt', 'restartCount')}:
                    raise OpsError('owned_container_changed_during_resolved_projection')
                report['resolvedPlatformObservations'][role] = resolved
            report['collected'] = True
    except Exception as error:
        report['reason'] = error.code if isinstance(error, OpsError) else 'owned_diagnostic_failed'
        report['failure'] = fixture.failure_context(error, phase, role)
    finally:
        try:
            ids = labelled()
            for container in ids:
                fixture.owned_container(inspection.parse(command('container', 'inspect', '--format', fixture.CLEANUP_FORMAT, container)), token, names)
            if ids: command('container', 'rm', '--force', *ids)
            if labelled(): raise OpsError('owned_container_cleanup_failed')
            report['cleanup']['containersRemoved'] = len(ids)
            for ref in added:
                command('image', 'rm', ref); report['cleanup']['newImageReferencesRemoved'] += 1
            report['cleanup'].update(passed=private.removed() and not private.cleanup_failed,
                privateInputsRemoved=private.removed(), privateInputsCleanupFailed=private.cleanup_failed)
        except Exception as error:
            report['cleanup'].update(passed=False, failure=fixture.failure_context(error, 'owned-cleanup'))
        report['passed'] = report['collected'] and report['cleanup']['passed']
        report['completedAt'] = timestamp(); fixture.write(output / 'report.json', report)
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--audit', required=True); parser.add_argument('--output', required=True)
    args = parser.parse_args()
    try:
        result = execute(args.audit, args.output)
        print(json.dumps({k: result[k] for k in ('contract', 'passed', 'collected', 'comparisonPassed', 'cleanup', 'liveChanges', 'productionReady')}))
        raise SystemExit(0 if result['passed'] else 1)
    except OpsError as error:
        print(json.dumps({'contract': 'accesslobby.f5-resolved-platform-diagnostic.v1', 'passed': False, 'reason': error.code}))
        raise SystemExit(1)
