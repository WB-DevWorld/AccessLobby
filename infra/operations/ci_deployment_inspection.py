#!/usr/bin/env python3
"""CI-only collector proof on five owned containers at actual published refs.

The programs are deliberately inert and have no healthcheck/network. This
qualifies Docker projections and comparisons, not an application deployment.
The published image audit and its original artifact remain unchanged.
"""
import argparse
import copy
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
import uuid

import inspect_deployment as inspection
from ops_core import OpsError, bounded, run_tool, secure_path, timestamp

CONTRACT = 'accesslobby.deployment-inspection-ci.v1'
LABEL = 'accesslobby.deployment-inspection-fixture'
ROOT = Path(__file__).resolve().parents[2]
CLEANUP_FORMAT = ('{"id":{{json .Id}},"name":{{json .Name}},'
                  '"owner":{{json (index .Config.Labels "accesslobby.deployment-inspection-fixture")}},'
                  '"project":{{json (index .Config.Labels "com.docker.compose.project")}},'
                  '"service":{{json (index .Config.Labels "com.docker.compose.service")}}}')


def context(source):
    if (os.environ.get('GITHUB_ACTIONS') != 'true' or os.environ.get('CI') != 'true'
            or os.environ.get('RUNNER_ENVIRONMENT') != 'github-hosted' or os.environ.get('RUNNER_OS') != 'Linux'
            or os.environ.get('GITHUB_REPOSITORY') != 'WB-DevWorld/AccessLobby'
            or os.environ.get('GITHUB_EVENT_NAME') != 'workflow_run'
            or not isinstance(source, str) or not inspection.SHA.fullmatch(source)):
        raise OpsError('github_owned_published_fixture_required')
    actual = run_tool(['git', '-C', str(ROOT), 'rev-parse', 'HEAD'], timeout=10).decode().strip()
    if actual != source:
        raise OpsError('exact_published_source_checkout_required')
    return run_tool(['git', '-C', str(ROOT), 'rev-parse', 'HEAD^{tree}'], timeout=10).decode().strip()


def projection(audit, source, tree):
    if (not isinstance(audit, dict) or audit.get('contract') != 'accesslobby.published-container-image-audit.v1'
            or audit.get('passed') is not True or audit.get('sourceCommit') != source
            or audit.get('vulnerabilityCoverageComplete') is not True
            or audit.get('publication', {}).get('sourceSha') != source
            or audit.get('publication', {}).get('repository') != 'WB-DevWorld/AccessLobby'):
        raise OpsError('actual_successful_published_audit_required')
    mapping = audit.get('publishedImageMapping')
    if not isinstance(mapping, list) or len(mapping) != 5:
        raise OpsError('five_published_image_identities_required')
    value = {'source': source, 'tree': tree,
             'published': {item['role']: item['publishedReference'] for item in mapping},
             'imageIdentities': copy.deepcopy(mapping)}
    inspection.validate_release(value)
    return value


def owned_container(item, token, names):
    if (not isinstance(item, dict) or set(item) != {'id', 'name', 'owner', 'project', 'service'}
            or not isinstance(item['id'], str) or not inspection.CONTAINER.fullmatch(item['id'])
            or item['owner'] != token or item['name'] not in names
            or (item['project'], item['service']) != names[item['name']]):
        raise OpsError('owned_cleanup_identity_required')
    return item['id']


def write(path, value):
    with path.open('x') as stream:
        path.chmod(0o600)
        json.dump(value, stream, sort_keys=True, separators=(',', ':'), allow_nan=False)
        stream.write('\n')


class PrivateInputs:
    """Observe cleanup independently of whether the comparison body succeeded."""
    def __init__(self, parent):
        self.parent, self.path, self.owner = parent, None, None
        self.cleanup_failed = False

    def __enter__(self):
        self.owner = tempfile.TemporaryDirectory(prefix='al-deployment-inputs-', dir=self.parent)
        self.path = Path(self.owner.name)
        return self.path

    def __exit__(self, kind, error, traceback):
        try:
            self.owner.cleanup()
        except Exception:
            self.cleanup_failed = True
            if error is None:
                raise OpsError('owned_private_input_cleanup_failed')
        return False

    def removed(self):
        if self.path is None:
            return True
        try:
            self.path.lstat()
        except FileNotFoundError:
            return True
        except OSError:
            return False
        return False


def failure_context(error, phase, role=None):
    value = {'phase': phase, **inspection.failure_context(error)}
    if 'component' not in value and role in inspection.ROLES:
        value['component'] = role
    return value


@bounded(900)
def execute(source, audit_path, output):
    tree = context(source)
    audit_path = Path(audit_path)
    expected = ROOT / 'artifacts/published-container-image-audit/report.json'
    if audit_path.absolute() != expected or audit_path.is_symlink():
        raise OpsError('exact_published_audit_path_required')
    secure_path(audit_path, private=False)
    if audit_path.stat().st_size > 4 * 1024 * 1024:
        raise OpsError('published_audit_budget_exceeded')
    release = projection(inspection.parse(audit_path.read_bytes()), source, tree)
    output = Path(output)
    if output.absolute() != ROOT / 'artifacts/deployment-inspection' or output.exists() or output.is_symlink():
        raise OpsError('new_separate_fixture_output_required')
    output.mkdir(mode=0o700)
    docker = str(Path(shutil.which('docker') or '/missing-docker').resolve())
    secure_path(docker, private=False)
    temporary = secure_path(os.environ['RUNNER_TEMP'], private=False, directory=True)
    token = uuid.uuid4().hex
    projects = {'main': 'al-inspect-' + token[:20], 'consumer': 'al-consumer-' + token[:20]}
    names = {}
    for role in inspection.ROLES:
        project = projects['consumer'] if role == 'reference-consumer' else projects['main']
        service = 'consumer' if role == 'reference-consumer' else role
        names['/al-inspect-' + token[:20] + '-' + role] = (project, service)
    tool_env = {}
    config = Path(os.environ.get('DOCKER_CONFIG', str(Path.home() / '.docker')))
    if config.exists():
        secure_path(config, private=False, directory=True)
        tool_env['DOCKER_CONFIG'] = str(config)

    def command(*args, timeout=30):
        return run_tool([docker, *args], timeout=timeout, env=tool_env, output_limit=1024 * 1024)

    def labelled():
        raw = command('container', 'ls', '--all', '--quiet', '--no-trunc', '--filter=label=' + LABEL + '=' + token)
        ids = raw.decode().split()
        if len(ids) > 5 or len(set(ids)) != len(ids) or any(not inspection.CONTAINER.fullmatch(i) for i in ids):
            raise OpsError('owned_container_listing_invalid')
        return ids

    report = {'contract': CONTRACT, 'passed': False, 'source': source, 'tree': tree,
              'startedAt': timestamp(), 'scope': 'five owned inert published-image containers in GitHub-hosted CI only',
              'positiveComparisonPassed': False, 'durableDriftRefused': False,
              'runtimeIdentityDriftRefused': False, 'wrongPlatformManifestRefused': False,
              'wrongRolePublicationRefused': False, 'preservedScopeRemainsUnqualified': False,
              'configBytesReadBack': False, 'applicationProgramBehaviorVerified': False,
              'durableStateReadbackAccepted': False, 'hostRolloutAccepted': False,
              'liveChanges': False, 'productionReady': False,
              'cleanup': {'passed': False, 'containersRemoved': 0, 'newImageReferencesRemoved': 0}}
    added_images, primary = [], None
    private_inputs = PrivateInputs(temporary)
    phase, role = 'initial-owned-list', None
    try:
        if labelled():
            raise OpsError('fresh_owned_fixture_required')
        for role in inspection.ROLES:
            ref = release['published'][role]
            phase = 'image-presence'
            try:
                command('image', 'inspect', '--format={{.Id}}', ref)
            except OpsError as error:
                if error.code != 'operation_command_failed': raise
                added_images.append(ref)
            phase = 'image-pull'
            command('pull', '--platform=linux/amd64', ref, timeout=180)
            name = '/al-inspect-' + token[:20] + '-' + role
            project, service = names[name]
            args = ['create', '--pull=never', '--name=' + name[1:], '--label=' + LABEL + '=' + token,
                    '--label=com.docker.compose.project=' + project, '--label=com.docker.compose.service=' + service,
                    '--read-only', '--network=none', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--no-healthcheck']
            if role in {'api', 'web'}: args.append('--env=GIT_SHA=' + source)
            if role in {'api', 'web', 'reference-consumer'}:
                args.extend(['--entrypoint=node', ref, '-e', 'setInterval(()=>{},1000)'])
            else:
                args.extend(['--entrypoint=/bin/sh', ref, '-c', 'while :; do sleep 30; done'])
            phase = 'container-create'
            created = command(*args).decode().strip()
            if not inspection.CONTAINER.fullmatch(created):
                raise OpsError('owned_container_creation_invalid')
            phase = 'container-start'
            command('container', 'start', created)
        phase, role = 'created-owned-list', None
        if len(labelled()) != 5:
            raise OpsError('five_owned_containers_required')
        phase = 'private-inputs'
        with private_inputs as work:
            package, pins = work / 'package.json', work / 'pins.json'
            write(package, release)
            pin_value = {'contract': inspection.DURABLE, 'provenance': 'operator-supplied-private-file',
                         'images': dict(release['published']), 'sources': {'api': source, 'web': source}}
            write(pins, pin_value)
            plan = {'contract': inspection.INPUT, 'qualified_package': str(package), 'docker': docker,
                    'main_project': projects['main'], 'consumer_project': projects['consumer'],
                    'components': {role: {'selection': 'candidate'} for role in inspection.ROLES},
                    'durable_pins': str(pins), 'output': str(work / 'positive.json')}
            phase = 'positive-comparison'
            positive = inspection.inspect(plan)
            # Retain the sanitized comparison even when the assertion below
            # fails; private inputs and owned containers are still cleaned up.
            report['positive'] = positive
            if (positive['passed'] is not True or positive['configBytesReadBack'] is not False
                    or any(row['candidateRuntimeIdentityMatched'] is not True for row in positive['components'])):
                raise OpsError('actual_positive_comparison_failed')
            report['positiveComparisonPassed'] = True
            pin_value['sources']['web'] = '0' * 40
            pins.unlink(); write(pins, pin_value); plan['output'] = str(work / 'durable-drift.json')
            phase = 'durable-drift-comparison'
            drift = inspection.inspect(plan)
            if drift['passed'] is not False or {'role': 'web', 'code': 'supplied_durable_source_mismatch'} not in drift['failures']:
                raise OpsError('actual_durable_drift_not_refused')
            report['durableDriftRefused'] = True
            pin_value['sources']['web'] = source; pins.unlink(); write(pins, pin_value)
            invalid = copy.deepcopy(release)
            item = next(i for i in invalid['imageIdentities'] if i['role'] == 'api')
            item['manifest']['configDigest'] = 'sha256:' + '0' * 64
            if item['manifest']['kind'] == 'single-runtime-platform-index':
                item['manifest']['platformManifestDigest'] = 'sha256:' + '1' * 64
            else:
                wrong = 'ghcr.io/wb-devworld/accesslobby-api@sha256:' + '1' * 64
                invalid['published']['api'] = item['publishedReference'] = wrong
            package.unlink(); write(package, invalid); plan['output'] = str(work / 'identity-drift.json')
            phase = 'runtime-identity-comparison'
            changed = inspection.inspect(plan)
            if changed['passed'] is not False or {'role': 'api', 'code': 'runtime_identity_mismatch'} not in changed['failures']:
                raise OpsError('actual_runtime_identity_drift_not_refused')
            report['runtimeIdentityDriftRefused'] = True
            invalid = copy.deepcopy(release); invalid['imageIdentities'][0]['manifest']['platform'] = 'linux/arm64'
            package.unlink(); write(package, invalid)
            phase = 'wrong-platform-refusal'
            try: inspection.inspect(plan)
            except OpsError as error:
                if error.code != 'qualified_release_identity_invalid': raise
                report['wrongPlatformManifestRefused'] = True
            else: raise OpsError('wrong_platform_manifest_accepted')
            invalid = copy.deepcopy(release); invalid['published']['api'] = invalid['published']['web']
            package.unlink(); write(package, invalid)
            phase = 'wrong-role-refusal'
            try: inspection.inspect(plan)
            except OpsError as error:
                if error.code != 'role_bound_immutable_image_required': raise
                report['wrongRolePublicationRefused'] = True
            else: raise OpsError('wrong_role_publication_accepted')
            package.unlink(); write(package, release); plan['output'] = str(work / 'preserved.json')
            plan['components']['iam'] = {'selection': 'preserve', 'expected_image': release['published']['iam']}
            phase = 'preserved-scope-comparison'
            preserved = inspection.inspect(plan)
            row = next(i for i in preserved['components'] if i['role'] == 'iam')
            if preserved['passed'] is not True or row['preservedRuntimeIdentityVerified'] is not False or row['candidateRuntimeIdentityMatched'] is not False:
                raise OpsError('preserved_scope_incorrectly_qualified')
            report['preservedScopeRemainsUnqualified'] = True
    except Exception as error:
        primary = error.code if isinstance(error, OpsError) else 'owned_fixture_failed'
        report['failure'] = failure_context(error, phase, role)
    finally:
        private_inputs_removed = private_inputs.removed()
        try:
            phase, role = 'owned-container-cleanup', None
            ids = labelled()
            for container in ids:
                owned_container(inspection.parse(command('container', 'inspect', '--format', CLEANUP_FORMAT, container)), token, names)
            if ids:
                command('container', 'rm', '--force', *ids)
            if labelled(): raise OpsError('owned_container_cleanup_failed')
            report['cleanup']['containersRemoved'] = len(ids)
            phase = 'new-image-cleanup'
            for ref in added_images:
                command('image', 'rm', ref)
                report['cleanup']['newImageReferencesRemoved'] += 1
            report['cleanup']['passed'] = private_inputs_removed and not private_inputs.cleanup_failed
        except Exception as error:
            report['cleanup']['passed'] = False
            report['cleanup']['failure'] = failure_context(error, phase)
        report['cleanup']['privateInputsRemoved'] = private_inputs_removed
        report['cleanup']['privateInputsCleanupFailed'] = private_inputs.cleanup_failed
        report['passed'] = primary is None and report['cleanup']['passed'] and all(report[key] is True for key in (
            'positiveComparisonPassed', 'durableDriftRefused', 'runtimeIdentityDriftRefused',
            'wrongPlatformManifestRefused', 'wrongRolePublicationRefused', 'preservedScopeRemainsUnqualified'))
        if primary: report['reason'] = primary
        elif not report['cleanup']['passed']: report['reason'] = 'owned_fixture_cleanup_failed'
        report['completedAt'] = timestamp()
        write(output / 'report.json', report)
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True)
    parser.add_argument('--audit', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args(argv)
    try:
        report = execute(args.source, args.audit, args.output)
        print(json.dumps({key: report[key] for key in ['contract', 'passed', 'source', 'cleanup', 'liveChanges', 'productionReady',
                                                     'reason', 'failure'] if key in report}))
        return 0 if report['passed'] else 1
    except Exception as error:
        print(json.dumps({'contract': CONTRACT, 'passed': False,
                          'reason': error.code if isinstance(error, OpsError) else 'owned_fixture_failed'}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
