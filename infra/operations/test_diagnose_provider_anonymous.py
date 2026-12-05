"""Actual native curl against owned TLS only; no existing provider requests."""
import copy
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import shutil
import signal
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

import diagnose_provider_anonymous as diagnostic
from ops_core import OpsError

STAMP = '2026-12-04T03:15:00Z'
HTTP_STAMP = 'Fri, 04 Dec 2026 03:15:00 GMT'


class HeadersHandler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'AmazonS3'
    sys_version = ''

    def do_GET(self):
        self.server.requests.append({'method': self.command, 'target': self.path,
                                     'headers': {name.lower(): value for name, value in self.headers.items()}})
        if self.server.before_headers:
            self.server.release.wait(3)
            return
        role = 'iam' if '/iam/' in self.path else 'identity'
        self.send_response(self.server.status)
        self.send_header('Content-Length', '94185')
        self.send_header('Content-Type', self.server.content_type)
        self.send_header('ETag', '"owned-etag-' + role + '"')
        self.send_header('Last-Modified', HTTP_STAMP)
        self.send_header('x-amz-version-id', 'owned-version-' + role)
        self.send_header('x-amz-request-id', self.server.request_id)
        self.send_header('x-amz-id-2', 'OWNEDfixtureBase64+/==')
        if self.server.status == 302:
            self.send_header('Location', 'https://must-not-follow.example.invalid/private')
        if self.server.duplicate:
            self.send_header('x-amz-request-id', 'OTHERID')
        if self.server.ambiguous_framing:
            self.send_header('Transfer-Encoding', 'chunked')
        if self.server.long_header:
            self.send_header('X-Oversize', 'x' * 20000)
        if self.server.many_headers:
            for index in range(110):
                self.send_header('X-Fixture-' + str(index), 'value')
        self.end_headers()
        self.wfile.flush()
        if self.server.send_body:
            try:
                self.wfile.write(b'private-owned-body-must-never-be-exported')
            except OSError:
                pass
        else:
            # Native client must return while this response body is unavailable.
            self.server.release.wait(3)

    def do_HEAD(self):
        self.server.requests.append({'method': self.command, 'target': self.path, 'headers': {}})
        self.send_error(405)

    def log_message(self, *_args):
        pass


class IndependentProviderDiagnosticTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory(prefix='al-independent-curl-')
        cls.root = Path(cls.directory.name)
        # Keep the tool guard intact: provided executor binaries are nobody-owned.
        # These are an exact owned fixture copy, never an installed host client.
        cls.curl = cls.root / 'curl'
        shutil.copyfile('/usr/bin/curl', cls.curl); cls.curl.chmod(0o700)
        assert cls.curl.read_bytes() == Path('/usr/bin/curl').read_bytes()
        cls.cert, cls.key = cls.root / 'tls.pem', cls.root / 'tls.key'
        subprocess.run(['/usr/bin/openssl', 'req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-days', '2',
                        '-keyout', str(cls.key), '-out', str(cls.cert), '-subj', '/CN=provider.fixture.invalid',
                        '-addext', 'subjectAltName=DNS:provider.fixture.invalid'],
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       timeout=30, check=True)
        cls.key.chmod(0o600); cls.cert.chmod(0o600)
        cls.server = ThreadingHTTPServer(('127.0.0.1', 0), HeadersHandler)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cls.cert, cls.key)
        cls.server.socket = context.wrap_socket(cls.server.socket, server_side=True)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.release.set()
        cls.server.shutdown(); cls.server.server_close(); cls.thread.join(timeout=3)
        cls.directory.cleanup()

    def setUp(self):
        self.case_directory = tempfile.TemporaryDirectory(prefix='case-', dir=self.root)
        self.addCleanup(self.case_directory.cleanup)
        self.case = Path(self.case_directory.name)
        self.output = self.case / 'previous-refused-inspection'
        self.output.mkdir(mode=0o700)
        self.config_path = self.case / 'selected.json'
        self.server.requests = []
        self.server.release = threading.Event()
        self.server.status = 400
        self.server.content_type = 'application/xml'
        self.server.request_id = 'OWNEDREQUEST123'
        for field in ['before_headers', 'duplicate', 'ambiguous_framing', 'long_header', 'many_headers', 'send_body']:
            setattr(self.server, field, False)
        self.addCleanup(self.server.release.set)
        self.config = {'contract': diagnostic.INSPECTION, 'approved_read_only': True,
                       'storage': {'endpoint': f'https://provider.fixture.invalid:{self.server.server_port}',
                                   'bucket': 'fixture-bucket', 'region': 'fixture-region',
                                   'credentials_file': str(self.case / 'intentionally-absent-credentials'), 'ca_file': str(self.cert)},
                       'roles': [], 'limits': {'max_objects_per_role': 100, 'max_pages_per_role': 5,
                                              'max_object_bytes': 100000, 'max_total_bytes': 200000,
                                              'request_timeout_seconds': 3, 'total_timeout_seconds': 10},
                       'output_dir': str(self.output)}
        self.inventory = {'contract': diagnostic.INSPECTION + '.private-inventory', 'roles': []}
        self.report = {'contract': diagnostic.INSPECTION, 'mode': 'inspect', 'passed': False, 'readOnly': True,
                       'liveChanges': False, 'completedAt': '2026-12-04T10:00:00Z',
                       'errors': ['anonymous_access_unconfirmed'], 'roles': []}
        for role in ['iam', 'identity']:
            key = 'compose/' + role + '/prefix/key +#?%.sql.gz'
            selection = {'key': key, 'expected_etag': '"owned-etag-' + role + '"', 'version_id': 'owned-version-' + role}
            snapshot = {'size': 94185, 'etag': selection['expected_etag'], 'last_modified': STAMP,
                        'version_id': selection['version_id']}
            handle = hashlib.sha256(role.encode()).hexdigest()
            self.config['roles'].append({'role': role, 'prefix': 'compose/' + role + '/prefix/', 'selection': selection})
            self.inventory['roles'].append({'role': role, 'prefix': 'compose/' + role + '/prefix/',
                                           'selection': copy.deepcopy(selection), 'snapshot': snapshot,
                                           'objects': [{'key': key, 'size': 94185, 'etag': snapshot['etag'],
                                                        'last_modified': STAMP, 'handle': handle}]})
            self.report['roles'].append({'role': role, 'listingComplete': True,
                                        'selectedVersionMatchedCurrentListing': True, 'versionIdObserved': True,
                                        'objectBytes': 94185, 'observedModifiedAt': STAMP, 'objectHandle': handle,
                                        'versionIdSha256': hashlib.sha256(selection['version_id'].encode()).hexdigest(),
                                        'passed': False, 'error': 'anonymous_access_unconfirmed'})
        self.save()
        original = diagnostic.run_process
        self.commands = []
        def owned_resolution(arguments, **kwargs):
            self.commands.append(list(arguments))
            if '--url' in arguments:
                self.assertNotIn('--resolve', arguments)
                self.assertNotIn('--connect-to', arguments)
                # Test-only DNS routing, absent from the production command/API.
                arguments = [*arguments[:-2], '--resolve', f'provider.fixture.invalid:{self.server.server_port}:127.0.0.1', *arguments[-2:]]
            return original(arguments, **kwargs)
        self.runner = patch.object(diagnostic, 'run_process', side_effect=owned_resolution)
        self.runner.start(); self.addCleanup(self.runner.stop)

    def save(self):
        for path, value in [(self.config_path, self.config), (self.output / 'report.json', self.report),
                            (self.output / 'inventory.private.json', self.inventory)]:
            path.write_text(json.dumps(value)); path.chmod(0o600)

    def run_diagnostic(self, *, probe=True):
        return diagnostic.diagnose(str(self.config_path), str(self.curl), probe=probe,
                                   approved_config_sha256=hashlib.sha256(self.config_path.read_bytes()).hexdigest() if probe else None)

    def assert_private(self, result):
        encoded = json.dumps(result)
        for private in ['provider.fixture.invalid', 'fixture-bucket', str(self.case), 'key +#?',
                        'private-owned-body', 'OWNEDREQUEST123', 'OWNEDfixtureBase64', 'must-not-follow']:
            self.assertNotIn(private, encoded)
        for flag in ['originalInspectorResultChanged', 'privacyAccepted', 'bodiesRetained', 'downloadsRetained',
                     'captureProvenanceVerified', 'recoverabilityAccepted', 'backupReady', 'productionReady', 'liveChanges']:
            self.assertIs(result[flag], False)

    def test_prepare_default_reads_existing_metadata_but_never_contacts_storage_or_opens_credentials(self):
        before = {path.name: path.read_bytes() for path in self.output.iterdir()}
        result = self.run_diagnostic(probe=False)
        self.assertTrue(result['preflightPassed'], result)
        self.assertFalse(result['diagnosticComplete'])
        self.assertEqual(result['requestsAttempted'], 0)
        self.assertEqual(self.server.requests, [])
        self.assertEqual(len(self.commands), 1)
        self.assertEqual(before, {path.name: path.read_bytes() for path in self.output.iterdir()})
        self.assert_private(result)

    def test_preserved_unversioned_selection_uses_recorded_version_for_zero_request_prepare(self):
        for item, row in zip(self.config['roles'], self.inventory['roles']):
            del item['selection']['version_id']
            del row['selection']['version_id']
        self.save()
        paths = [self.config_path, self.output / 'report.json', self.output / 'inventory.private.json']
        before = {path: path.read_bytes() for path in paths}
        result = self.run_diagnostic(probe=False)
        self.assertTrue(result['preflightPassed'], result)
        self.assertEqual(result['requestsAttempted'], 0)
        self.assertEqual(self.server.requests, [])
        self.assertEqual(len(self.commands), 1)
        self.assertFalse(result['approvedConfigDigestMatched'])
        self.assertEqual(before, {path: path.read_bytes() for path in paths})
        self.assert_private(result)

    def test_preserved_unversioned_selection_current_key_400_keeps_original_inputs_and_refusal(self):
        for item, row in zip(self.config['roles'], self.inventory['roles']):
            del item['selection']['version_id']
            del row['selection']['version_id']
        self.save()
        paths = [self.config_path, self.output / 'report.json', self.output / 'inventory.private.json']
        before = {path: path.read_bytes() for path in paths}
        approved = hashlib.sha256(before[self.config_path]).hexdigest()
        result = diagnostic.diagnose(str(self.config_path), str(self.curl), probe=True,
                                     approved_config_sha256=approved)
        self.assertTrue(result['preflightPassed'], result)
        self.assertTrue(result['diagnosticComplete'], result)
        self.assertTrue(result['approvedConfigDigestMatched'])
        self.assertEqual(result['requestsAttempted'], 2)
        self.assertEqual(len(self.server.requests), 2)
        for request in self.server.requests:
            self.assertEqual(request['method'], 'GET')
            self.assertNotIn('?', request['target'])
            self.assertNotIn('authorization', request['headers'])
            self.assertNotIn('range', request['headers'])
        self.assertEqual([row['httpStatus'] for row in result['observations']], [400, 400])
        self.assertTrue(all(row['interpretation'] == 'privacy_unconfirmed' for row in result['observations']))
        self.assertTrue(all(row['responseBodyBytesConsumed'] == 0 for row in result['observations']))
        self.assertEqual(before, {path: path.read_bytes() for path in paths})
        self.assert_private(result)

    def test_missing_or_conflicting_recorded_version_refuses_before_native_client(self):
        original = copy.deepcopy((self.config, self.inventory, self.report))
        for case in ('missing_snapshot', 'changed_snapshot', 'unobserved_version', 'explicit_mismatch'):
            with self.subTest(case=case):
                self.config, self.inventory, self.report = copy.deepcopy(original)
                if case != 'explicit_mismatch':
                    for item, row in zip(self.config['roles'], self.inventory['roles']):
                        del item['selection']['version_id']
                        del row['selection']['version_id']
                if case == 'missing_snapshot':
                    self.inventory['roles'][0]['snapshot']['version_id'] = None
                elif case in ('changed_snapshot', 'explicit_mismatch'):
                    self.inventory['roles'][0]['snapshot']['version_id'] = 'different-version'
                else:
                    self.report['roles'][0]['versionIdObserved'] = False
                self.save(); self.commands.clear()
                result = self.run_diagnostic()
                self.assertFalse(result['preflightPassed'])
                self.assertEqual(result['requestsAttempted'], 0)
                self.assertEqual(self.commands, [])
                self.assertEqual(self.server.requests, [])
                self.assert_private(result)

    def test_real_tls_get_current_keys_stops_after_headers_without_waiting_for_advertised_body(self):
        before = {path.name: path.read_bytes() for path in self.output.iterdir()}
        started = time.monotonic()
        result = self.run_diagnostic()
        elapsed = time.monotonic() - started
        self.assertTrue(result['diagnosticComplete'], result)
        self.assertLess(elapsed, 2)
        self.assertFalse(self.server.release.is_set())
        self.assertEqual(result['requestsAttempted'], 2)
        self.assertEqual(len(self.server.requests), 2)
        for request in self.server.requests:
            self.assertEqual(request['method'], 'GET')
            self.assertIn('key%20%2B%23%3F%25.sql.gz', request['target'])
            self.assertNotIn('?', request['target'])
            self.assertEqual(set(request['headers']), {'host', 'accept-encoding', 'connection'})
            self.assertEqual(request['headers']['accept-encoding'], 'identity')
        for row in result['observations']:
            self.assertEqual(row['httpStatus'], 400)
            self.assertEqual(row['interpretation'], 'privacy_unconfirmed')
            self.assertEqual(row['responseBodyBytesConsumed'], 0)
            self.assertEqual(row['serverHeaderHint'], 's3_header')
            self.assertEqual(row['contentTypeCategory'], 'xml')
            self.assertEqual(row['correlationIdDigests']['x-amz-request-id']['sha256'], hashlib.sha256(b'OWNEDREQUEST123').hexdigest())
        self.assertFalse(result['currentSnapshotRevalidated'])
        self.assertTrue(result['recordedCurrentListingSnapshotMatched'])
        self.assertEqual(before, {path.name: path.read_bytes() for path in self.output.iterdir()})
        self.assert_private(result)

    def test_success_denial_and_unknown_statuses_never_accept_privacy_or_restore(self):
        for status, expected in [(200, 'anonymous_success_headers_observed'), (206, 'anonymous_success_headers_observed'),
                                 (401, 'current_key_denial_observed'), (403, 'current_key_denial_observed'),
                                 (404, 'privacy_unconfirmed'), (500, 'privacy_unconfirmed')]:
            with self.subTest(status=status):
                self.server.status = status
                result = self.run_diagnostic()
                self.assertTrue(result['diagnosticComplete'], result)
                self.assertTrue(all(row['interpretation'] == expected for row in result['observations']))
                self.assertTrue(all(row['responseMetadataMatchesSnapshot'] for row in result['observations']))
                self.assert_private(result)

    def test_redirect_is_observed_once_per_role_and_never_followed(self):
        self.server.status = 302
        result = self.run_diagnostic()
        self.assertTrue(result['diagnosticComplete'], result)
        self.assertEqual(len(self.server.requests), 2)
        self.assertTrue(all(row['httpStatus'] == 302 and row['redirectsFollowed'] == 0 for row in result['observations']))
        self.assert_private(result)

    def test_env_proxy_curlrc_auth_cookie_and_trust_overrides_are_not_inherited(self):
        curl_home = self.case / 'curl-home'; curl_home.mkdir(mode=0o700)
        (curl_home / '.curlrc').write_text('header = "Authorization: private-owned-injection"\ncookie = "private-owned-cookie"\nproxy = "http://must-not-use.example.invalid:1"\n')
        (curl_home / '.netrc').write_text('default login owned password private-owned-secret\n')
        with patch.dict(os.environ, {'CURL_HOME': str(curl_home), 'HOME': str(curl_home),
                                    'HTTPS_PROXY': 'http://must-not-use.example.invalid:1', 'ALL_PROXY': 'http://must-not-use.example.invalid:1',
                                    'CURL_CA_BUNDLE': str(self.case / 'missing-ca'), 'SSL_CERT_FILE': str(self.case / 'missing-ca')}):
            result = self.run_diagnostic()
        self.assertTrue(result['diagnosticComplete'], result)
        for command in self.commands:
            self.assertEqual(command[1], '--disable')
        self.assertTrue(all(set(row['headers']) == {'host', 'accept-encoding', 'connection'} for row in self.server.requests))
        self.assert_private(result)

    def test_actual_body_bytes_are_never_returned_or_counted_as_download(self):
        self.server.send_body = True
        result = self.run_diagnostic()
        self.assertTrue(result['diagnosticComplete'], result)
        self.assertTrue(all(row['responseBodyBytesConsumed'] == 0 for row in result['observations']))
        self.assert_private(result)

    def test_untrusted_tls_fails_before_an_http_request_without_raw_error_or_retry(self):
        del self.config['storage']['ca_file']; self.save()
        result = self.run_diagnostic()
        self.assertFalse(result['diagnosticComplete'])
        self.assertEqual(result['requestsAttempted'], 2)
        self.assertEqual(self.server.requests, [])
        self.assertTrue(all(row['error'] == 'tls_verification_failed' for row in result['observations']), result)
        self.assert_private(result)

    def test_duplicate_ambiguous_and_unbounded_headers_are_refused_categorically(self):
        for field, expected in [('duplicate', 'ambiguous_diagnostic_headers'), ('ambiguous_framing', 'ambiguous_diagnostic_headers'),
                                 ('long_header', 'native_client_output_limit_exceeded'), ('many_headers', 'native_header_framing_refused')]:
            with self.subTest(field=field):
                setattr(self.server, field, True)
                try:
                    result = self.run_diagnostic()
                    self.assertFalse(result['diagnosticComplete'])
                    self.assertTrue(all(row.get('error') == expected for row in result['observations']), result)
                    self.assert_private(result)
                finally:
                    setattr(self.server, field, False)

    def test_unstructured_private_correlation_value_is_not_exported(self):
        self.server.request_id = 'https://private.invalid/key?secret=owned'
        result = self.run_diagnostic()
        self.assertFalse(result['diagnosticComplete'])
        self.assertTrue(all(row.get('error') == 'diagnostic_correlation_id_refused' for row in result['observations']))
        self.assertNotIn(self.server.request_id, json.dumps(result))
        self.assert_private(result)

    def test_mismatched_current_listing_snapshot_key_or_role_is_refused_before_any_client_call(self):
        original = copy.deepcopy((self.config, self.inventory, self.report))
        mutations = [lambda: self.config['roles'][0]['selection'].update(key='outside/other'),
                     lambda: self.config['roles'].append(copy.deepcopy(self.config['roles'][0])),
                     lambda: self.inventory['roles'][0]['snapshot'].update(version_id='different'),
                     lambda: self.inventory['roles'][0]['objects'][0].update(size=123),
                     lambda: self.report['roles'][0].update(selectedVersionMatchedCurrentListing=False),
                     lambda: self.report['roles'][0].update(objectHandle='0' * 64),
                     lambda: self.report['roles'][0].update(objectBytes=True)]
        for mutate in mutations:
            with self.subTest(case=mutations.index(mutate)):
                self.config, self.inventory, self.report = copy.deepcopy(original)
                mutate(); self.save(); self.commands.clear()
                result = self.run_diagnostic()
                self.assertFalse(result['preflightPassed'])
                self.assertEqual(result['requestsAttempted'], 0)
                self.assertEqual(self.commands, [])
                self.assert_private(result)

    def test_missing_native_client_and_unqualified_version_are_preflight_refusals(self):
        result = diagnostic.diagnose(str(self.config_path), str(self.case / 'missing-curl'), probe=True,
                                     approved_config_sha256=hashlib.sha256(self.config_path.read_bytes()).hexdigest())
        self.assertEqual(result['error'], 'native_curl_unavailable')
        self.assertEqual(result['requestsAttempted'], 0)
        with patch.object(diagnostic, 'run_process', return_value=(0, b'curl 7.88.1 https SSL\n')):
            result = self.run_diagnostic()
        self.assertEqual(result['error'], 'native_curl_version_not_qualified')
        self.assertEqual(result['requestsAttempted'], 0)
        self.assertEqual(self.server.requests, [])

    def test_actual_native_request_timeout_is_bounded_without_a_retry(self):
        self.server.before_headers = True
        self.config['limits']['request_timeout_seconds'] = 1
        self.config['limits']['total_timeout_seconds'] = 4
        self.save()
        started = time.monotonic()
        result = self.run_diagnostic()
        self.assertLess(time.monotonic() - started, 3.5)
        self.assertFalse(result['diagnosticComplete'])
        self.assertEqual(len(self.server.requests), 2)
        self.assertTrue(all(row['error'] == 'request_timed_out' for row in result['observations']), result)
        self.assert_private(result)

    def test_total_deadline_preserves_first_attempt_and_stops_second_role(self):
        self.server.before_headers = True
        self.config['limits']['request_timeout_seconds'] = 1
        self.config['limits']['total_timeout_seconds'] = 1
        self.save()
        result = self.run_diagnostic()
        self.assertFalse(result['diagnosticComplete'])
        self.assertEqual(result['error'], 'operation_timed_out')
        self.assertEqual(result['requestsAttempted'], 1)
        self.assertEqual(len(self.server.requests), 1)
        self.assert_private(result)

    def test_endpoint_and_private_input_guards_refuse_before_native_client(self):
        original = copy.deepcopy(self.config)
        for origin in ['http://provider.fixture.invalid', 'https://localhost', 'https://127.0.0.1',
                       'https://127.1', 'https://user:password@provider.fixture.invalid',
                       'https://provider.fixture.invalid:0', 'https://provider.fixture.invalid/path',
                       'https://provider.fixture.invalid?query=private']:
            with self.subTest(origin=origin):
                self.config = copy.deepcopy(original); self.config['storage']['endpoint'] = origin; self.save(); self.commands.clear()
                result = self.run_diagnostic()
                self.assertFalse(result['preflightPassed'])
                self.assertEqual(self.commands, [])
                self.assertEqual(result['requestsAttempted'], 0)
        self.config = original; self.save(); self.config_path.chmod(0o644)
        result = self.run_diagnostic()
        self.assertEqual(result['error'], 'private_permissions_required')

    def test_encoded_authority_and_empty_userinfo_are_not_canonical_endpoints(self):
        for origin in ['https://%31%32%37.0.0.1', 'https://@provider.fixture.invalid']:
            with self.subTest(origin=origin):
                storage = {**self.config['storage'], 'endpoint': origin}
                with self.assertRaises(OpsError):
                    diagnostic.endpoint(storage)

    def test_probe_requires_external_approved_config_anchor_and_rejects_mutation_before_requests(self):
        result = diagnostic.diagnose(str(self.config_path), str(self.curl), probe=True)
        self.assertEqual(result['error'], 'independent_approved_config_digest_required')
        self.assertFalse(result['approvedConfigDigestMatched'])
        self.assertEqual(result['requestsAttempted'], 0)
        approved = hashlib.sha256(self.config_path.read_bytes()).hexdigest()
        self.config['storage']['endpoint'] = 'https://changed.example.invalid'; self.save()
        result = diagnostic.diagnose(str(self.config_path), str(self.curl), probe=True, approved_config_sha256=approved)
        self.assertEqual(result['error'], 'approved_config_digest_mismatch')
        self.assertEqual(result['requestsAttempted'], 0)
        self.assertFalse(result['destinationProvenanceVerified'])
        self.assertFalse(result['historicalDestinationRevalidated'])
        self.assertEqual(self.commands, [])

    def assert_setup_failure_reaps_owned_child(self, *, register):
        processes = []
        native_popen = subprocess.Popen
        def tracked_popen(*args, **kwargs):
            child = native_popen(*args, **kwargs)
            processes.append(child)
            return child
        marker = self.case / 'unsupervised-continuation'
        script = 'import time; from pathlib import Path; time.sleep(2); Path(' + repr(str(marker)) + ').write_text("continued")'
        selector = diagnostic.selectors.DefaultSelector() if register else None
        selector_patch = (patch.object(diagnostic.selectors, 'DefaultSelector', return_value=selector) if register else
                          patch.object(diagnostic.selectors, 'DefaultSelector', side_effect=OSError('owned selector setup failure')))
        register_patch = patch.object(selector, 'register', side_effect=OSError('owned register failure')) if register else None
        try:
            with patch.object(diagnostic.subprocess, 'Popen', side_effect=tracked_popen), selector_patch:
                if register_patch:
                    register_patch.start()
                try:
                    with self.assertRaises(OSError):
                        diagnostic.run_process([sys.executable, '-c', script], seconds=5, limit=1024)
                finally:
                    if register_patch:
                        register_patch.stop()
            self.assertEqual(len(processes), 1)
            self.assertIsNotNone(processes[0].returncode, 'owned child was not reaped before setup failure returned')
            self.assertEqual(processes[0].returncode, -signal.SIGKILL)
            self.assertTrue(processes[0].stdout.closed)
            self.assertFalse(marker.exists())
            if selector is not None:
                self.assertIsNone(selector.get_map())
        finally:
            # Preserve cleanup even when reproducing the original failure.
            for child in processes:
                if child.poll() is None:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()
                child.stdout.close()
            if selector is not None:
                selector.close()

    def test_selector_construction_failure_kills_and_reaps_actual_owned_child(self):
        self.assert_setup_failure_reaps_owned_child(register=False)

    def test_selector_registration_failure_kills_and_reaps_actual_owned_child(self):
        self.assert_setup_failure_reaps_owned_child(register=True)

    def test_actual_cli_defaults_to_prepare_and_errors_are_categorical(self):
        source = str(Path(diagnostic.__file__).resolve())
        result = subprocess.run([sys.executable, '-E', '-s', '-B', source, '--config', str(self.config_path), '--curl', str(self.curl)],
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                cwd='/', timeout=8, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, b'')
        report = json.loads(result.stdout)
        self.assertEqual(report['mode'], 'prepare')
        self.assertEqual(report['requestsAttempted'], 0)
        self.assertEqual(self.server.requests, [])
        self.assert_private(report)
        for arguments in [[], ['--config', str(self.case / 'private-missing')]]:
            output = io.StringIO()
            with redirect_stdout(output):
                code = diagnostic.main(arguments)
            self.assertEqual(code, 1)
            self.assertNotIn(str(self.case), output.getvalue())
            self.assertNotIn('Traceback', output.getvalue())


if __name__ == '__main__':
    unittest.main()
