#!/usr/bin/env python3
"""Read-only Docker observations compared with explicit, supplied deployment pins.

This never reads Dokploy's database or a complete container environment. A
private pin file is supplied evidence, not an attestation of durable Dokploy
state. Candidate and preserved components are selected independently.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import tempfile

from ops_core import OpsError, bounded, exact, read_private, run_tool, secure_path, timestamp

CONTRACT = 'accesslobby.deployment-inspection.v1'
INPUT = 'accesslobby.deployment-inspection-input.v1'
DURABLE = 'accesslobby.supplied-deployment-pins.v1'
ROLES = ('api', 'web', 'iam', 'iam-gateway', 'reference-consumer')
SHA = re.compile(r'[0-9a-f]{40}\Z')
DIGEST = re.compile(r'sha256:[0-9a-f]{64}\Z')
PROJECT = re.compile(r'[a-z0-9][a-z0-9_-]{0,99}\Z')
CONTAINER = re.compile(r'[0-9a-f]{64}\Z')
INSPECT = ('{"id":{{json .Id}},"project":{{json (index .Config.Labels "com.docker.compose.project")}},'
           '"service":{{json (index .Config.Labels "com.docker.compose.service")}},'
           '"imageRef":{{json .Config.Image}},"imageId":{{json .Image}},'
           '"manifestDigest":{{with index . "ImageManifestDescriptor"}}{{json (index . "digest")}}{{else}}null{{end}},'
           '"manifestOs":{{with index . "ImageManifestDescriptor"}}{{with index . "platform"}}{{json (index . "os")}}{{else}}null{{end}}{{else}}null{{end}},'
           '"manifestArchitecture":{{with index . "ImageManifestDescriptor"}}{{with index . "platform"}}{{json (index . "architecture")}}{{else}}null{{end}}{{else}}null{{end}},'
           '"state":{{json .State.Status}},"startedAt":{{json .State.StartedAt}},'
           '"restartCount":{{json .RestartCount}},'
           '"health":{{with index .State "Health"}}{{json .Status}}{{else}}null{{end}}}')
IMAGE = '{"id":{{json .Id}},"os":{{json .Os}},"architecture":{{json .Architecture}}}'
# This projection emits only GIT_SHA, never the complete Config.Env array.
SOURCE = '{{range .Config.Env}}{{if eq (index (split . "=") 0) "GIT_SHA"}}{{print .}}{{end}}{{end}}'
SOURCE_RESULT = re.compile(rb'GIT_SHA=([0-9a-f]{40})\n\Z')
PROJECTIONS = frozenset({'container-list', 'container-state', 'image-platform', 'source-revision',
                         'container-list-recheck', 'container-state-recheck'})


class ProjectionReadError(OpsError):
    """Fixed read stage only; never retain command arguments or stderr."""
    def __init__(self, error, projection):
        super().__init__(error.code)
        self.projection = projection


def failure_context(error):
    value = {}
    if isinstance(error, ProjectionReadError) and error.projection in PROJECTIONS:
        value['projection'] = error.projection
    if isinstance(error, OpsError) and getattr(error, 'component_role', None) in ROLES:
        value['component'] = error.component_role
    return value


def parse(raw):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise OpsError('duplicate_json_key')
            result[key] = value
        return result
    try:
        return json.loads(raw, object_pairs_hook=unique,
                          parse_constant=lambda _: (_ for _ in ()).throw(OpsError('nonfinite_json')))
    except (ValueError, UnicodeError) as error:
        raise OpsError('invalid_protected_json') from error


def reference(role, value):
    prefix = 'ghcr.io/wb-devworld/accesslobby-' + role + '@'
    if not isinstance(value, str) or not value.startswith(prefix) or not DIGEST.fullmatch(value[len(prefix):]):
        raise OpsError('role_bound_immutable_image_required')
    return value


def preserved_reference(value):
    # Preserve-mode records existing state; a tag is never represented as an
    # immutable publication or a proof of the component's runtime identity.
    if (not isinstance(value, str) or len(value) > 512
            or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9./:_@-]*', value)
            or '//' in value or '..' in value or value.endswith('/') or value.count('@') > 1):
        raise OpsError('canonical_existing_image_reference_required')
    if '@' in value:
        repository, digest = value.split('@')
        if not repository or not DIGEST.fullmatch(digest):
            raise OpsError('canonical_existing_image_reference_required')
    else:
        if ':' not in value.rsplit('/', 1)[-1]:
            raise OpsError('explicit_existing_image_tag_required')
        repository, tag = value.rsplit(':', 1)
        if not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}', tag):
            raise OpsError('canonical_existing_image_reference_required')
    segments = repository.split('/')
    for index, part in enumerate(segments):
        if index == 0 and len(segments) > 1 and ':' in part:
            part, port = part.split(':', 1)
            if not port.isdigit() or not 1 <= int(port) <= 65535:
                raise OpsError('canonical_existing_image_reference_required')
        if not re.fullmatch(r'[a-z0-9]+(?:[._-]+[a-z0-9]+)*', part):
            raise OpsError('canonical_existing_image_reference_required')
    return value


def validate_release(value):
    if (not isinstance(value, dict) or not SHA.fullmatch(str(value.get('source', '')))
            or not SHA.fullmatch(str(value.get('tree', '')))
            or not isinstance(value.get('published'), dict) or set(value['published']) != set(ROLES)
            or not isinstance(value.get('imageIdentities'), list) or len(value['imageIdentities']) != 5):
        raise OpsError('qualified_release_projection_required')
    identities = {}
    for item in value['imageIdentities']:
        if not isinstance(item, dict) or item.get('role') not in ROLES or item['role'] in identities:
            raise OpsError('qualified_release_identity_invalid')
        role = item['role']
        ref = reference(role, value['published'][role])
        manifest = item.get('manifest')
        if (item.get('publishedReference') != ref or not isinstance(manifest, dict)
                or manifest.get('platform') != 'linux/amd64'
                or not DIGEST.fullmatch(str(manifest.get('configDigest', '')))):
            raise OpsError('qualified_release_identity_invalid')
        if manifest.get('kind') == 'single-runtime-platform-index':
            child = manifest.get('platformManifestDigest')
            if not isinstance(child, str) or not DIGEST.fullmatch(child):
                raise OpsError('qualified_release_identity_invalid')
        elif manifest.get('kind') == 'single-manifest':
            child = ref.split('@', 1)[1]
        else:
            raise OpsError('qualified_release_identity_invalid')
        identities[role] = {'reference': ref, 'platformDigest': child,
                            'indexDigest': ref.split('@', 1)[1] if manifest['kind'] == 'single-runtime-platform-index' else None,
                            'configDigest': manifest['configDigest']}
    return value, identities


def validate_plan(plan):
    exact(plan, ['contract', 'qualified_package', 'docker', 'main_project', 'consumer_project',
                 'components', 'durable_pins', 'output'])
    if (plan['contract'] != INPUT or not isinstance(plan['main_project'], str)
            or not isinstance(plan['consumer_project'], str)
            or not PROJECT.fullmatch(plan['main_project']) or not PROJECT.fullmatch(plan['consumer_project'])
            or plan['main_project'] == plan['consumer_project']
            or not isinstance(plan['components'], dict) or set(plan['components']) != set(ROLES)):
        raise OpsError('invalid_deployment_inspection_plan')
    tool = secure_path(plan['docker'], private=False)
    if not os.access(tool, os.X_OK):
        raise OpsError('tool_not_executable')
    for role, choice in plan['components'].items():
        if not isinstance(choice, dict):
            raise OpsError('explicit_component_selection_required')
        if choice.get('selection') == 'candidate':
            exact(choice, ['selection'])
        elif choice.get('selection') == 'preserve':
            exact(choice, ['selection', 'expected_image'], ['expected_source'])
            preserved_reference(choice['expected_image'])
            if role in {'api', 'web'} and not SHA.fullmatch(str(choice.get('expected_source', ''))):
                raise OpsError('preserved_source_required')
            if 'expected_source' in choice and not SHA.fullmatch(str(choice['expected_source'])):
                raise OpsError('preserved_source_required')
        else:
            raise OpsError('explicit_component_selection_required')
    return plan


def load_durable(path):
    value = exact(parse(read_private(path)), ['contract', 'provenance', 'images', 'sources'])
    if (value['contract'] != DURABLE or value['provenance'] != 'operator-supplied-private-file'
            or not isinstance(value['images'], dict) or set(value['images']) != set(ROLES)
            or not isinstance(value['sources'], dict) or set(value['sources']) != {'api', 'web'}):
        raise OpsError('supplied_pin_projection_required')
    for role in ROLES:
        preserved_reference(value['images'][role])
    if any(not isinstance(v, str) or not SHA.fullmatch(v) for v in value['sources'].values()):
        raise OpsError('supplied_source_projection_required')
    return value


def docker_read(tool, *arguments):
    return run_tool([tool, *arguments], timeout=20, output_limit=32768)


def source_revision(raw):
    # Docker TemplateInspector adds exactly one newline after this fixed
    # projection. Do not trim or omit empty rows: duplicates and value
    # whitespace/newlines must remain invalid, without exporting them.
    match = SOURCE_RESULT.fullmatch(raw)
    if match is None:
        raise OpsError('source_readback_invalid')
    return match.group(1).decode('ascii')


def observe(tool, project, service, role):
    def read(projection, *arguments):
        try:
            return docker_read(tool, *arguments)
        except OpsError as error:
            raise ProjectionReadError(error, projection) from error

    listing = ('container', 'ls', '--all', '--quiet', '--no-trunc',
               '--filter=label=com.docker.compose.project=' + project,
               '--filter=label=com.docker.compose.service=' + service)
    ids = read('container-list', *listing).decode().split()
    if len(ids) != 1 or not CONTAINER.fullmatch(ids[0]):
        raise OpsError('exactly_one_component_container_required')
    found = exact(parse(read('container-state', 'container', 'inspect', '--format', INSPECT, ids[0])),
                  ['id', 'project', 'service', 'imageRef', 'imageId', 'manifestDigest', 'manifestOs',
                   'manifestArchitecture', 'state', 'health', 'startedAt', 'restartCount'])
    if (found['id'] != ids[0] or found['project'] != project or found['service'] != service
            or not isinstance(found['imageId'], str) or not DIGEST.fullmatch(found['imageId'])
            or not isinstance(found['startedAt'], str) or not found['startedAt'] or len(found['startedAt']) > 64
            or type(found['restartCount']) is not int or found['restartCount'] < 0
            or (found['manifestDigest'] is not None and
                (not isinstance(found['manifestDigest'], str) or not DIGEST.fullmatch(found['manifestDigest'])))
            or any(found[key] is not None and (not isinstance(found[key], str) or
                   not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,63}', found[key]))
                   for key in ('manifestOs', 'manifestArchitecture'))):
        raise OpsError('component_observation_mismatch')
    preserved_reference(found['imageRef'])
    first = dict(found)
    image = exact(parse(read('image-platform', 'image', 'inspect', '--format', IMAGE, found['imageId'])),
                  ['id', 'os', 'architecture'])
    if image['id'] != found['imageId']:
        raise OpsError('local_image_observation_mismatch')
    found.update(os=image['os'], architecture=image['architecture'], observedSource=None)
    if role in {'api', 'web'}:
        found['observedSource'] = source_revision(read('source-revision', 'container', 'inspect', '--format', SOURCE, ids[0]))
    if (read('container-list-recheck', *listing).decode().split() != ids
            or parse(read('container-state-recheck', 'container', 'inspect', '--format', INSPECT, ids[0])) != first):
        raise OpsError('component_changed_during_observation')
    return found


def assess(plan, release, identities, durable, observed):
    report = {'contract': CONTRACT, 'observedAt': timestamp(), 'passed': False, 'readOnly': True,
              'candidateSource': release['source'], 'candidateTree': release['tree'], 'components': [],
              'observationsAtomic': False,
              'configBytesReadBack': False,
              'durableProvenance': 'operator-supplied-private-file', 'durableStateReadbackAccepted': False,
              'releaseProvenanceIndependentlyVerified': False, 'sourceSelectionMade': False,
              'deploymentAccepted': False, 'hostRolloutAccepted': False, 'liveChanges': False,
              'productionReady': False, 'failures': []}
    for role in ROLES:
        found, choice = observed[role], plan['components'][role]
        candidate = choice['selection'] == 'candidate'
        expected = identities[role]['reference'] if candidate else choice['expected_image']
        expected_source = release['source'] if candidate else choice.get('expected_source')
        failures = []
        if found['imageRef'] != expected:
            failures.append('runtime_pin_mismatch')
        if durable['images'][role] != expected:
            failures.append('supplied_durable_pin_mismatch')
        if found['state'] != 'running' or found['health'] not in {None, 'healthy'}:
            failures.append('component_not_healthy_running')
        if (found['os'], found['architecture']) != ('linux', 'amd64'):
            failures.append('runtime_platform_mismatch')
        model = None
        if candidate:
            identity = identities[role]
            descriptor = (found.get('manifestDigest'), found.get('manifestOs'), found.get('manifestArchitecture'))
            missing_descriptor = descriptor == (None, None, None)
            matching_descriptor = descriptor == (identity['platformDigest'], 'linux', 'amd64')
            # A containerd image store may retain the published index as Image.
            # Only the container's actual resolved child establishes its runtime
            # identity. A conflicting descriptor also invalidates older ID models.
            if not (missing_descriptor or matching_descriptor):
                failures.append('runtime_identity_mismatch')
            elif found['imageId'] == identity['platformDigest']:
                model = 'containerd-manifest-digest'
            elif found['imageId'] == identity['configDigest']:
                model = 'classic-config-digest'
            elif (identity['indexDigest'] is not None and found['imageId'] == identity['indexDigest']
                  and matching_descriptor):
                model = 'containerd-index-with-resolved-manifest'
            else:
                failures.append('runtime_identity_mismatch')
        if role in {'api', 'web'}:
            if found['observedSource'] != expected_source:
                failures.append('runtime_source_mismatch')
            if durable['sources'][role] != expected_source:
                failures.append('supplied_durable_source_mismatch')
        report['components'].append({'role': role, 'selection': choice['selection'],
            'expectedReference': expected, 'observedReference': found['imageRef'], 'observedImageId': found['imageId'],
            'observedSource': found['observedSource'], 'imageIdModel': model,
            'observedManifestDigest': found.get('manifestDigest'),
            'observedManifestOs': found.get('manifestOs'),
            'observedManifestArchitecture': found.get('manifestArchitecture'),
            'qualifiedManifestConfigBindingSupplied': candidate,
            'configDigestObservedAsImageId': model == 'classic-config-digest',
            'platformDigestObservedAsImageId': model == 'containerd-manifest-digest',
            'indexDigestObservedWithResolvedManifest': model == 'containerd-index-with-resolved-manifest',
            'candidateRuntimeIdentityMatched': candidate and model is not None,
            'preservedPinMatched': not candidate and found['imageRef'] == expected,
            'preservedRegistryDigestPinned': not candidate and '@sha256:' in expected,
            'preservedRuntimeIdentityVerified': False, 'passed': not failures, 'failures': failures})
        report['failures'].extend({'role': role, 'code': code} for code in failures)
    report['passed'] = not report['failures']
    return report


def publish_report(path, value):
    path = Path(path)
    parent = secure_path(path.parent, directory=True)
    if not path.is_absolute() or '..' in path.parts or path.is_relative_to(Path(__file__).resolve().parents[2]):
        raise OpsError('protected_output_outside_checkout_required')
    fd = os.open(parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        with tempfile.NamedTemporaryFile(mode='w', prefix='.deployment-report-', dir=parent) as stream:
            json.dump(value, stream, sort_keys=True, separators=(',', ':'), allow_nan=False)
            stream.write('\n'); stream.flush(); os.fsync(stream.fileno())
            os.link(stream.name, path.name, dst_dir_fd=fd, follow_symlinks=False)
            os.fsync(fd)
    finally:
        os.close(fd)


@bounded(120)
def inspect(plan):
    os.umask(0o077)
    started = timestamp()
    plan = validate_plan(plan)
    release, identities = validate_release(parse(read_private(plan['qualified_package'], 4 * 1024 * 1024)))
    durable = load_durable(plan['durable_pins'])
    observed = {}
    for role in ROLES:
        project = plan['consumer_project'] if role == 'reference-consumer' else plan['main_project']
        service = 'consumer' if role == 'reference-consumer' else role
        try:
            observed[role] = observe(plan['docker'], project, service, role)
        except OpsError as error:
            error.component_role = role
            raise
    report = assess(plan, release, identities, durable, observed)
    report['collectionStartedAt'] = started
    report['collectionCompletedAt'] = timestamp()
    publish_report(plan['output'], report)
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--plan', required=True)
    args = parser.parse_args(argv)
    try:
        report = inspect(parse(read_private(args.plan)))
        print(json.dumps({key: report[key] for key in ('contract', 'passed', 'readOnly',
                         'durableStateReadbackAccepted', 'deploymentAccepted', 'liveChanges', 'productionReady')}))
        return 0 if report['passed'] else 1
    except Exception as error:
        details = failure_context(error)
        print(json.dumps({'contract': CONTRACT, 'passed': False,
                          'role': details.pop('component', None),
                          'error': error.code if isinstance(error, OpsError) else 'deployment_inspection_failed',
                          **details}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
