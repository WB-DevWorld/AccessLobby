"""CI context and owned-cleanup refusals; these do not fake a Docker pass."""
import copy
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import ci_deployment_inspection as fixture
from ops_core import OpsError


class OwnedDeploymentFixtureTests(unittest.TestCase):
    def test_nongithub_wrong_repository_and_self_hosted_context_never_issue_commands(self):
        values = {'GITHUB_ACTIONS':'true','CI':'true','RUNNER_ENVIRONMENT':'github-hosted',
                  'RUNNER_OS':'Linux','GITHUB_REPOSITORY':'WB-DevWorld/AccessLobby','GITHUB_EVENT_NAME':'workflow_run'}
        for key, bad in [('GITHUB_ACTIONS','false'),('CI','false'),('RUNNER_ENVIRONMENT','self-hosted'),
                         ('RUNNER_OS','Windows'),('GITHUB_REPOSITORY','foreign/repository'),('GITHUB_EVENT_NAME','push')]:
            environment = dict(values); environment[key] = bad
            with self.subTest(key=key), patch.dict(os.environ,environment,clear=True), patch.object(fixture,'run_tool') as call:
                with self.assertRaisesRegex(OpsError,'github_owned_published_fixture_required'):
                    fixture.context('a'*40)
                call.assert_not_called()

    def test_cleanup_requires_exact_nonce_name_project_service_and_id(self):
        token='a'*32
        names={'/al-owned-iam':('al-owned','iam')}
        original={'id':'b'*64,'name':'/al-owned-iam','owner':token,'project':'al-owned','service':'iam'}
        self.assertEqual(fixture.owned_container(original,token,names),'b'*64)
        for key,bad in [('id','short'),('name','/another-iam'),('owner','c'*32),
                        ('project','another-project'),('service','api')]:
            value=dict(original);value[key]=bad
            with self.subTest(key=key),self.assertRaisesRegex(OpsError,'owned_cleanup_identity_required'):
                fixture.owned_container(value,token,names)

    def test_failed_other_source_or_uncovered_audit_cannot_supply_qualified_inputs(self):
        initial={'contract':'accesslobby.published-container-image-audit.v1','passed':True,
                 'sourceCommit':'a'*40,'vulnerabilityCoverageComplete':True,
                 'publication':{'sourceSha':'a'*40,'repository':'WB-DevWorld/AccessLobby'}}
        for mutate in [lambda v:v.update(passed=False),lambda v:v.update(sourceCommit='b'*40),
                       lambda v:v.update(vulnerabilityCoverageComplete=False),
                       lambda v:v['publication'].update(repository='foreign/repo')]:
            value=copy.deepcopy(initial);mutate(value)
            with self.assertRaisesRegex(OpsError,'actual_successful_published_audit_required'):
                fixture.projection(value,'a'*40,'c'*40)

    def test_actual_private_directory_removed_after_success_and_primary_failure(self):
        with tempfile.TemporaryDirectory() as parent:
            for fail in [False, True]:
                workspace = fixture.PrivateInputs(parent)
                try:
                    with workspace as directory:
                        fixture.write(directory / 'protected.json', {'owned': True})
                        self.assertEqual(directory.stat().st_mode & 0o777, 0o700)
                        if fail: raise OpsError('operation_command_failed')
                except OpsError as error:
                    self.assertTrue(fail)
                    self.assertEqual(error.code, 'operation_command_failed')
                self.assertTrue(workspace.removed())
                self.assertFalse(workspace.cleanup_failed)

    def test_private_cleanup_failure_preserves_primary_and_actual_removal_state(self):
        with tempfile.TemporaryDirectory() as parent:
            workspace = fixture.PrivateInputs(parent)
            real_cleanup = None
            try:
                with self.assertRaisesRegex(OpsError, '^operation_command_failed$'):
                    with workspace as directory:
                        real_cleanup = workspace.owner.cleanup
                        workspace.owner.cleanup = lambda: (_ for _ in ()).throw(PermissionError('private diagnostic'))
                        raise OpsError('operation_command_failed')
                self.assertTrue(workspace.cleanup_failed)
                self.assertFalse(workspace.removed())
            finally:
                if real_cleanup: real_cleanup()
            self.assertTrue(workspace.removed())

    def test_cleanup_failure_without_primary_refuses_even_when_directory_was_removed(self):
        with tempfile.TemporaryDirectory() as parent:
            workspace = fixture.PrivateInputs(parent)
            with self.assertRaisesRegex(OpsError, '^owned_private_input_cleanup_failed$'):
                with workspace:
                    real_cleanup = workspace.owner.cleanup
                    def cleanup_then_fail():
                        real_cleanup()
                        raise OSError('private followup diagnostic')
                    workspace.owner.cleanup = cleanup_then_fail
            self.assertTrue(workspace.removed())
            self.assertTrue(workspace.cleanup_failed)

    def test_private_removal_readback_does_not_treat_dangling_symlink_as_removed(self):
        with tempfile.TemporaryDirectory() as parent:
            workspace = fixture.PrivateInputs(parent)
            with workspace: pass
            workspace.path.symlink_to(Path(parent) / 'missing')
            self.assertFalse(workspace.removed())

    def test_failed_positive_comparison_reports_actual_cleanup_without_becoming_a_pass(self):
        self.failed_positive_fixture(comparison=False)

    def test_failed_comparison_is_retained_before_private_inputs_are_removed(self):
        self.failed_positive_fixture(comparison=True)

    def failed_positive_fixture(self, comparison):
        # Controlled Docker command responses exercise orchestration/refusal only.
        # The real TemporaryDirectory and removal readback are not mocked.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            audit = root / 'artifacts/published-container-image-audit/report.json'
            audit.parent.mkdir(parents=True)
            source = 'a' * 40
            value = {'contract': 'accesslobby.published-container-image-audit.v1', 'passed': True,
                     'sourceCommit': source, 'vulnerabilityCoverageComplete': True,
                     'publication': {'sourceSha': source, 'repository': 'WB-DevWorld/AccessLobby'},
                     'publishedImageMapping': []}
            for number, role in enumerate(fixture.inspection.ROLES, 1):
                value['publishedImageMapping'].append({'role': role,
                    'publishedReference': 'ghcr.io/wb-devworld/accesslobby-' + role + '@sha256:' + str(number) * 64,
                    'manifest': {'kind': 'single-runtime-platform-index', 'platform': 'linux/amd64',
                                 'configDigest': 'sha256:' + format(number + 5, 'x') * 64,
                                 'platformManifestDigest': 'sha256:' + format(number + 10, 'x') * 64}})
            audit.write_text(json.dumps(value))
            docker = root / 'docker'; docker.write_text('#!/bin/sh\nexit 99\n'); docker.chmod(0o700)
            containers = {}
            def command(arguments, **options):
                args = arguments[1:]
                if args[:2] == ['image', 'inspect']: raise OpsError('operation_command_failed')
                if args[0] in {'pull'} or args[:2] == ['container', 'start'] or args[:2] == ['image', 'rm']: return b''
                if args[:2] == ['container', 'ls']: return '\n'.join(containers).encode()
                if args[0] == 'create':
                    identity = str(len(containers) + 1) * 64
                    get = lambda prefix: next(item[len(prefix):] for item in args if item.startswith(prefix))
                    containers[identity] = {'id': identity, 'name': '/' + get('--name='),
                        'owner': get('--label=' + fixture.LABEL + '='),
                        'project': get('--label=com.docker.compose.project='),
                        'service': get('--label=com.docker.compose.service=')}
                    return identity.encode()
                if args[:2] == ['container', 'inspect']: return json.dumps(containers[args[-1]]).encode()
                if args[:2] == ['container', 'rm']:
                    containers.clear(); return b''
                raise AssertionError('Unexpected controlled fixture command')
            error = fixture.inspection.ProjectionReadError(OpsError('operation_command_failed'), 'container-state')
            error.component_role = 'api'
            positive = {'passed': False, 'configBytesReadBack': False,
                        'components': [{'role': 'api', 'candidateRuntimeIdentityMatched': False,
                                        'failures': ['runtime_identity_mismatch']}],
                        'failures': [{'role': 'api', 'code': 'runtime_identity_mismatch'}]}
            with patch.object(fixture, 'ROOT', root), patch.object(fixture, 'context', return_value='b' * 40), \
                 patch.object(fixture.shutil, 'which', return_value=str(docker)), \
                 patch.dict(os.environ, {'RUNNER_TEMP': str(root), 'DOCKER_CONFIG': str(root / 'absent')}), \
                 patch.object(fixture, 'run_tool', side_effect=command), \
                 patch.object(fixture.inspection, 'inspect', side_effect=None if comparison else error,
                              return_value=positive):
                report = fixture.execute(source, audit, root / 'artifacts/deployment-inspection')
            self.assertFalse(report['passed'])
            self.assertFalse(report['positiveComparisonPassed'])
            if comparison:
                self.assertEqual(report['reason'], 'actual_positive_comparison_failed')
                self.assertEqual(report['failure'], {'phase': 'positive-comparison'})
                self.assertEqual(report['positive'], positive)
                retained = json.loads((root / 'artifacts/deployment-inspection/report.json').read_text())
                self.assertEqual(retained['positive'], positive)
            else:
                self.assertEqual(report['reason'], 'operation_command_failed')
                self.assertEqual(report['failure'], {'phase': 'positive-comparison', 'component': 'api', 'projection': 'container-state'})
                self.assertNotIn('positive', report)
            self.assertEqual(report['cleanup'], {'passed': True, 'containersRemoved': 5, 'newImageReferencesRemoved': 5,
                                                'privateInputsRemoved': True, 'privateInputsCleanupFailed': False})
            self.assertEqual(list(root.glob('al-deployment-inputs-*')), [])
            self.assertFalse(containers)
            self.assertNotIn(str(root), json.dumps(report))


if __name__=='__main__':unittest.main()
