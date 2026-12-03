import copy
import io
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread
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
        self.rows['browser'] = [{'id': str(uuid.uuid4()), 'providerId': 'auth-username-password-form', 'authenticationFlow': False, 'requirement': 'REQUIRED', 'priority': 0}]
        self.user = {'id': self.config['targets'][0], 'enabled': True, 'notBefore': 0, 'requiredActions': ['VERIFY_PROFILE'], 'email': 'never-return@example.invalid'}
        self.credentials = [{'id': str(uuid.uuid4()), 'type': 'password', 'createdDate': 1}, {'id': str(uuid.uuid4()), 'type': 'otp', 'createdDate': 2, 'secretData': 'never-return-seed'}]
        self.sessions, self.events, self.writes = [{'id': str(uuid.uuid4())}], [], []
        self.version, self.fail_at = mfa.VERSION, None
        self.enable_commits_then_fails, self.ignore_factor_delete = False, False
        self.scope_mappers = []

    def flow(self, alias, top_level=True):
        self.flows[alias] = {'id': str(uuid.uuid4()), 'alias': alias, 'providerId': 'basic-flow', 'topLevel': top_level, 'builtIn': False}
        self.rows[alias] = []

    def next_priority(self, alias):
        return max((row['priority'] for row in self.rows[alias]), default=-1) + 1

    def expanded(self, alias, level=0):
        result = []
        for index, row in enumerate(sorted(self.rows[alias], key=lambda value: value['priority'])):
            value = {**row, 'level': level, 'index': index}
            if row.get('authenticationFlow'):
                child = next(flow['alias'] for flow in self.flows.values() if flow['id'] == row['flowId'])
                value['displayName'] = child
                result.append(value)
                result += self.expanded(child, level + 1)
            else:
                # Native provider rows omit the unset authenticationFlow flag.
                value.pop('authenticationFlow', None)
                result.append(value)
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
                return
            # AuthenticationManagementResource.getFlows filters isTopLevel().
            return copy.deepcopy([flow for flow in self.flows.values() if flow['topLevel']])
        if path.startswith('/authentication/flows/') and path.count('/') == 3 and method in ['GET', 'PUT']:
            flow = next(flow for flow in self.flows.values() if flow['id'] == path.rsplit('/', 1)[-1])
            if method == 'PUT':
                flow.update(copy.deepcopy(body))
            return copy.deepcopy(flow)
        if path.startswith('/authentication/config/'):
            return copy.deepcopy(self.settings[path.rsplit('/', 1)[-1]])
        if path == '/authentication/executions':
            alias = next(flow['alias'] for flow in self.flows.values() if flow['id'] == body['parentFlow'])
            self.rows[alias].append({'id': str(uuid.uuid4()), 'flowId': body['flowId'], 'authenticationFlow': True, 'requirement': body['requirement'], 'priority': body.get('priority', self.next_priority(alias))})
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
                self.flow(body['newName'], self.flows[alias]['topLevel'])
                self.rows[body['newName']] = copy.deepcopy(self.rows[alias])
                for row in self.rows[body['newName']]:
                    row['id'] = str(uuid.uuid4())
                return
            if path.endswith('/executions/flow'):
                self.flow(body['alias'], top_level=False)
                self.rows[alias].append({'id': str(uuid.uuid4()), 'flowId': self.flows[body['alias']]['id'], 'authenticationFlow': True, 'requirement': 'DISABLED', 'priority': self.next_priority(alias)})
                return
            if path.endswith('/executions/execution'):
                self.rows[alias].append({'id': str(uuid.uuid4()), 'providerId': body['provider'], 'authenticationFlow': False, 'requirement': 'DISABLED', 'priority': self.next_priority(alias)})
                return
            if path.endswith('/executions'):
                if method == 'PUT':
                    row = next(row for rows in self.rows.values() for row in rows if row['id'] == body['id'])
                    row['requirement'] = body['requirement']
                    # Native primitive int deserialization resets omitted
                    # priorities to0; this must not be hidden by the fixture.
                    row['priority'] = body.get('priority', 0)
                    return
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

    def test_native_top_level_inventory_and_primitive_priority_do_not_break_child_readback_or_order(self):
        fixture = NativeApiFixture()
        policy = mfa.Policy(fixture.config, fixture)
        policy.apply(policy.inspect()['baselineHash'])
        listed = {flow['alias'] for flow in fixture.call('/authentication/flows')}
        for suffix in ['-authentication', '-loa1', '-loa2', '-primary']:
            self.assertNotIn(policy.alias + suffix, listed)
            self.assertFalse(fixture.flows[policy.alias + suffix]['topLevel'])
        self.assertEqual([row['priority'] for row in fixture.expanded(policy.alias) if row['level'] == 0], [0, 1])
        self.assertEqual([row['priority'] for row in fixture.expanded(policy.alias + '-authentication') if row['level'] == 0], [0, 1])
        self.assertEqual([row['priority'] for row in fixture.expanded(policy.alias + '-loa2')], [0, 1])
        for path, method, body in fixture.writes:
            if path.endswith('/executions') and method == 'PUT':
                self.assertIn('priority', body)
        policy.require_policy(policy.inspect())

    def test_embedded_primary_cannot_be_a_second_top_level_root_or_foreign_flow(self):
        fixture = NativeApiFixture()
        policy = mfa.Policy(fixture.config, fixture)
        policy.apply(policy.inspect()['baselineHash'])
        primary = fixture.flows[policy.alias + '-primary']
        self.assertFalse(primary['topLevel'])
        self.assertTrue(fixture.flows['browser']['topLevel'])
        primary['topLevel'] = True
        with self.assertRaisesRegex(mfa.Refusal, 'managed_subflow_readback_required'):
            policy.require_policy(policy.inspect())
        primary['topLevel'] = False
        primary['builtIn'] = True
        with self.assertRaisesRegex(mfa.Refusal, 'managed_subflow_readback_required'):
            policy.require_policy(policy.inspect())

    def test_child_identity_readback_rejects_ambiguous_or_unrelated_native_models(self):
        fixture = NativeApiFixture()
        policy = mfa.Policy(fixture.config, fixture)
        policy.apply(policy.inspect()['baselineHash'])
        child = fixture.flows[policy.alias + '-loa1']
        child['topLevel'] = True
        with self.assertRaisesRegex(mfa.Refusal, 'managed_subflow_readback_required'):
            policy.require_policy(policy.inspect())
        child['topLevel'] = False
        row = fixture.rows[policy.alias + '-authentication'][0]
        fixture.rows[policy.alias + '-authentication'].append(copy.deepcopy(row))
        with self.assertRaisesRegex(mfa.Refusal, 'managed_subflow_readback_required'):
            policy.require_policy(policy.inspect())

    def test_actual_http_status_and_invalid_json_are_categorical_without_private_response_data(self):
        private_value = 'private-url-token-body-canary'
        class Handler(BaseHTTPRequestHandler):
            status = 403
            def do_GET(self):
                self.send_response(self.status)
                self.end_headers()
                self.wfile.write(private_value.encode())
            def log_message(self, *args):
                pass
        server = HTTPServer(('127.0.0.1', 0), Handler)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            admin = mfa.Admin('http://127.0.0.1:' + str(server.server_port), 'master', 'a' * 24)
            policy = mfa.Policy(NativeApiFixture().config, admin)
            policy.stage = 'apply_create_wrapper'
            with self.assertRaisesRegex(mfa.Refusal, 'private_admin_operation_refused'):
                admin.call('/authentication/flows')
            self.assertEqual(mfa.failure_diagnostic(policy), {'stage': 'apply_create_wrapper', 'httpStatus': 403, 'httpCategory': 'http_refused'})
            Handler.status = 200
            with self.assertRaisesRegex(mfa.Refusal, 'private_admin_unavailable'):
                admin.call('/authentication/flows')
            diagnostic = mfa.failure_diagnostic(policy)
            self.assertEqual(diagnostic['httpStatus'], 200)
            self.assertEqual(diagnostic['httpCategory'], 'invalid_json')
            self.assertNotIn(private_value, json.dumps(diagnostic))
        finally:
            server.shutdown()
            server.server_close()

    def test_actual_http_incomplete_ambiguous_and_oversized_framing_never_acknowledges_native_reply(self):
        class Handler(BaseHTTPRequestHandler):
            headers_to_send = []
            content = b'{"enabled":false}'
            def do_GET(self):
                self.send_response(200)
                for name, value in self.headers_to_send:
                    self.send_header(name, value)
                self.send_header('Connection', 'close')
                self.end_headers()
                self.wfile.write(self.content)
            def log_message(self, *args):
                pass
        server = HTTPServer(('127.0.0.1', 0), Handler)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            admin = mfa.Admin('http://127.0.0.1:' + str(server.server_port), 'master', 'a' * 24)
            policy = mfa.Policy(NativeApiFixture().config, admin)
            for headers, category in [
                ([('Content-Length', str(len(Handler.content) + 10))], 'response_framing'),
                ([('Content-Length', '-1')], 'response_framing'),
                ([('Content-Length', 'private-length-canary')], 'response_framing'),
                ([('Content-Length', str(len(Handler.content))), ('Content-Length', '999')], 'response_framing'),
                ([('Content-Length', str(2 * 1024 * 1024 + 1))], 'response_limit'),
            ]:
                with self.subTest(headers=headers):
                    Handler.headers_to_send = headers
                    with self.assertRaises(mfa.Refusal):
                        admin.call('/users/' + str(uuid.uuid4()))
                    diagnostic = mfa.failure_diagnostic(policy)
                    self.assertEqual(diagnostic['httpStatus'], 200)
                    self.assertEqual(diagnostic['httpCategory'], category)
                    self.assertNotIn('private-length-canary', json.dumps(diagnostic))
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)

    def test_actual_http_complete_json_and_native_empty_creation_deletion_replies_remain_supported(self):
        class Handler(BaseHTTPRequestHandler):
            status, content, declared = 200, b'{"enabled":false}', True
            def do_GET(self):
                self.send_response(self.status)
                self.send_header('Connection', 'close')
                if self.declared:
                    self.send_header('Content-Length', str(len(self.content)))
                self.end_headers()
                self.wfile.write(self.content)
            do_POST = do_GET
            do_DELETE = do_GET
            def log_message(self, *args):
                pass
        server = HTTPServer(('127.0.0.1', 0), Handler)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            admin = mfa.Admin('http://127.0.0.1:' + str(server.server_port), 'master', 'a' * 24)
            for method, status, content, declared, expected in [
                ('GET', 200, b'{"enabled":false}', True, {'enabled': False}),
                ('GET', 200, b'{"enabled":false}', False, {'enabled': False}),
                ('POST', 201, b'', True, None),
                ('DELETE', 204, b'', True, None),
            ]:
                with self.subTest(status=status, declared=declared):
                    Handler.status, Handler.content, Handler.declared = status, content, declared
                    self.assertEqual(admin.call('/owned-fixture', method), expected)
                    self.assertEqual(admin.last_http_category, 'success')
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)
            thread.join(timeout=2)
            self.assertFalse(thread.is_alive())

    def test_cli_generic_failure_exports_only_allowlisted_stage_and_http_metadata(self):
        private_value = 'private-exception-token-reference-canary'
        def failed_apply(policy, expected):
            policy.stage = 'apply_add_authentication'
            policy.admin.last_http_status, policy.admin.last_http_category = 200, 'success'
            raise KeyError(private_value)
        with tempfile.TemporaryDirectory(dir=Path.home().resolve()) as temporary:
            config = Path(temporary) / 'config'
            config.write_text(json.dumps(NativeApiFixture().config))
            config.chmod(0o600)
            output = io.StringIO()
            with patch.object(mfa.Policy, 'apply', failed_apply), redirect_stdout(output):
                code = mfa.main(['apply', '--config', str(config), '--expected-hash', '0' * 64, '--receipt', str(Path(temporary) / 'receipt')], input_stream=io.BytesIO(b'a' * 24))
            self.assertEqual(code, 1)
            value = json.loads(output.getvalue())
            self.assertEqual(value['error'], 'private_mfa_operation_failed')
            self.assertEqual(value['diagnostic'], {'stage': 'apply_add_authentication', 'httpStatus': 200, 'httpCategory': 'success'})
            self.assertNotIn(private_value, output.getvalue())
            self.assertNotIn(str(config), output.getvalue())

    def test_stale_version_unsafe_client_fake_claim_and_mapping_conflict_fail_before_mutation(self):
        for mutate, code in [
            (lambda fixture: setattr(fixture, 'version', '26.7.4'), 'qualified_engine_version_required'),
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

    def test_operator_interruption_during_recovery_disables_target_before_propagating(self):
        for exception in (KeyboardInterrupt, SystemExit):
            for phase in ('password-reset', 'enable'):
                with self.subTest(exception=exception.__name__, phase=phase):
                    fixture = NativeApiFixture()
                    policy = mfa.Policy(fixture.config, fixture)
                    policy.apply(policy.inspect()['baselineHash'])
                    original = fixture.call
                    interrupted = []
                    target = '/users/' + fixture.user['id']
                    def interrupt(path='', method='GET', body=None, **kwargs):
                        result = original(path, method, body, **kwargs)
                        selected = path == target + '/reset-password' if phase == 'password-reset' else path == target and body == {'enabled': True}
                        if method == 'PUT' and selected and not interrupted:
                            interrupted.append(True)
                            raise exception('owned_operator_interrupt')
                        return result
                    fixture.call = interrupt
                    with self.assertRaisesRegex(exception, 'owned_operator_interrupt'):
                        policy.recover(policy.inspect()['targetStateHash'], 'Recovery-' + 'x' * 32)
                    self.assertEqual(interrupted, [True])
                    self.assertIs(fixture.user['enabled'], False)
                    self.assertEqual(fixture.writes[-1], (target, 'PUT', {'enabled': False}))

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
