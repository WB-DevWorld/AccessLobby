import copy
import io
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch
import uuid

import privileged_mfa as mfa


class NativeApiFixture:
    """Stateful REST contract fixture, never a claim of native enforcement."""
    def __init__(self, profile='platform'):
        self.config = {'contract': mfa.CONTRACT, 'base': 'http://127.0.0.1:8080', 'realm': 'accesslobby-first-party' if profile == 'platform' else 'master',
                       'profile': profile, 'client_id': 'accesslobby-web' if profile == 'platform' else 'security-admin-console',
                       'targets': [str(uuid.uuid4())], 'reference': 'owned-mfa-test'}
        self.realm = {'browserFlow': 'browser', 'registrationFlow': 'registration', 'resetCredentialsFlow': 'reset credentials',
                      'adminEventsEnabled': True, 'adminEventsDetailsEnabled': False}
        self.client = {'id': str(uuid.uuid4()), 'clientId': self.config['client_id'], 'protocol': 'openid-connect',
                       'standardFlowEnabled': True, 'directAccessGrantsEnabled': False, 'implicitFlowEnabled': False,
                       'redirectUris': ['https://preserve.invalid/callback'], 'attributes': {'preserve': 'unchanged'},
                       'protocolMappers': [], 'secret': 'never-return-client-secret'}
        self.flows, self.rows, self.settings = {}, {}, {}
        self.flow('browser')
        self.rows['browser'] = [{'id': str(uuid.uuid4()), 'providerId': 'auth-username-password-form', 'authenticationFlow': False, 'requirement': 'REQUIRED'}]
        self.user = {'id': self.config['targets'][0], 'enabled': True, 'notBefore': 0, 'requiredActions': ['VERIFY_PROFILE'], 'email': 'never-return@example.invalid'}
        self.credentials = [{'id': str(uuid.uuid4()), 'type': 'password', 'createdDate': 1}, {'id': str(uuid.uuid4()), 'type': 'otp', 'createdDate': 2, 'secretData': 'never-return-seed'}]
        self.sessions, self.events, self.writes = [{'id': str(uuid.uuid4())}], [], []
        self.version, self.fail_at = mfa.VERSION, None
        self.enable_commits_then_fails, self.ignore_factor_delete = False, False
        self.scope_mappers = []

    def flow(self, alias):
        self.flows[alias] = {'id': str(uuid.uuid4()), 'alias': alias, 'providerId': 'basic-flow', 'topLevel': True, 'builtIn': False}
        self.rows[alias] = []

    def expanded(self, alias, level=0):
        result = []
        for index, row in enumerate(self.rows[alias]):
            result.append({**row, 'level': level, 'index': index})
            if row.get('authenticationFlow'):
                child = next(flow['alias'] for flow in self.flows.values() if flow['id'] == row['flowId'])
                result += self.expanded(child, level + 1)
        return copy.deepcopy(result)

    def call(self, path='', method='GET', body=None, *, server=False):
        if server:
            return {'systemInfo': {'version': self.version}}
        if method != 'GET':
            self.writes.append((path, method, copy.deepcopy(body)))
            if path == self.fail_at:
                raise mfa.Refusal('owned_fixture_failure')
        if path == '':
            if method != 'GET':
                raise AssertionError('The helper must never replace realm settings/default flows')
            return copy.deepcopy(self.realm)
        if path.startswith('/clients?'):
            return [copy.deepcopy(self.client)]
        if path in ['/clients/' + self.client['id'] + '/default-client-scopes', '/clients/' + self.client['id'] + '/optional-client-scopes']:
            return [{'id': 'owned-scope'}] if self.scope_mappers else []
        if path == '/client-scopes/owned-scope/protocol-mappers/models':
            return self.scope_mappers
        if path == '/clients/' + self.client['id']:
            if method == 'PUT':
                self.client.update(copy.deepcopy(body))
            return copy.deepcopy(self.client)
        if path == '/authentication/flows':
            if method == 'POST':
                self.flow(body['alias'])
            return copy.deepcopy(list(self.flows.values()))
        if path.startswith('/authentication/config/'):
            return copy.deepcopy(self.settings[path.rsplit('/', 1)[-1]])
        if path == '/authentication/executions':
            alias = next(flow['alias'] for flow in self.flows.values() if flow['id'] == body['parentFlow'])
            self.rows[alias].append({'id': str(uuid.uuid4()), 'flowId': body['flowId'], 'authenticationFlow': True, 'requirement': body['requirement']})
            return
        if path.startswith('/authentication/executions/') and path.endswith('/config'):
            execution = path.split('/')[3]
            key = str(uuid.uuid4())
            self.settings[key] = copy.deepcopy(body)
            next(row for rows in self.rows.values() for row in rows if row['id'] == execution)['authenticationConfig'] = key
            return
        if path.startswith('/authentication/flows/'):
            from urllib.parse import unquote
            alias = unquote(path.split('/')[3])
            if path.endswith('/copy'):
                self.flow(body['newName'])
                self.rows[body['newName']] = copy.deepcopy(self.rows[alias])
                for row in self.rows[body['newName']]:
                    row['id'] = str(uuid.uuid4())
                return
            if path.endswith('/executions/flow'):
                self.flow(body['alias'])
                self.rows[alias].append({'id': str(uuid.uuid4()), 'flowId': self.flows[body['alias']]['id'], 'authenticationFlow': True, 'requirement': 'DISABLED'})
                return
            if path.endswith('/executions/execution'):
                self.rows[alias].append({'id': str(uuid.uuid4()), 'providerId': body['provider'], 'authenticationFlow': False, 'requirement': 'DISABLED'})
                return
            if path.endswith('/executions'):
                if method == 'PUT':
                    next(row for rows in self.rows.values() for row in rows if row['id'] == body['id'])['requirement'] = body['requirement']
                return self.expanded(alias)
        if path == '/admin-events?max=100':
            return copy.deepcopy(self.events)
        base = '/users/' + self.user['id']
        if path.startswith(base):
            if method != 'GET':
                self.events.append({'id': str(uuid.uuid4()), 'resourcePath': path[1:], 'operationType': 'ACTION'})
            if path == base:
                if method == 'PUT':
                    self.user.update({key: value for key, value in copy.deepcopy(body).items() if key != 'notBefore'})
                    if body.get('enabled') is True and self.enable_commits_then_fails:
                        raise mfa.Refusal('owned_enable_response_lost')
                return copy.deepcopy(self.user)
            if path == base + '/credentials':
                return copy.deepcopy(self.credentials)
            if path == base + '/sessions':
                return copy.deepcopy(self.sessions)
            if path == base + '/logout':
                self.sessions = []
                self.user['notBefore'] = int(time.time())
                return
            if path == base + '/reset-password':
                return
            if method == 'DELETE' and '/credentials/' in path:
                if not self.ignore_factor_delete:
                    self.credentials = [value for value in self.credentials if value['id'] != path.rsplit('/', 1)[-1]]
                return
        raise AssertionError('Unexpected private resource in contract fixture')


class PrivilegedMfaTests(unittest.TestCase):
    def test_plan_is_read_only_and_exposes_no_provider_secret_or_enrollment_claim(self):
        fixture = NativeApiFixture()
        policy = mfa.Policy(fixture.config, fixture)
        report = policy.report(policy.inspect())
        self.assertEqual(fixture.writes, [])
        self.assertFalse(report['nativeBrowserQualified'])
        self.assertFalse(report['applicationAssuranceQualified'])
        self.assertNotIn('never-return', json.dumps(report))
        self.assertEqual(report['targetCount'], 1)

    def test_platform_apply_is_one_client_only_preserves_original_and_never_claims_native_qualification(self):
        fixture = NativeApiFixture()
        policy = mfa.Policy(fixture.config, fixture)
        before = copy.deepcopy(fixture.realm)
        original_primary = policy.shape('browser')
        report = policy.apply(policy.inspect()['baselineHash'])
        self.assertTrue(report['changed'])
        self.assertFalse(report['nativeBrowserQualified'])
        self.assertFalse(report['existingAccessTokensRevoked'])
        self.assertEqual(fixture.realm, before)
        self.assertEqual(policy.shape('browser'), original_primary)
        self.assertEqual(policy.shape(policy.alias + '-primary'), original_primary)
        self.assertEqual(fixture.client['redirectUris'], ['https://preserve.invalid/callback'])
        self.assertEqual(fixture.client['attributes']['preserve'], 'unchanged')
        self.assertNotIn('minimum.acr.value', fixture.client['attributes'])
        policy.require_policy(policy.inspect())
        write_count = len(fixture.writes)
        self.assertFalse(policy.apply(policy.inspect()['baselineHash'])['changed'])
        self.assertEqual(len(fixture.writes), write_count)
        self.assertFalse(any(path.startswith('/users') for path, _, _ in fixture.writes))

    def test_iam_console_uses_minimum_acr_and_native_conditions_not_fake_mapper_or_default_only(self):
        fixture = NativeApiFixture('iam-console')
        policy = mfa.Policy(fixture.config, fixture)
        policy.apply(policy.inspect()['baselineHash'])
        self.assertEqual(fixture.client['attributes']['minimum.acr.value'], '2')
        self.assertEqual(json.loads(fixture.client['attributes']['acr.loa.map']), {'1': 1, '2': 2})
        self.assertEqual(fixture.client['protocolMappers'], [])
        self.assertEqual(policy.shape(policy.alias + '-loa2')[0]['config'], mfa.LOA)

    def test_stale_version_unsafe_client_fake_claim_and_mapping_conflict_fail_before_mutation(self):
        for mutate, code in [
            (lambda fixture: setattr(fixture, 'version', '26.7.5'), 'qualified_engine_version_required'),
            (lambda fixture: fixture.client.update(directAccessGrantsEnabled=True), 'safe_browser_client_profile_required'),
            (lambda fixture: fixture.client.update(protocolMappers=[{'protocolMapper': 'oidc-hardcoded-claim-mapper', 'config': {'claim.name': 'acr'}}]), 'non_native_assurance_mapper_refused'),
            (lambda fixture: setattr(fixture, 'scope_mappers', [{'protocolMapper': 'oidc-usermodel-attribute-mapper', 'config': {'claim.name': 'acr'}}]), 'non_native_assurance_mapper_refused')]:
            fixture = NativeApiFixture()
            mutate(fixture)
            with self.assertRaisesRegex(mfa.Refusal, code):
                mfa.Policy(fixture.config, fixture).inspect()
            self.assertEqual(fixture.writes, [])
        fixture = NativeApiFixture()
        policy = mfa.Policy(fixture.config, fixture)
        with self.assertRaisesRegex(mfa.Refusal, 'stale_privileged_policy_plan'):
            policy.apply('0' * 64)
        self.assertEqual(fixture.writes, [])
        fixture.client['attributes']['acr.loa.map'] = '{"2":1}'
        with self.assertRaisesRegex(mfa.Refusal, 'existing_acr_mapping_conflict'):
            policy.apply(policy.inspect()['baselineHash'])
        self.assertEqual(fixture.writes, [])

    def test_native_recovery_rotates_temporary_password_ends_sessions_removes_only_selected_factors_and_is_audited(self):
        fixture = NativeApiFixture()
        policy = mfa.Policy(fixture.config, fixture)
        policy.apply(policy.inspect()['baselineHash'])
        report = policy.recover(policy.inspect()['targetStateHash'], 'Recovery-' + 'x' * 32)
        self.assertTrue(report['nativeAuditObserved'])
        self.assertTrue(report['enrollmentPending'])
        self.assertFalse(report['recoveryQualified'])
        self.assertFalse(report['productionQualified'])
        self.assertEqual(fixture.sessions, [])
        self.assertEqual([value['type'] for value in fixture.credentials], ['password'])
        self.assertEqual(fixture.user['requiredActions'], ['CONFIGURE_TOTP', 'UPDATE_PASSWORD', 'VERIFY_PROFILE'])
        self.assertTrue(fixture.user['enabled'])
        reset = next(body for path, method, body in fixture.writes if path.endswith('/reset-password'))
        self.assertTrue(reset['temporary'])
        self.assertNotIn('Recovery-', json.dumps(report))
        self.assertTrue(report['applicationSessionCutoffRequired'])

    def test_recovery_stale_missing_audit_and_partial_failure_fail_closed_without_reenabling(self):
        fixture = NativeApiFixture()
        policy = mfa.Policy(fixture.config, fixture)
        policy.apply(policy.inspect()['baselineHash'])
        count = len(fixture.writes)
        with self.assertRaisesRegex(mfa.Refusal, 'stale_or_ambiguous'):
            policy.recover('0' * 64, 'r' * 32)
        self.assertEqual(len(fixture.writes), count)
        fixture.realm['adminEventsEnabled'] = False
        with self.assertRaisesRegex(mfa.Refusal, 'native_admin_audit'):
            policy.recover(policy.inspect()['targetStateHash'], 'r' * 32)
        self.assertEqual(len(fixture.writes), count)
        fixture.realm['adminEventsEnabled'] = True
        fixture.fail_at = '/users/' + fixture.user['id'] + '/reset-password'
        with self.assertRaisesRegex(mfa.Refusal, 'owned_fixture_failure'):
            policy.recover(policy.inspect()['targetStateHash'], 'r' * 32)
        self.assertFalse(fixture.user['enabled'])

    def test_ambiguous_enable_response_and_unremoved_factors_cannot_leave_recovery_enabled(self):
        for fault, expected in [('enable_commits_then_fails', 'owned_enable_response_lost'), ('ignore_factor_delete', 'native_recovery_state_not_confirmed')]:
            fixture = NativeApiFixture()
            policy = mfa.Policy(fixture.config, fixture)
            policy.apply(policy.inspect()['baselineHash'])
            setattr(fixture, fault, True)
            with self.assertRaisesRegex(mfa.Refusal, expected):
                policy.recover(policy.inspect()['targetStateHash'], 'r' * 32)
            self.assertFalse(fixture.user['enabled'])

    def test_configuration_rejects_unknown_realms_clients_targets_and_public_http(self):
        valid = NativeApiFixture().config
        for changed in [{'realm': 'another-existing-realm'}, {'client_id': 'wordpress'}, {'base': 'http://iam.public.invalid'},
                        {'targets': ['email@example.invalid']}, {'targets': valid['targets'] * 2}, {'realm': '../master'}, {'reference': 'contains spaces'}]:
            with self.assertRaises(mfa.Refusal):
                mfa.configuration({**valid, **changed})
        self.assertEqual(mfa.configuration(valid), valid)

    def test_credentials_are_private_files_and_receipts_are_exclusive(self):
        # Shared tmpfs roots may be world-writable on the actual runner. The
        # production guard must keep rejecting them, even with a private leaf.
        with tempfile.TemporaryDirectory(dir=Path.home().resolve()) as temporary:
            root = Path(temporary)
            value = root / 'secret'
            value.write_text('private')
            value.chmod(0o600)
            self.assertEqual(mfa.protected(value), b'private')
            symbolic = root / 'alias'
            symbolic.symlink_to(value)
            with self.assertRaises(mfa.Refusal):
                mfa.protected(symbolic)
            weak = root / 'owned-unsafe-parent'
            weak.mkdir(mode=0o700)
            weak_value = weak / 'secret'
            weak_value.write_text('private')
            weak_value.chmod(0o600)
            weak.chmod(0o777)
            with self.assertRaisesRegex(mfa.Refusal, 'unsafe_protected_path'):
                mfa.protected(weak_value)
            receipt = root / 'receipt'
            mfa.write_receipt(receipt, {'state': 'started_result_unknown'})
            self.assertEqual(receipt.stat().st_mode & 0o777, 0o600)
            with self.assertRaises(mfa.Refusal):
                mfa.write_receipt(receipt, {'state': 'overwritten'})
            config = NativeApiFixture().config
            with mfa.mutation_lock(value, config):
                with self.assertRaisesRegex(mfa.Refusal, 'private_policy_writer_already_running'):
                    with mfa.mutation_lock(value, config):
                        self.fail('Concurrent writer entered the same protected realm')


if __name__ == '__main__':
    unittest.main()
