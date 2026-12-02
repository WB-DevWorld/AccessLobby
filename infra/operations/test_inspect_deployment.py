"""Read-only deployment comparison; real Docker remains a separate host observation."""
import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import inspect_deployment as inspector
from ops_core import OpsError

STATE_FIELDS = ('id', 'project', 'service', 'imageRef', 'imageId', 'manifestDigest', 'manifestOs',
                'manifestArchitecture', 'state', 'health', 'startedAt', 'restartCount')


class DeploymentInspectionTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix='al-deployment-observation-')
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.source, self.old = 'a' * 40, 'b' * 40
        self.release = {'source': self.source, 'tree': 'c' * 40, 'published': {}, 'imageIdentities': []}
        for number, role in enumerate(inspector.ROLES, 1):
            ref = 'ghcr.io/wb-devworld/accesslobby-' + role + '@sha256:' + str(number) * 64
            self.release['published'][role] = ref
            self.release['imageIdentities'].append({'role': role, 'publishedReference': ref,
                'manifest': {'kind': 'single-runtime-platform-index', 'platform': 'linux/amd64',
                             'configDigest': 'sha256:' + format(number + 5, 'x') * 64,
                             'platformManifestDigest': 'sha256:' + format(number + 10, 'x') * 64}})
        self.identities = inspector.validate_release(self.release)[1]
        self.plan = {'contract': inspector.INPUT, 'docker': str(self.root / 'docker'),
                     'main_project': 'owned-main', 'consumer_project': 'owned-consumer',
                     'qualified_package': str(self.root / 'release.json'),
                     'durable_pins': str(self.root / 'pins.json'), 'output': str(self.root / 'report.json'),
                     'components': {role: {'selection': 'candidate'} for role in inspector.ROLES}}
        self.durable = {'contract': inspector.DURABLE, 'provenance': 'operator-supplied-private-file',
                        'images': dict(self.release['published']), 'sources': {'api': self.source, 'web': self.source}}
        self.observed = {}
        for role in inspector.ROLES:
            self.observed[role] = {'id': '9' * 64,
                'project': self.plan['consumer_project'] if role == 'reference-consumer' else self.plan['main_project'],
                'service': 'consumer' if role == 'reference-consumer' else role,
                'imageRef': self.release['published'][role], 'imageId': self.identities[role]['platformDigest'],
                'manifestDigest': None, 'manifestOs': None, 'manifestArchitecture': None,
                'state': 'running', 'health': 'healthy', 'os': 'linux', 'architecture': 'amd64',
                'startedAt': '2026-12-01T12:00:00.000000000Z', 'restartCount': 0,
                'observedSource': self.source if role in {'api', 'web'} else None}
        self.write('release.json', self.release)
        self.write('pins.json', self.durable)
        (self.root / 'docker').write_text('#!/bin/sh\nexit 99\n'); (self.root / 'docker').chmod(0o700)

    def write(self, name, value):
        path = self.root / name
        path.write_text(json.dumps(value)); path.chmod(0o600)
        return path

    def assess(self):
        return inspector.assess(self.plan, self.release, self.identities, self.durable, self.observed)

    def test_both_daemon_identity_models_match_same_immutable_publication(self):
        for model, key in [('containerd-manifest-digest', 'platformDigest'), ('classic-config-digest', 'configDigest')]:
            with self.subTest(model=model):
                for role in inspector.ROLES:
                    self.observed[role]['imageId'] = self.identities[role][key]
                report = self.assess()
                self.assertTrue(report['passed'])
                self.assertEqual({item['imageIdModel'] for item in report['components']}, {model})
                self.assertFalse(report['durableStateReadbackAccepted'])
                self.assertFalse(report['releaseProvenanceIndependentlyVerified'])
                for flag in ['sourceSelectionMade', 'deploymentAccepted', 'hostRolloutAccepted', 'liveChanges', 'productionReady']:
                    self.assertIs(report[flag], False)

    def test_deliberately_preserved_iam_and_consumer_do_not_require_engine_rollout(self):
        for role in ['iam', 'iam-gateway', 'reference-consumer']:
            old = 'ghcr.io/wb-devworld/accesslobby-' + role + '@sha256:' + '0' * 64
            self.plan['components'][role] = {'selection': 'preserve', 'expected_image': old}
            self.durable['images'][role] = self.observed[role]['imageRef'] = old
            self.observed[role]['imageId'] = 'sha256:' + '0' * 64
        report = self.assess()
        self.assertTrue(report['passed'])
        preserved = [r for r in report['components'] if r['selection'] == 'preserve']
        self.assertTrue(all(r['preservedPinMatched'] and not r['preservedRuntimeIdentityVerified'] for r in preserved))
        self.assertEqual(len(preserved), 3)

    def use_index_identity(self, role):
        self.observed[role].update(imageId=self.identities[role]['indexDigest'],
            manifestDigest=self.identities[role]['platformDigest'], manifestOs='linux', manifestArchitecture='amd64')

    def test_index_identity_requires_the_actual_qualified_child_and_platform(self):
        for role in inspector.ROLES:
            self.use_index_identity(role)
        result = self.assess()
        self.assertTrue(result['passed'])
        self.assertEqual({r['imageIdModel'] for r in result['components']}, {'containerd-index-with-resolved-manifest'})
        self.assertTrue(all(r['indexDigestObservedWithResolvedManifest'] for r in result['components']))
        for role in inspector.ROLES:
            initial = dict(self.observed[role])
            for change in [dict(manifestDigest=None, manifestOs=None, manifestArchitecture=None),
                           dict(manifestDigest=None), dict(manifestDigest='sha256:' + '0' * 64),
                           dict(manifestOs=None), dict(manifestOs='windows'),
                           dict(manifestArchitecture=None), dict(manifestArchitecture='arm64'),
                           dict(imageId=self.identities['web' if role == 'api' else 'api']['indexDigest'])]:
                with self.subTest(role=role, change=change):
                    self.observed[role].update(change)
                    refused = self.assess()
                    self.assertFalse(refused['passed'])
                    self.assertIn({'role': role, 'code': 'runtime_identity_mismatch'}, refused['failures'])
                    self.observed[role] = dict(initial)
        for flag in ['durableStateReadbackAccepted', 'releaseProvenanceIndependentlyVerified',
                     'sourceSelectionMade', 'deploymentAccepted', 'hostRolloutAccepted', 'liveChanges', 'productionReady']:
            self.assertIs(result[flag], False)

    def test_conflicting_child_descriptor_cannot_be_ignored_for_older_identity_models(self):
        for key in ['platformDigest', 'configDigest']:
            for change in [dict(manifestDigest='sha256:' + '0' * 64, manifestOs='linux', manifestArchitecture='amd64'),
                           dict(manifestDigest=self.identities['api']['platformDigest'], manifestOs='linux', manifestArchitecture='arm64')]:
                with self.subTest(model=key, change=change):
                    self.observed['api'].update(imageId=self.identities['api'][key], **change)
                    result = self.assess()
                    self.assertFalse(result['passed'])
                    self.assertIn({'role': 'api', 'code': 'runtime_identity_mismatch'}, result['failures'])

    def test_index_child_proof_does_not_bypass_pins_source_health_or_image_platform(self):
        self.use_index_identity('api')
        for key, value, code in [('imageRef', self.release['published']['web'], 'runtime_pin_mismatch'),
                                 ('observedSource', self.old, 'runtime_source_mismatch'),
                                 ('state', 'exited', 'component_not_healthy_running'),
                                 ('health', 'unhealthy', 'component_not_healthy_running'),
                                 ('architecture', 'arm64', 'runtime_platform_mismatch')]:
            before = self.observed['api'][key]
            with self.subTest(field=key):
                self.observed['api'][key] = value
                self.assertIn({'role': 'api', 'code': code}, self.assess()['failures'])
            self.observed['api'][key] = before
        self.durable['images']['api'] = self.release['published']['web']
        self.durable['sources']['api'] = self.old
        result = self.assess()
        self.assertIn({'role': 'api', 'code': 'supplied_durable_pin_mismatch'}, result['failures'])
        self.assertIn({'role': 'api', 'code': 'supplied_durable_source_mismatch'}, result['failures'])

    def test_actual_docker_29_containerd_index_and_child_projection(self):
        # Exact sanitized API identity captured by diagnostic run46967405258,
        # artifact15654191228 on Docker29.4.2. This is artifact replay, not Docker.
        root = 'sha256:e06d9734bcb38145d48a2cf4054ed6b7b6992b50eed9b72fb79e84c7a2a4218d'
        child = 'sha256:90204d49f9f53877320d33e01ffd03294e8c6621d8d67cdd63ca73a4d96537b9'
        config = 'sha256:a4a7f96d871f0df6171ed33786f0ce8da1ca17954ad367ffffe78bef6da192b8'
        ref = 'ghcr.io/wb-devworld/accesslobby-api@' + root
        self.release['published']['api'] = self.durable['images']['api'] = ref
        item = self.release['imageIdentities'][0]
        item['publishedReference'] = ref
        item['manifest'].update(platformManifestDigest=child, configDigest=config)
        self.identities = inspector.validate_release(self.release)[1]
        self.observed['api'].update(imageRef=ref, imageId=root, manifestDigest=child,
                                    manifestOs='linux', manifestArchitecture='amd64', health=None)
        self.assertTrue(self.assess()['passed'])
        self.observed['api']['manifestDigest'] = None
        self.assertFalse(self.assess()['passed'])

    def test_preserved_index_and_descriptor_remain_unqualified(self):
        self.use_index_identity('iam')
        self.plan['components']['iam'] = {'selection': 'preserve', 'expected_image': self.release['published']['iam']}
        row = next(r for r in self.assess()['components'] if r['role'] == 'iam')
        self.assertTrue(row['preservedPinMatched'])
        self.assertFalse(row['preservedRuntimeIdentityVerified'])
        self.assertFalse(row['candidateRuntimeIdentityMatched'])
        self.assertIsNone(row['imageIdModel'])

    def test_preserved_upstream_tag_is_observed_without_claiming_immutable_runtime_proof(self):
        old = 'quay.io/keycloak/keycloak:26.7.4'
        self.plan['components']['iam'] = {'selection': 'preserve', 'expected_image': old}
        self.durable['images']['iam'] = self.observed['iam']['imageRef'] = old
        inspector.validate_plan(self.plan)
        self.write('pins.json', self.durable); inspector.load_durable(self.root / 'pins.json')
        result = self.assess(); self.assertTrue(result['passed'])
        row = next(r for r in result['components'] if r['role'] == 'iam')
        self.assertFalse(row['preservedRegistryDigestPinned'])
        self.assertFalse(row['preservedRuntimeIdentityVerified'])
        self.assertFalse(result['deploymentAccepted'])

    def test_existing_api_and_web_can_be_observed_against_explicit_old_source(self):
        for role in ['api', 'web']:
            self.plan['components'][role] = {'selection': 'preserve',
                'expected_image': self.release['published'][role], 'expected_source': self.old}
            self.durable['sources'][role] = self.observed[role]['observedSource'] = self.old
        inspector.validate_plan(self.plan)
        self.assertTrue(self.assess()['passed'])

    def test_real_mismatches_are_not_collapsed_into_healthy_or_supplied_pin_success(self):
        cases = [('imageRef', self.release['published']['web'], 'runtime_pin_mismatch'),
                 ('imageId', 'sha256:' + '0' * 64, 'runtime_identity_mismatch'),
                 ('observedSource', self.old, 'runtime_source_mismatch'),
                 ('architecture', 'arm64', 'runtime_platform_mismatch'),
                 ('health', 'unhealthy', 'component_not_healthy_running')]
        for field, value, expected in cases:
            with self.subTest(field=field):
                before = self.observed['api'][field]; self.observed['api'][field] = value
                result = self.assess()
                self.assertFalse(result['passed'])
                self.assertIn({'role': 'api', 'code': expected}, result['failures'])
                self.observed['api'][field] = before
        self.durable['images']['api'] = self.release['published']['web']
        self.durable['sources']['web'] = self.old
        result = self.assess()
        self.assertIn({'role': 'api', 'code': 'supplied_durable_pin_mismatch'}, result['failures'])
        self.assertIn({'role': 'web', 'code': 'supplied_durable_source_mismatch'}, result['failures'])

    def test_wrong_repository_and_moving_tags_are_refused(self):
        for bad in ['ghcr.io/wb-devworld/accesslobby-api:main', self.release['published']['web'],
                    self.release['published']['api'][:-1]]:
            with self.subTest(value=bad), self.assertRaises(OpsError):
                inspector.reference('api', bad)

    def test_release_refuses_wrong_platform_or_missing_runtime_config_or_role(self):
        for mutate in [lambda v: v['imageIdentities'][0]['manifest'].update(platform='linux/arm64'),
                       lambda v: v['imageIdentities'][0]['manifest'].update(configDigest='sha256:short'),
                       lambda v: v['imageIdentities'][0].update(role='web'),
                       lambda v: v['published'].pop('iam')]:
            value = copy.deepcopy(self.release); mutate(value)
            with self.assertRaises(OpsError): inspector.validate_release(value)

    def test_preserved_source_and_complete_explicit_component_scope_are_required(self):
        for mutate in [lambda v: v['components'].pop('iam'),
                       lambda v: v['components']['api'].update(selection='preserve', expected_image=self.release['published']['api']),
                       lambda v: v.update(consumer_project=v['main_project']),
                       lambda v: v['components']['iam'].update(selection='automatic')]:
            plan = copy.deepcopy(self.plan); mutate(plan)
            with self.assertRaises(OpsError): inspector.validate_plan(plan)

    def test_duplicate_private_json_and_false_durable_adapter_claim_refuse(self):
        with self.assertRaises(OpsError): inspector.parse(b'{"source":"a","source":"b"}')
        self.durable['provenance'] = 'verified-dokploy-database'
        self.write('pins.json', self.durable)
        with self.assertRaises(OpsError): inspector.load_durable(self.root / 'pins.json')

    def test_collection_calls_only_fixed_read_projections_and_reports_no_environment(self):
        calls = []
        by_id = {str(i) * 64: r for i, r in enumerate(inspector.ROLES, 1)}
        def docker(tool, *args):
            calls.append(args)
            if args[:2] == ('container', 'ls'):
                service = next(a.rsplit('=', 1)[-1] for a in args if 'compose.service=' in a)
                role = 'reference-consumer' if service == 'consumer' else service
                return (next(i for i, r in by_id.items() if r == role) + '\n').encode()
            if args[:2] == ('container', 'inspect'):
                role = by_id[args[-1]]
                if args[3] == inspector.SOURCE: return ('GIT_SHA=' + self.source + '\n').encode()
                data = {k: v for k, v in self.observed[role].items() if k in STATE_FIELDS}
                data['id'] = args[-1]
                return json.dumps(data).encode()
            if args[:2] == ('image', 'inspect'):
                return json.dumps({'id': args[-1], 'os': 'linux', 'architecture': 'amd64'}).encode()
            raise AssertionError(args)
        with patch.object(inspector, 'docker_read', side_effect=docker):
            result = inspector.inspect(self.plan)
        self.assertTrue(result['passed'])
        self.assertEqual(len(calls), 27)
        self.assertFalse(result['observationsAtomic'])
        self.assertLessEqual(result['collectionStartedAt'], result['collectionCompletedAt'])
        self.assertTrue(all(args[:2] in {('container', 'ls'), ('container', 'inspect'), ('image', 'inspect')} for args in calls))
        self.assertTrue(all(args[3] in {inspector.INSPECT, inspector.SOURCE, inspector.IMAGE} for args in calls if args[1] == 'inspect'))
        private = Path(self.plan['output'])
        self.assertEqual(private.stat().st_mode & 0o777, 0o600)
        self.assertNotIn('Config.Env', private.read_text())
        with self.assertRaises(FileExistsError): inspector.publish_report(private, {'overwrite': True})

    def test_collection_refuses_duplicate_container_and_invalid_source_without_echoing_it(self):
        with patch.object(inspector, 'docker_read', return_value=(('1' * 64 + '\n') * 2).encode()):
            with self.assertRaisesRegex(OpsError, 'exactly_one_component'): inspector.observe('docker', 'owned', 'api', 'api')
        values = iter([b'1' * 64, json.dumps({**{k:v for k,v in self.observed['api'].items() if k in STATE_FIELDS}, 'id':'1'*64, 'project':'owned', 'service':'api'}).encode(),
                       json.dumps({'id':self.identities['api']['platformDigest'],'os':'linux','architecture':'amd64'}).encode(),
                       b'GIT_SHA=secret-that-must-not-be-exported\n'])
        with patch.object(inspector, 'docker_read', side_effect=lambda *_: next(values)):
            with self.assertRaisesRegex(OpsError, '^source_readback_invalid$'): inspector.observe('docker', 'owned', 'api', 'api')

    def test_source_projection_requires_one_exact_value_and_one_cli_newline(self):
        valid = ('GIT_SHA=' + self.source + '\n').encode()
        self.assertEqual(inspector.source_revision(valid), self.source)
        bad = [valid[:-1], valid + b'\n', valid + valid, b'\n', b'',
               b'GIT_SHA=\n', valid.replace(b'\n', b'\r\n'),
               valid.replace(b'\n', b'\r'), valid.replace(b'a', b'A'),
               valid[:-1] + b'=\n', valid[:-1] + b' \n', b'GIT_SHA=\xff\n',
               valid[:-1] + valid, b'PRIVATE_VALUE=unexported\n' + valid]
        for number, raw in enumerate(bad):
            with self.subTest(case=number), self.assertRaisesRegex(OpsError, '^source_readback_invalid$'):
                inspector.source_revision(raw)

    def test_container_replacement_or_restart_during_collection_refuses(self):
        fields = STATE_FIELDS
        first = {k: v for k, v in self.observed['iam'].items() if k in fields}
        first.update(id='1'*64, project='owned', service='iam')
        image = {'id': first['imageId'], 'os': 'linux', 'architecture': 'amd64'}
        for replacement in [b'2'*64, b'1'*64]:
            changed = dict(first); changed['restartCount'] = 1
            values = iter([b'1'*64, json.dumps(first).encode(), json.dumps(image).encode(),
                           replacement, json.dumps(changed).encode()])
            with patch.object(inspector, 'docker_read', side_effect=lambda *_: next(values)):
                with self.assertRaisesRegex(OpsError, 'component_changed_during_observation'):
                    inspector.observe('docker', 'owned', 'iam', 'iam')

    def test_resolved_descriptor_cannot_change_between_state_reads(self):
        self.use_index_identity('iam')
        first = {k: self.observed['iam'][k] for k in STATE_FIELDS}
        first.update(id='1' * 64, project='owned', service='iam')
        image = {'id': first['imageId'], 'os': 'linux', 'architecture': 'amd64'}
        for key, value in [('manifestDigest', 'sha256:' + '0' * 64), ('manifestOs', 'windows'),
                           ('manifestArchitecture', 'arm64')]:
            changed = {**first, key: value}
            replies = [b'1' * 64, json.dumps(first).encode(), json.dumps(image).encode(),
                       b'1' * 64, json.dumps(changed).encode()]
            with self.subTest(field=key), patch.object(inspector, 'docker_read', side_effect=replies):
                with self.assertRaisesRegex(OpsError, 'component_changed_during_observation'):
                    inspector.observe('docker', 'owned', 'iam', 'iam')

    def test_resolved_projection_refuses_unbounded_or_non_digest_values(self):
        first = {k: self.observed['iam'][k] for k in STATE_FIELDS}
        first.update(id='1' * 64, project='owned', service='iam')
        for key, value in [('manifestDigest', 'private-unexported'), ('manifestDigest', {}),
                           ('manifestOs', 'x' * 65), ('manifestArchitecture', {'unexpected': True})]:
            changed = {**first, key: value}
            with self.subTest(field=key, value=value), patch.object(inspector, 'docker_read',
                    side_effect=[b'1' * 64, json.dumps(changed).encode()]):
                with self.assertRaisesRegex(OpsError, 'component_observation_mismatch'):
                    inspector.observe('docker', 'owned', 'iam', 'iam')

    def test_command_failures_keep_categorical_projection_and_component_without_arguments(self):
        first = {key: value for key, value in self.observed['api'].items() if key in STATE_FIELDS}
        first['id'] = '1' * 64
        replies = [b'1' * 64, json.dumps(first).encode(),
                   json.dumps({'id': first['imageId'], 'os': 'linux', 'architecture': 'amd64'}).encode(),
                   ('GIT_SHA=' + self.source + '\n').encode(), b'1' * 64, json.dumps(first).encode()]
        stages = ['container-list', 'container-state', 'image-platform', 'source-revision',
                  'container-list-recheck', 'container-state-recheck']
        for index, stage in enumerate(stages):
            responses = iter(replies[:index])
            def read(*arguments):
                try:
                    return next(responses)
                except StopIteration:
                    raise OpsError('operation_command_failed')
            with self.subTest(stage=stage), patch.object(inspector, 'docker_read', side_effect=read):
                with self.assertRaises(inspector.ProjectionReadError) as caught:
                    inspector.inspect(self.plan)
                self.assertEqual(caught.exception.code, 'operation_command_failed')
                self.assertEqual(inspector.failure_context(caught.exception), {'component': 'api', 'projection': stage})
                self.assertNotIn(str(self.root), json.dumps(inspector.failure_context(caught.exception)))

    def test_failure_context_drops_unrecognized_or_untyped_projection_properties(self):
        error = OpsError('operation_command_failed')
        error.projection = 'container-state'; error.component_role = '/private/path'
        self.assertEqual(inspector.failure_context(error), {})
        error = inspector.ProjectionReadError(error, '/private/path')
        error.component_role = '/private/path'
        self.assertEqual(inspector.failure_context(error), {})

    def test_absent_health_is_allowed_only_for_running_components(self):
        self.observed['iam']['health'] = None
        self.assertTrue(self.assess()['passed'])
        self.observed['iam']['state'] = 'exited'
        self.assertFalse(self.assess()['passed'])

    def test_unsafe_private_inputs_and_output_paths_refuse(self):
        link = self.root / 'pins-link.json'; link.symlink_to(self.root / 'pins.json')
        with self.assertRaises(OpsError): inspector.load_durable(link)
        (self.root / 'pins.json').chmod(0o644)
        with self.assertRaises(OpsError): inspector.load_durable(self.root / 'pins.json')
        with self.assertRaises(OpsError): inspector.publish_report(Path(__file__).resolve().parent / 'forbidden-report.json', {})


if __name__ == '__main__':
    unittest.main()
