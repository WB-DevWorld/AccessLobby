"""Real local TLS/streaming/SigV4 fixture; no existing provider or backup access."""
import copy
import hashlib
from http.server import ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import shutil
import socket
import ssl
import subprocess
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, unquote, urlsplit
from xml.sax.saxutils import escape

import inspect_offhost as inspector
from ops_core import OpsError
from test_operations import StorageHandler

STAMP = '2026-11-30T12:00:00Z'
HTTP_STAMP = 'Mon, 30 Nov 2026 12:00:00 GMT'


class InspectionHandler(StorageHandler):
    """Reuse the preexisting independent signature verifier; implement S3 read semantics."""
    def reply(self, status, data=b'', *, metadata=False, declared=None):
        self.send_response(status)
        self.send_header('Connection', 'close')
        self.close_connection = True
        self.send_header('Content-Length', str(len(data) if declared is None else declared))
        if metadata:
            self.send_header('ETag', self.etag(data))
            self.send_header('Last-Modified', HTTP_STAMP)
            if self.server.version_header:
                self.send_header('x-amz-version-id', self.current_version)
        self.end_headers()
        if self.command != 'HEAD':
            try:
                if self.server.slow and metadata:
                    time.sleep(2)
                self.wfile.write(data[:3] if self.server.truncated and metadata else data)
            except OSError:
                pass

    @staticmethod
    def etag(data):
        # Fixture ETag is deliberately separate from the inspector's SHA256.
        return '"' + hashlib.md5(data, usedforsecurity=False).hexdigest() + '"'

    def record(self):
        target = urlsplit(self.path)
        query = parse_qs(target.query, keep_blank_values=True)
        key = unquote(target.path.removeprefix('/fixture-backups/'))
        self.server.requests.append({'method': self.command, 'key': key, 'query': query,
                                     'authenticated': 'authorization' in self.headers,
                                     'range': self.headers.get('range'), 'if_match': self.headers.get('if-match')})
        self.server.total_methods[self.command] = self.server.total_methods.get(self.command, 0) + 1
        return target, query, key

    def do_HEAD(self):
        return self.read_object(head=True)

    def do_GET(self):
        target, query, key = self.record()
        if 'list-type' in query:
            if not self.authorize(b''):
                return self.reply(403, b'private authentication error body')
            if self.server.redirect:
                self.send_response(302)
                self.send_header('Location', 'https://never-contact.example.invalid/private')
                self.send_header('Content-Length', '0')
                self.end_headers()
                return
            prefix = query['prefix'][0]
            keys = sorted(k for k in self.server.objects if k.startswith(prefix))
            if self.server.outside_scope:
                keys = ['outside-approved-prefix/private-object']
            offset = int(query.get('continuation-token', ['0'])[0])
            page_size = self.server.page_size or len(keys)
            chosen = keys[offset:offset + page_size]
            truncated = self.server.force_truncated or offset + len(chosen) < len(keys)
            rows = []
            for item in chosen:
                data = self.server.objects.get(item, b'outside')
                rows.append('<Contents><Key>' + escape(item) + '</Key><LastModified>' + STAMP + '</LastModified><ETag>' +
                            escape(self.etag(data)) + '</ETag><Size>' + str(len(data)) + '</Size></Contents>')
            content = ('<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Prefix>' + escape(prefix) +
                       '</Prefix><IsTruncated>' + str(truncated).lower() + '</IsTruncated>' + ''.join(rows) +
                       ('<NextContinuationToken>' + str(offset + len(chosen)) + '</NextContinuationToken>' if truncated else '') +
                       '</ListBucketResult>')
            if self.server.doctype:
                content = '<!DOCTYPE injected []>' + content
            if self.server.listing_xml is not None:
                content = self.server.listing_xml
            return self.reply(200, content.encode())
        return self.read_object(recorded=(target, query, key))

    def read_object(self, head=False, recorded=None):
        _, query, key = recorded or self.record()
        authenticated = self.authorize(b'')
        if not authenticated:
            status = self.server.anonymous_status
            if 'versionId' not in query and self.server.anonymous_current_status is not None:
                status = self.server.anonymous_current_status
            if status in {200, 206}:
                return self.reply(status, b'X')
            return self.reply(status, b'do not retain or print this response')
        version = query.get('versionId', ['version-one'])[0]
        data = self.server.versions.get((key, version), self.server.objects.get(key))
        if data is None:
            return self.reply(404)
        self.current_version = 'wrong-version' if self.server.version_changed and not head else version
        if self.headers.get('if-match') != self.etag(data) or self.server.precondition:
            return self.reply(412)
        if head and self.server.final_head_mutation:
            self.server.head_counts[key] = self.server.head_counts.get(key, 0) + 1
            if self.server.head_counts[key] > 1:
                return self.reply(412)
        return self.reply(200, data, metadata=True)

    def do_PUT(self):
        self.record()
        self.reply(405)

    do_DELETE = do_PUT
    do_POST = do_PUT


class OffhostInspectionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root_context = tempfile.TemporaryDirectory(prefix='al-inspect-fixture-')
        cls.root = Path(cls.root_context.name)
        cls.key, cls.cert = cls.root / 'tls.key', cls.root / 'tls.crt'
        subprocess.run([shutil.which('openssl'), 'req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-days', '2',
                        '-keyout', str(cls.key), '-out', str(cls.cert), '-subj', '/CN=storage.fixture.invalid',
                        '-addext', 'subjectAltName=DNS:storage.fixture.invalid'], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        cls.key.chmod(0o600)
        cls.cert.chmod(0o600)
        cls.server = ThreadingHTTPServer(('127.0.0.1', 0), InspectionHandler)
        cls.server.total_methods = {'GET': 0, 'HEAD': 0, 'PUT': 0, 'DELETE': 0, 'POST': 0}
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cls.cert, cls.key)
        cls.server.socket = context.wrap_socket(cls.server.socket, server_side=True)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=3)
        cls.root_context.cleanup()

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix='case-', dir=self.root)
        self.case = Path(self.directory.name)
        self.credentials = self.case / 'credentials.json'
        self.credentials.write_text(json.dumps({'access_key': 'fixture-access', 'secret_key': 'fixture-secret'}))
        self.credentials.chmod(0o600)
        self.keys = {'iam': 'legacy-iam/backup one + #?.opaque', 'identity': 'legacy-identity/backup-two.opaque',
                     'configuration': 'legacy-control/backup-three.opaque'}
        self.server.objects = {key: (role + '-opaque-object-bytes-' + role).encode() for role, key in self.keys.items()}
        self.server.versions, self.server.requests, self.server.head_counts = {}, [], {}
        self.server.version_header = True
        self.server.anonymous_status = 403
        self.server.anonymous_current_status = None
        self.server.listing_xml = None
        self.server.page_size = None
        for name in ['redirect', 'outside_scope', 'force_truncated', 'doctype', 'version_changed', 'precondition',
                     'truncated', 'slow', 'final_head_mutation']:
            setattr(self.server, name, False)
        self.config = {'contract': inspector.CONTRACT, 'approved_read_only': True,
                       'storage': {'endpoint': f'https://storage.fixture.invalid:{self.server.server_port}', 'region': 'rbx',
                                   'bucket': 'fixture-backups', 'credentials_file': str(self.credentials), 'ca_file': str(self.cert)},
                       'roles': [{'role': role, 'prefix': key.rsplit('/', 1)[0] + '/',
                                  'selection': {'key': key, 'expected_etag': InspectionHandler.etag(self.server.objects[key]),
                                                'version_id': 'version-one'}} for role, key in self.keys.items()],
                       'limits': {'max_objects_per_role': 100, 'max_pages_per_role': 5, 'max_object_bytes': 1024 * 1024,
                                  'max_total_bytes': 3 * 1024 * 1024, 'request_timeout_seconds': 5, 'total_timeout_seconds': 30},
                       'output_dir': str(self.case / 'new-private-result')}
        original = socket.getaddrinfo
        self.dns = patch('socket.getaddrinfo', side_effect=lambda host, *args, **kwargs:
                         original('127.0.0.1' if host == 'storage.fixture.invalid' and not kwargs.get('flags', 0) & socket.AI_NUMERICHOST else host,
                                  *args, **kwargs))
        self.dns.start()

    def tearDown(self):
        self.dns.stop()
        self.directory.cleanup()

    def one_role(self):
        self.config['roles'] = self.config['roles'][:1]

    def run_inspection(self, **kwargs):
        return inspector.inspect(self.config, **kwargs)

    def assert_read_only(self):
        self.assertTrue(self.server.requests)
        self.assertTrue(all(r['method'] in {'GET', 'HEAD'} for r in self.server.requests))
        self.assertFalse(any('acl' in r['query'] for r in self.server.requests))

    def test_full_signed_streaming_three_roles_and_private_atomic_downloads(self):
        report = self.run_inspection(mode='inspect', download=True)
        self.assertTrue(report['passed'], report)
        self.assertEqual(len(report['roles']), 3)
        self.assert_read_only()
        for row in report['roles']:
            data = self.server.objects[self.keys[row['role']]]
            self.assertEqual(row['downloadedObjectSha256'], hashlib.sha256(data).hexdigest())
            self.assertEqual(row['bytesRead'], len(data))
            self.assertTrue(row['anonymousAccessDeniedObserved'])
            self.assertFalse(row['universalPrivateAclVerified'])
            self.assertIsNone(row['suppliedCaptureChecksumMatched'])
            path = Path(self.config['output_dir']) / (row['role'] + '.object')
            self.assertEqual(path.read_bytes(), data)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        output = Path(self.config['output_dir'])
        self.assertEqual(output.stat().st_mode & 0o777, 0o700)
        self.assertFalse(list(output.glob('.pending-*')))
        private = json.loads((output / 'inventory.private.json').read_text())
        self.assertEqual(private['roles'][0]['selection']['key'], self.keys['iam'])
        self.assertEqual((output / 'inventory.private.json').stat().st_mode & 0o777, 0o600)
        encoded = json.dumps(report)
        for secret in ['fixture-access', 'fixture-secret', 'fixture-backups', 'storage.fixture.invalid', str(self.case), *self.keys.values()]:
            self.assertNotIn(secret, encoded)
        for key in ['archiveFormatVerified', 'decryptionTested', 'scheduledExecutionVerified', 'correspondingStoresAtomic',
                    'recoverabilityVerified', 'backupReady', 'liveChanges']:
            self.assertFalse(report[key])
        self.assertTrue(all(r['range'] is None for r in self.server.requests if r['authenticated']))
        self.assertTrue(all(r['range'] == 'bytes=0-0' for r in self.server.requests if not r['authenticated']))

    def test_retained_gzip_inspection_uses_actual_private_download_without_another_request(self):
        import gzip
        import inspect_native_gzip as native
        self.one_role()
        plain = (b'--\n-- PostgreSQL database dump\n--\n\n'
                 b'-- Dumped from database version 17.11\n-- Dumped by pg_dump version 17.11\n'
                 b'CREATE TABLE owned_fixture (id int);\n'
                 b'\n--\n-- PostgreSQL database dump complete\n--\n')
        data = gzip.compress(plain, mtime=0)
        self.server.objects[self.keys['iam']] = data
        self.config['roles'][0]['selection']['expected_etag'] = InspectionHandler.etag(data)
        original = self.run_inspection(mode='inspect', download=True)
        self.assertTrue(original['passed'], original)
        calls = len(self.server.requests)
        report = Path(self.config['output_dir']) / 'report.json'
        result = native.inspect(str(report), 'iam')
        self.assertTrue(result['gzipSingleMemberCrcAndTrailerVerified'])
        self.assertTrue(result['retainedObjectDigestMatched'])
        self.assertEqual(result['plaintextSha256'], hashlib.sha256(plain).hexdigest())
        self.assertFalse(result['plaintextPublished'])
        self.assertFalse(result['captureChecksumProvenanceVerified'])
        self.assertFalse(result['recoverabilityAccepted'])
        self.assertEqual(len(self.server.requests), calls)
        self.assertEqual(json.loads(report.read_text()), original)
        self.assert_read_only()

    def test_list_only_never_downloads_and_keeps_mapping_private(self):
        report = self.run_inspection(mode='list')
        self.assertTrue(report['passed'])
        self.assertTrue(all(row['listingComplete'] and not row['inspectionComplete'] for row in report['roles']))
        self.assertTrue(all('list-type' in row['query'] for row in self.server.requests))
        self.assertFalse(list(Path(self.config['output_dir']).glob('*.object')))

    def test_inspect_without_download_still_reads_every_byte(self):
        self.one_role()
        report = self.run_inspection(mode='inspect')
        self.assertTrue(report['passed'])
        self.assertEqual(report['roles'][0]['bytesRead'], len(self.server.objects[self.keys['iam']]))
        self.assertFalse(list(Path(self.config['output_dir']).glob('*.object')))

    def test_selected_prior_version_is_bound_even_if_current_listing_changed(self):
        self.one_role()
        key = self.keys['iam']
        original = self.server.objects[key]
        self.server.versions[(key, 'version-one')] = original
        self.server.objects[key] = b'different-current-object'
        report = self.run_inspection(mode='inspect')
        self.assertTrue(report['passed'], report)
        self.assertFalse(report['roles'][0]['selectedVersionMatchedCurrentListing'])
        self.assertEqual(report['roles'][0]['downloadedObjectSha256'], hashlib.sha256(original).hexdigest())

    def test_supplied_capture_checksum_is_only_a_comparison(self):
        self.one_role()
        selection = self.config['roles'][0]['selection']
        selection.update(trusted_capture_sha256=hashlib.sha256(self.server.objects[self.keys['iam']]).hexdigest(),
                         trusted_capture_reference='fixture-capture-manifest')
        report = self.run_inspection(mode='inspect')
        self.assertTrue(report['passed'])
        self.assertTrue(report['roles'][0]['suppliedCaptureChecksumMatched'])
        self.assertFalse(report['roles'][0]['captureChecksumProvenanceVerified'])

    def test_capture_mismatch_discards_download_and_preserves_observation(self):
        self.one_role()
        self.config['roles'][0]['selection'].update(trusted_capture_sha256='a' * 64,
                                                  trusted_capture_reference='fixture-capture-manifest')
        report = self.run_inspection(mode='inspect', download=True)
        self.assertFalse(report['passed'])
        self.assertIn('supplied_capture_checksum_mismatch', report['errors'])
        self.assertFalse(report['roles'][0]['suppliedCaptureChecksumMatched'])
        self.assertFalse(list(Path(self.config['output_dir']).glob('*.object')))
        self.assertFalse(list(Path(self.config['output_dir']).glob('.pending-*')))

    def test_public_or_unknown_anonymous_status_never_passes(self):
        self.one_role()
        for status, code in [(200, 'anonymous_object_read_allowed'), (206, 'anonymous_object_read_allowed'),
                             (404, 'anonymous_access_unconfirmed'), (500, 'anonymous_access_unconfirmed')]:
            with self.subTest(status=status):
                self.config['output_dir'] = str(self.case / ('result-' + str(status)))
                self.server.anonymous_status = status
                result = self.run_inspection(mode='inspect', download=True)
                self.assertFalse(result['passed'])
                self.assertIn(code, result['errors'])
                self.assertEqual(result['roles'][0]['anonymousGetStatus'], status)
                self.assertFalse(list(Path(self.config['output_dir']).glob('*.object')))

    def test_public_current_key_is_not_hidden_by_denied_version_read(self):
        self.one_role()
        for status in [200, 206]:
            with self.subTest(status=status):
                self.config['output_dir'] = str(self.case / ('current-public-' + str(status)))
                self.server.anonymous_status = 403
                self.server.anonymous_current_status = status
                result = self.run_inspection(mode='inspect', download=True)
                self.assertFalse(result['passed'], result)
                self.assertIn('anonymous_object_read_allowed', result['errors'])
                row = result['roles'][0]
                self.assertEqual(row['anonymousGetStatus'], 403)
                self.assertEqual(row['anonymousCurrentKeyGetStatus'], status)
                self.assertFalse(row['anonymousAccessDeniedObserved'])
                current = [request for request in self.server.requests
                           if not request['authenticated'] and 'versionId' not in request['query']]
                self.assertTrue(current)
                self.assertTrue(all(request['if_match'] is None for request in current))
                self.assertFalse(list(Path(self.config['output_dir']).glob('*.object')))
                self.assertFalse(list(Path(self.config['output_dir']).glob('.pending-*')))

    def test_duplicate_listing_scalar_fields_are_refused(self):
        self.one_role()
        key = self.keys['iam']
        values = {'Prefix': 'legacy-iam/', 'IsTruncated': 'false', 'Key': escape(key),
                  'LastModified': STAMP, 'ETag': escape(InspectionHandler.etag(self.server.objects[key])),
                  'Size': str(len(self.server.objects[key]))}
        conflicting = {'Prefix': 'foreign/', 'IsTruncated': 'true', 'Key': 'foreign/key',
                       'LastModified': '2026-12-01T12:00:00Z', 'ETag': '&quot;different&quot;', 'Size': '999'}
        for duplicate in values:
            with self.subTest(field=duplicate):
                self.config['output_dir'] = str(self.case / ('duplicate-' + duplicate))
                def element(name):
                    result = '<' + name + '>' + values[name] + '</' + name + '>'
                    if name == duplicate:
                        result += '<' + name + '>' + conflicting[name] + '</' + name + '>'
                    return result
                self.server.listing_xml = ('<ListBucketResult>' + element('Prefix') + element('IsTruncated') +
                                           '<Contents>' + ''.join(element(name) for name in ['Key', 'LastModified', 'ETag', 'Size']) +
                                           '</Contents></ListBucketResult>')
                result = self.run_inspection(mode='list')
                self.assertFalse(result['passed'], result)
                self.assertIn('invalid_storage_response', result['errors'])
                self.assertFalse(result['roles'][0]['listingComplete'])

    def test_unknown_current_key_status_fails_after_version_denial(self):
        self.one_role()
        for status in [404, 412, 500]:
            with self.subTest(status=status):
                self.config['output_dir'] = str(self.case / ('current-unknown-' + str(status)))
                self.server.anonymous_current_status = status
                result = self.run_inspection(mode='inspect', download=True)
                self.assertFalse(result['passed'])
                self.assertIn('anonymous_access_unconfirmed', result['errors'])
                self.assertEqual(result['roles'][0]['anonymousGetStatus'], 403)
                self.assertEqual(result['roles'][0]['anonymousCurrentKeyGetStatus'], status)
                self.assertFalse(result['roles'][0]['anonymousAccessDeniedObserved'])
                self.assertFalse(list(Path(self.config['output_dir']).glob('*.object')))
                self.assertFalse(list(Path(self.config['output_dir']).glob('.pending-*')))

    def test_unversioned_probe_is_unconditional_and_not_duplicated(self):
        self.one_role()
        self.server.version_header = False
        self.config['roles'][0]['selection'].pop('version_id')
        result = self.run_inspection(mode='inspect')
        self.assertTrue(result['passed'], result)
        anonymous = [request for request in self.server.requests if not request['authenticated']]
        self.assertEqual(len(anonymous), 1)
        self.assertEqual(anonymous[0]['query'], {})
        self.assertEqual(anonymous[0]['range'], 'bytes=0-0')
        self.assertIsNone(anonymous[0]['if_match'])
        self.assertTrue(result['roles'][0]['anonymousAccessDeniedObserved'])
        self.assertTrue(result['roles'][0]['anonymousCurrentKeyAccessDeniedObserved'])

    def test_nested_or_duplicate_pagination_metadata_is_refused(self):
        self.one_role()
        key = self.keys['iam']
        data = self.server.objects[key]
        object_row = ('<Contents><Key>' + escape(key) + '</Key><LastModified>' + STAMP + '</LastModified>' +
                      '<ETag>' + escape(InspectionHandler.etag(data)) + '</ETag><Size>' + str(len(data)) + '</Size></Contents>')
        controls = [
            '<IsTruncated>false</IsTruncated><NextContinuationToken>one</NextContinuationToken>' +
            '<NextContinuationToken>two</NextContinuationToken>',
            '<IsTruncated>false<IsTruncated>true</IsTruncated></IsTruncated>',
        ]
        for index, control in enumerate(controls):
            with self.subTest(control=index):
                self.config['output_dir'] = str(self.case / ('pagination-metadata-' + str(index)))
                self.server.listing_xml = ('<ListBucketResult><Prefix>legacy-iam/</Prefix>' + control + object_row + '</ListBucketResult>')
                result = self.run_inspection(mode='inspect')
                self.assertFalse(result['passed'])
                self.assertIn('invalid_storage_response', result['errors'])
                self.assertFalse(result['roles'][0]['listingComplete'])
        self.assertFalse(any(request['method'] == 'HEAD' for request in self.server.requests))

    def test_changed_precondition_and_version_fail_closed(self):
        self.one_role()
        self.server.precondition = True
        report = self.run_inspection(mode='inspect')
        self.assertFalse(report['passed'])
        self.assertIn('storage_precondition_failed', report['errors'])
        self.server.precondition = False
        self.server.version_changed = True
        self.config['output_dir'] = str(self.case / 'version-result')
        report = self.run_inspection(mode='inspect')
        self.assertFalse(report['passed'])
        self.assertIn('object_snapshot_changed', report['errors'])

    def test_final_head_detects_substitution_and_never_publishes_file(self):
        self.one_role()
        self.server.final_head_mutation = True
        report = self.run_inspection(mode='inspect', download=True)
        self.assertFalse(report['passed'])
        self.assertFalse(list(Path(self.config['output_dir']).glob('*.object')))

    def test_truncated_stream_and_deadline_fail_without_partial_file(self):
        self.one_role()
        self.server.truncated = True
        report = self.run_inspection(mode='inspect', download=True)
        self.assertFalse(report['passed'])
        self.assertIn('storage_response_truncated', report['errors'])
        self.assertFalse(list(Path(self.config['output_dir']).glob('.pending-*')))
        self.server.truncated, self.server.slow = False, True
        self.config['output_dir'] = str(self.case / 'deadline-result')
        self.config['limits']['request_timeout_seconds'] = 1
        began = time.monotonic()
        report = self.run_inspection(mode='inspect', download=True)
        self.assertFalse(report['passed'])
        self.assertLess(time.monotonic() - began, 2)
        self.assertIn('operation_timed_out', report['errors'])

    def test_prefix_scope_pagination_limits_and_doctype_are_refused(self):
        self.one_role()
        for field, code in [('outside_scope', 'object_outside_approved_prefix'), ('force_truncated', 'object_listing_incomplete'),
                            ('doctype', 'invalid_storage_response')]:
            with self.subTest(field=field):
                self.config['output_dir'] = str(self.case / field)
                setattr(self.server, field, True)
                self.config['limits']['max_pages_per_role'] = 1
                report = self.run_inspection(mode='inspect')
                self.assertFalse(report['passed'])
                self.assertIn(code, report['errors'])
                setattr(self.server, field, False)
        self.assertFalse(any(r['method'] == 'HEAD' for r in self.server.requests))

    def test_complete_multi_page_list_and_count_limit(self):
        self.one_role()
        self.server.objects['legacy-iam/second'] = b'second-object'
        self.server.page_size = 1
        report = self.run_inspection(mode='list')
        self.assertTrue(report['passed'])
        self.assertEqual(report['roles'][0]['listedObjectCount'], 2)
        self.config['output_dir'] = str(self.case / 'capped')
        self.config['limits']['max_objects_per_role'] = 1
        report = self.run_inspection(mode='list')
        self.assertFalse(report['passed'])
        self.assertIn('object_listing_limit_exceeded', report['errors'])

    def test_empty_prefix_is_not_zero_healthy_and_other_role_continues(self):
        del self.server.objects[self.keys['iam']]
        report = self.run_inspection(mode='inspect')
        self.assertFalse(report['passed'])
        self.assertIn('approved_prefix_empty', report['errors'])
        self.assertFalse(report['roles'][0]['listingComplete'])
        self.assertTrue(report['roles'][1]['inspectionComplete'])

    def test_read_only_method_guard_and_no_redirect_following(self):
        store, _ = inspector.validate(self.config, 'list')
        for method in ['PUT', 'DELETE', 'POST']:
            with self.assertRaises(OpsError) as caught:
                store._request(method)
            self.assertEqual(caught.exception.code, 'read_only_method_required')
        self.assertFalse(self.server.requests)
        self.server.redirect = True
        report = self.run_inspection(mode='list')
        self.assertFalse(report['passed'])
        self.assertTrue(all('list-type' in row['query'] for row in self.server.requests))
        self.assert_read_only()

    def test_tls_and_bad_signature_fail_without_exporting_error_bodies(self):
        self.one_role()
        self.config['storage'].pop('ca_file')
        report = self.run_inspection(mode='inspect')
        self.assertFalse(report['passed'])
        self.assertIn('storage_transport_failed', report['errors'])
        self.assertFalse(self.server.requests)
        self.config['storage']['ca_file'] = str(self.cert)
        self.config['output_dir'] = str(self.case / 'bad-signature')
        self.credentials.write_text(json.dumps({'access_key': 'fixture-access', 'secret_key': 'incorrect-fixture-secret'}))
        report = self.run_inspection(mode='inspect')
        self.assertFalse(report['passed'])
        self.assertNotIn('private authentication error body', json.dumps(report))

    def test_budget_limits_refuse_before_full_read(self):
        self.config['limits']['max_total_bytes'] = 1
        report = self.run_inspection(mode='inspect', download=True)
        self.assertFalse(report['passed'])
        self.assertIn('total_download_limit_exceeded', report['errors'])
        self.assertFalse(any(r['method'] == 'GET' and 'list-type' not in r['query'] for r in self.server.requests))

    def test_private_download_reserve_is_rechecked_during_streaming(self):
        self.one_role()
        ordinary = os.statvfs(self.case)
        full = type('Space', (), {'f_bavail': 0, 'f_frsize': ordinary.f_frsize})()
        with patch('inspect_offhost.os.statvfs', side_effect=[ordinary, full]):
            report = self.run_inspection(mode='inspect', download=True)
        self.assertFalse(report['passed'])
        self.assertIn('insufficient_private_output_space', report['errors'])
        self.assertFalse(list(Path(self.config['output_dir']).glob('*.object')))
        self.assertFalse(list(Path(self.config['output_dir']).glob('.pending-*')))

    def test_input_scope_and_private_files_refused_before_network(self):
        invalid = []
        cfg = copy.deepcopy(self.config); cfg['approved_read_only'] = False; invalid.append(cfg)
        cfg = copy.deepcopy(self.config); cfg['roles'][0]['selection']['key'] = 'foreign/key'; invalid.append(cfg)
        cfg = copy.deepcopy(self.config); cfg['roles'][0]['selection']['expected_etag'] = 'W/"weak"'; invalid.append(cfg)
        cfg = copy.deepcopy(self.config); cfg['roles'][0]['selection']['key'] = 'legacy-iam/../escape'; invalid.append(cfg)
        cfg = copy.deepcopy(self.config); cfg['roles'].append(cfg['roles'][0]); invalid.append(cfg)
        cfg = copy.deepcopy(self.config); cfg['roles'][0].pop('selection'); invalid.append(cfg)
        for cfg in invalid:
            with self.assertRaises(OpsError):
                inspector.inspect(cfg, mode='inspect')
        self.credentials.chmod(0o644)
        with self.assertRaises(OpsError) as caught:
            self.run_inspection(mode='inspect')
        self.assertEqual(caught.exception.code, 'private_permissions_required')
        self.assertFalse(self.server.requests)

    def test_no_output_overwrite_or_symlink_and_safe_cli_errors(self):
        output = Path(self.config['output_dir'])
        output.mkdir(mode=0o700)
        with self.assertRaises(OpsError):
            self.run_inspection()
        output.rmdir()
        output.symlink_to(self.case, target_is_directory=True)
        with self.assertRaises(OpsError):
            self.run_inspection()
        config = self.case / 'config.json'
        config.write_text(json.dumps(self.config)); config.chmod(0o600)
        alias = self.case / 'alias.json'; alias.symlink_to(config)
        stream = io.StringIO()
        with patch('sys.stdout', stream):
            status = inspector.main(['list', '--config', str(alias)])
        self.assertEqual(status, 1)
        self.assertNotIn(str(alias), stream.getvalue())
        self.assertFalse(self.server.requests)


if __name__ == '__main__':
    unittest.main()
