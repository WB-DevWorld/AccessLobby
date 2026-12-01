"""CI context and owned-cleanup refusals; these do not fake a Docker pass."""
import copy
import os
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


if __name__=='__main__':unittest.main()
