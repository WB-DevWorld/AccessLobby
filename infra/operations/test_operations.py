"""Isolated real crypto/TLS/storage fixtures; never contact a real destination."""
import datetime as dt
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import re
import shutil
import socket
import socketserver
import smtplib
import ssl
import subprocess
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, quote, urlsplit

import backup
import monitor
from ops_core import (CONTRACT, OpsError, atomic_json, read_json, run_tool, secure_path,
                      absolute_timeout, task_lock, timestamp, utc_now)
from s3_store import S3Store

OPENSSL = str(Path(shutil.which('openssl')).resolve())


class StorageHandler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *_args):
        pass

    def reply(self, status, data=b''):
        self.send_response(status)
        self.send_header('Connection', 'close')
        self.close_connection = True
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def authorize(self, body):
        authorization = self.headers.get('authorization', '')
        match = re.fullmatch(r'AWS4-HMAC-SHA256 Credential=fixture-access/([^,]+), SignedHeaders=([^,]+), Signature=([0-9a-f]{64})', authorization)
        if not match or self.headers.get('x-amz-content-sha256') != hashlib.sha256(body).hexdigest():
            return False
        scope, names, supplied = match.groups()
        request = urlsplit(self.path)
        query = '&'.join(quote(k, safe='~') + '=' + quote(v[0], safe='~') for k, v in sorted(parse_qs(request.query, keep_blank_values=True).items()))
        canonical_headers = ''.join(name + ':' + self.headers[name].strip() + '\n' for name in names.split(';'))
        canonical = '\n'.join([self.command, request.path, query, canonical_headers, names, hashlib.sha256(body).hexdigest()])
        key = b'AWS4fixture-secret'
        for item in scope.split('/'):
            key = hmac.new(key, item.encode(), hashlib.sha256).digest()
        to_sign = '\n'.join(['AWS4-HMAC-SHA256', self.headers['x-amz-date'], scope, hashlib.sha256(canonical.encode()).hexdigest()])
        return hmac.compare_digest(hmac.new(key, to_sign.encode(), hashlib.sha256).hexdigest(), supplied)

    def do_PUT(self):
        body = self.rfile.read(int(self.headers.get('content-length', '0')))
        if not self.authorize(body):
            return self.reply(403)
        if self.headers.get('x-amz-acl') != 'private' or self.headers.get('if-none-match') != '*':
            return self.reply(400)
        key = self.path.split('/fixture-backups/', 1)[-1]
        if key in self.server.objects:
            return self.reply(412)
        self.server.objects[key] = body
        self.reply(200)

    def do_GET(self):
        if self.path in {'/', '/health/live', '/health/ready', '/realms/accesslobby-first-party/.well-known/openid-configuration'}:
            if self.path == '/health/live':
                value = {'status': 'ok', 'version': 'a' * 40}
            elif self.path == '/health/ready':
                value = {'status': 'ready', 'version': 'a' * 40}
            elif 'openid-configuration' in self.path:
                value = {'issuer': f'https://backup.test:{self.server.server_port}/realms/accesslobby-first-party'}
            else:
                value = {'page': 'public shell'}
            return self.reply(200, json.dumps(value).encode())
        if not self.authorize(b''):
            return self.reply(403)
        target = urlsplit(self.path)
        key = target.path.split('/fixture-backups/', 1)[-1]
        query = parse_qs(target.query, keep_blank_values=True)
        if 'list-type' in query:
            prefix = query['prefix'][0]
            contents = ''.join('<Contents><Key>' + name + '</Key></Contents>' for name in sorted(self.server.objects) if name.startswith(prefix))
            return self.reply(200, ('<ListBucketResult><Prefix>' + prefix + '</Prefix><IsTruncated>false</IsTruncated>' + contents + '</ListBucketResult>').encode())
        if key not in self.server.objects:
            return self.reply(404)
        if 'acl' in query:
            grantee = '<URI>http://acs.amazonaws.com/groups/global/AllUsers</URI>' if self.server.public_acl or key in self.server.public_keys else '<ID>fixture-owner</ID>'
            return self.reply(200, ('<AccessControlPolicy><Owner><ID>fixture-owner</ID></Owner><AccessControlList><Grant><Grantee>' + grantee +
                                   '</Grantee><Permission>FULL_CONTROL</Permission></Grant></AccessControlList></AccessControlPolicy>').encode())
        content = self.server.objects[key]
        if key in self.server.slow_keys:
            self.close_connection = True
            self.send_response(200)
            self.send_header('Content-Length', str(len(content)))
            self.end_headers()
            try:
                for value in content:
                    self.wfile.write(bytes([value]))
                    self.wfile.flush()
                    time.sleep(0.02)
            except OSError:
                pass
            return
        return self.reply(200, (b'X' + content[1:]) if self.server.corrupt or key in self.server.corrupt_keys else content)

    def do_DELETE(self):
        if not self.authorize(b'') or self.server.refuse_delete:
            return self.reply(403)
        key = self.path.split('/fixture-backups/', 1)[-1]
        self.server.deleted.append(key)
        self.server.objects.pop(key, None)
        self.reply(204)


class OperationsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root_context = tempfile.TemporaryDirectory(prefix='ops-tests-', dir='/dev/shm')
        cls.root = Path(cls.root_context.name)
        cls.key, cls.cert = cls.root / 'recovery-key.pem', cls.root / 'recipient-cert.pem'
        subprocess.run([OPENSSL, 'req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-days', '30', '-keyout', str(cls.key), '-out', str(cls.cert),
                        '-subj', '/CN=backup.test', '-addext', 'subjectAltName=DNS:backup.test'], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        cls.key.chmod(0o600)
        cls.cert.chmod(0o600)
        cls.server = ThreadingHTTPServer(('127.0.0.1', 0), StorageHandler)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cls.cert, cls.key)
        cls.server.socket = context.wrap_socket(cls.server.socket, server_side=True)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=2)
        cls.root_context.cleanup()

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix='case-', dir=self.root)
        self.case = Path(self.directory.name)
        self.memory = tempfile.TemporaryDirectory(prefix='accesslobby-ops-test-', dir='/dev/shm')
        self.state, self.work = self.case / 'state', Path(self.memory.name)
        self.state.mkdir(mode=0o700)
        self.credentials = self.case / 'credentials.json'
        self.write(self.credentials, {'access_key': 'fixture-access', 'secret_key': 'fixture-secret'})
        self.storage = {'endpoint': f'https://backup.test:{self.server.server_port}', 'region': 'rbx', 'bucket': 'fixture-backups',
                        'prefix': 'qualification', 'credentials_file': str(self.credentials), 'retention_days': 30, 'minimum_copies': 2,
                        'ca_file': str(self.cert)}
        self.config = {'contract': CONTRACT, 'environment': 'isolated-test', 'source': 'a' * 40, 'state_dir': str(self.state), 'work_dir': str(self.work),
                       'tools': {'openssl': OPENSSL}, 's3': self.storage, 'encryption_certificate': str(self.cert), 'smtp': {'enabled': False}}
        self.server.objects, self.server.deleted = {}, []
        self.server.corrupt, self.server.public_acl, self.server.refuse_delete = False, False, False
        self.server.public_keys, self.server.corrupt_keys = set(), set()
        self.server.slow_keys = set()
        original = socket.getaddrinfo
        self.dns = patch('socket.getaddrinfo', side_effect=lambda host, *args, **kwargs:
                         original('127.0.0.1' if host == 'backup.test' and not kwargs.get('flags', 0) & socket.AI_NUMERICHOST else host, *args, **kwargs))
        self.dns.start()

    def tearDown(self):
        self.dns.stop()
        self.memory.cleanup()
        self.directory.cleanup()

    @staticmethod
    def write(path, value):
        path.write_text(json.dumps(value) if not isinstance(value, str) else value)
        path.chmod(0o600)

    def test_crypto_is_real_authenticated_encryption_and_decryption_reproduces_binary_input(self):
        source, encrypted, decrypted = [self.work / name for name in ['plain', 'archive.cms', 'recovered']]
        content = b'PGDMP' + os.urandom(2 * 1024 * 1024)
        source.write_bytes(content)
        backup.encrypt_archive(self.config, source, encrypted)
        self.assertNotIn(content[:80], encrypted.read_bytes())
        run_tool([OPENSSL, 'cms', '-decrypt', '-binary', '-inform', 'DER', '-in', str(encrypted), '-recip', str(self.cert),
                  '-inkey', str(self.key), '-out', str(decrypted)])
        self.assertEqual(decrypted.read_bytes(), content)
        tampered = bytearray(encrypted.read_bytes())
        tampered[len(tampered) // 2] ^= 1
        encrypted.write_bytes(tampered)
        with self.assertRaises(OpsError):
            run_tool([OPENSSL, 'cms', '-decrypt', '-binary', '-inform', 'DER', '-in', str(encrypted), '-recip', str(self.cert),
                      '-inkey', str(self.key), '-out', str(decrypted)])

    def test_actual_tls_sigv4_private_upload_and_full_readback(self):
        body = self.work / 'ciphertext'
        body.write_bytes(os.urandom(200000))
        digest = hashlib.sha256(body.read_bytes()).hexdigest()
        client = S3Store(self.storage)
        client.put_verified('qualification/test.cms', body, digest, body.stat().st_size)
        self.assertEqual(self.server.objects['qualification/test.cms'], body.read_bytes())
        self.write(self.credentials, {'access_key': 'fixture-access', 'secret_key': 'wrong-secret'})
        with self.assertRaisesRegex(OpsError, 'storage_request_failed'):
            S3Store(self.storage).put_verified('qualification/denied.cms', body, digest, body.stat().st_size)
        self.assertNotIn('qualification/denied.cms', self.server.objects)

    def test_upload_refuses_untrusted_tls_public_acl_and_corrupted_readback(self):
        body = self.work / 'ciphertext'
        body.write_bytes(b'encrypted fixture bytes')
        digest = hashlib.sha256(body.read_bytes()).hexdigest()
        without_ca = {key: value for key, value in self.storage.items() if key != 'ca_file'}
        with self.assertRaisesRegex(OpsError, 'storage_transport_failed'):
            S3Store(without_ca).put_verified('qualification/untrusted.cms', body, digest, body.stat().st_size)
        self.server.public_acl = True
        with self.assertRaisesRegex(OpsError, 'storage_object_not_private'):
            S3Store(self.storage).put_verified('qualification/public.cms', body, digest, body.stat().st_size)
        self.server.public_acl, self.server.corrupt = False, True
        with self.assertRaisesRegex(OpsError, 'storage_integrity_failed'):
            S3Store(self.storage).put_verified('qualification/corrupted.cms', body, digest, body.stat().st_size)

    def test_offhost_refusal_covers_all_literal_loopback_unspecified_and_mapped_addresses(self):
        for endpoint in ['https://127.0.0.2:9443', 'https://127.255.255.254', 'https://0.0.0.0', 'https://[::]',
                         'https://[::1]', 'https://[::ffff:127.0.0.2]', 'https://169.254.1.2', 'https://sub.localhost']:
            with self.assertRaisesRegex(OpsError, 'offhost_storage_required'):
                S3Store({**self.storage, 'endpoint': endpoint})
        for endpoint in ['https://127.1', 'https://2130706433', 'https://0x7f000001', 'https://0177.0.0.1']:
            with self.assertRaisesRegex(OpsError, 'canonical_storage_host_required'):
                S3Store({**self.storage, 'endpoint': endpoint})

    def test_weak_rsa_recipient_is_refused_before_encryption(self):
        weak_key, weak_cert = self.case / 'weak.key', self.case / 'weak.pem'
        subprocess.run([OPENSSL, 'req', '-x509', '-newkey', 'rsa:1024', '-nodes', '-days', '30', '-keyout', str(weak_key), '-out', str(weak_cert),
                        '-subj', '/CN=weak-fixture'], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        weak_cert.chmod(0o600)
        source, target = self.work / 'source', self.work / 'encrypted'
        source.write_bytes(b'private fixture')
        with self.assertRaisesRegex(OpsError, 'rsa_3072_to_8192_recipient_required'):
            backup.encrypt_archive({**self.config, 'encryption_certificate': str(weak_cert)}, source, target)
        self.assertFalse(target.exists())

    def test_retention_is_exact_prefix_age_and_minimum_copies_scoped_and_failure_is_not_success(self):
        prefix = 'qualification/isolated-test/identity/'
        dates = ['20260101T000000Z', '20260102T000000Z', '20261127T000000Z', '20261128T000000Z']
        digest = hashlib.sha256(b'ciphertext').hexdigest()
        keys = [prefix + date + '-' + str(i) * 32 + '-' + digest + '.cms' for i, date in enumerate(dates)]
        untouched = ['unrelated/20260101T000000Z-' + 'f' * 32 + '.cms', prefix + 'manual.cms', prefix + '../foreign.cms']
        self.server.objects = {key: b'ciphertext' for key in keys + untouched}
        self.assertEqual(S3Store(self.storage).prune(prefix, dt.datetime(2026, 11, 28, tzinfo=dt.timezone.utc)), 2)
        self.assertEqual(self.server.deleted, keys[1::-1])
        self.assertTrue(all(key in self.server.objects for key in keys[2:] + untouched))
        self.server.objects[keys[0]] = b'ciphertext'
        self.server.refuse_delete = True
        with self.assertRaisesRegex(OpsError, 'storage_request_failed'):
            S3Store(self.storage).prune(prefix, dt.datetime(2026, 11, 28, tzinfo=dt.timezone.utc))

    def test_failed_newer_orphans_cannot_reduce_actual_verified_retention_floor(self):
        prefix = 'qualification/isolated-test/identity/'
        body = self.work / 'ciphertext'
        body.write_bytes(b'owned encrypted storage fixture')
        digest = hashlib.sha256(body.read_bytes()).hexdigest()
        client = S3Store(self.storage)
        old = [prefix + date + '-' + str(index) * 32 + '-' + digest + '.cms'
               for index, date in enumerate(['20260101T000000Z', '20260102T000000Z'])]
        failed = prefix + '20261127T000000Z-' + 'b' * 32 + '-' + digest + '.cms'
        current = prefix + '20261128T000000Z-' + 'c' * 32 + '-' + digest + '.cms'
        for fault in ['corrupt_keys', 'public_keys']:
            self.server.objects, self.server.deleted = {}, []
            self.server.corrupt_keys, self.server.public_keys = set(), set()
            for key in old:
                client.put_verified(key, body, digest, body.stat().st_size)
            getattr(self.server, fault).add(failed)
            with self.assertRaises(OpsError):
                client.put_verified(failed, body, digest, body.stat().st_size)
            self.assertIn(failed, self.server.objects, 'A failed verification can leave an uploaded orphan')
            client.put_verified(current, body, digest, body.stat().st_size)
            with self.assertRaises(OpsError):
                client.prune(prefix, dt.datetime(2026, 11, 28, tzinfo=dt.timezone.utc))
            self.assertEqual(self.server.deleted, [], 'No DELETE may precede verification of the retained-copy floor')
            self.assertTrue(all(key in self.server.objects for key in old))

    def test_complete_configuration_job_encrypts_uploads_verifies_and_marks_only_actual_success(self):
        protected = self.case / 'protected-env'
        self.write(protected, 'SESSION_SECRET=never-export-this-secret\n')
        self.config['configuration_files'] = [{'label': 'deployment-environment', 'path': str(protected)}]
        report = backup.execute(self.config, 'configuration')
        self.assertEqual(report['status'], 'pass', report.get('error'))
        self.assertTrue(report['remoteVerified'])
        self.assertNotIn('never-export-this-secret', json.dumps(report))
        self.assertEqual(list(self.work.iterdir()), [])
        self.assertEqual(read_json(self.state / 'backup-configuration-last-success.json')['runId'], report['runId'])
        self.server.corrupt = True
        failed = backup.execute(self.config, 'configuration')
        self.assertEqual(failed['status'], 'fail')
        self.assertFalse(failed['remoteVerified'])
        self.assertEqual(read_json(self.state / 'backup-configuration-last-success.json')['runId'], report['runId'])
        self.assertEqual(read_json(self.state / 'backup-configuration-latest.json')['status'], 'fail')
        self.assertEqual(list(self.work.iterdir()), [])

    def test_protected_files_symlinks_permissions_concurrency_and_plaintext_storage_fail_closed(self):
        protected = self.case / 'secret'
        self.write(protected, 'secret')
        symbolic = self.case / 'symlink'
        symbolic.symlink_to(protected)
        with self.assertRaises(OpsError):
            secure_path(symbolic)
        protected.chmod(0o644)
        with self.assertRaisesRegex(OpsError, 'private_permissions_required'):
            secure_path(protected)
        with task_lock(self.state, 'backup-identity'):
            with self.assertRaisesRegex(OpsError, 'operation_already_running'):
                with task_lock(self.state, 'backup-identity'):
                    self.fail('Concurrent backup entered the protected section')
        bad = {**self.config, 'work_dir': str(Path.cwd())}
        report = backup.execute(bad, 'configuration')
        self.assertEqual(report['status'], 'fail')
        self.assertEqual(report['error'], 'protected_tmpfs_required')

    def test_process_failure_timeout_and_output_limit_are_bounded_and_never_echo_output(self):
        import sys
        with self.assertRaisesRegex(OpsError, 'operation_command_failed') as raised:
            run_tool([sys.executable, '-c', 'import sys; print("never-export-secret", file=sys.stderr); sys.exit(1)'])
        self.assertNotIn('never-export', str(raised.exception))
        with self.assertRaisesRegex(OpsError, 'operation_timed_out'):
            run_tool([sys.executable, '-c', 'import time; time.sleep(5)'], timeout=0.1)
        with self.assertRaisesRegex(OpsError, 'tool_output_limit_exceeded'):
            run_tool([sys.executable, '-c', 'print("x"*10000)'], output_limit=100)

    def test_absolute_wall_deadline_interrupts_blocking_io_and_restores_outer_deadline(self):
        import signal
        import time
        started = time.monotonic()
        with self.assertRaisesRegex(OpsError, 'operation_timed_out'):
            with absolute_timeout(0.1):
                left, right = socket.socketpair()
                try:
                    left.recv(1)
                finally:
                    left.close()
                    right.close()
        self.assertLess(time.monotonic() - started, 1)
        self.assertEqual(signal.getitimer(signal.ITIMER_REAL), (0.0, 0.0))
        with absolute_timeout(1):
            with absolute_timeout(5):
                time.sleep(0.01)
            remaining, _ = signal.getitimer(signal.ITIMER_REAL)
            self.assertGreater(remaining, 0)
            self.assertLess(remaining, 1)

    def test_absolute_deadline_interrupts_actual_tls_slow_trickle_body(self):
        key = 'qualification/slow.cms'
        self.server.objects[key] = b'x' * 1000
        self.server.slow_keys.add(key)
        client = S3Store(self.storage)
        started = time.monotonic()
        with self.assertRaisesRegex(OpsError, 'operation_timed_out'):
            with absolute_timeout(0.15):
                client._request('GET', key)
        self.assertLess(time.monotonic() - started, 1)

    def test_backup_monitor_refuses_stale_latest_failed_or_unverified_receipts(self):
        report = {'contract': CONTRACT, 'task': 'backup-identity', 'runId': 'a' * 32, 'status': 'pass', 'remoteVerified': True,
                  'environment': self.config['environment'], 'privateAclVerified': True,
                  'ciphertextSha256': 'b' * 64, 'completedAt': timestamp()}
        for suffix in ['latest', 'last-success']:
            atomic_json(self.state / ('backup-identity-' + suffix + '.json'), report)
        self.assertLess(monitor.assess_backup(self.state, 'identity', 300, utc_now(), environment=self.config['environment'])['ageSeconds'], 2)
        atomic_json(self.state / 'backup-identity-latest.json', {**report, 'status': 'fail'})
        with self.assertRaisesRegex(OpsError, 'latest_backup_failed'):
            monitor.assess_backup(self.state, 'identity', 300, utc_now(), environment=self.config['environment'])
        atomic_json(self.state / 'backup-identity-latest.json', report)
        atomic_json(self.state / 'backup-identity-last-success.json', {**report, 'remoteVerified': False})
        with self.assertRaisesRegex(OpsError, 'backup_integrity_not_observed'):
            monitor.assess_backup(self.state, 'identity', 300, utc_now(), environment=self.config['environment'])
        atomic_json(self.state / 'backup-identity-last-success.json', {**report, 'completedAt': timestamp(utc_now() - dt.timedelta(days=2))})
        with self.assertRaisesRegex(OpsError, 'backup_stale_or_clock_invalid'):
            monitor.assess_backup(self.state, 'identity', 300, utc_now(), environment=self.config['environment'])

    def test_alert_without_approved_destination_is_private_outbox_only_and_repeated_failure_is_bounded(self):
        event = {'contract': CONTRACT, 'task': 'monitor', 'runId': 'c' * 32, 'environment': 'isolated-test', 'source': 'a' * 40,
                 'completedAt': timestamp(), 'failures': [{'check': 'api-ready', 'error': 'https_probe_failed'}]}
        self.assertEqual(monitor.deliver_alert(self.config, event), 'local-outbox-only')
        self.assertEqual(monitor.deliver_alert(self.config, {**event, 'runId': 'd' * 32}), 'local-outbox-only')
        files = list((self.state / 'outbox').glob('*.json'))
        self.assertEqual(len(files), 1)
        self.assertEqual(files[0].stat().st_mode & 0o777, 0o600)
        self.assertEqual(read_json(files[0])['delivery'], 'pending')

    def test_real_starttls_auth_and_recipient_acceptance_are_required_before_delivery_receipt(self):
        import base64
        import sys
        certificate, key = self.cert, self.key
        class SMTPHandler(socketserver.StreamRequestHandler):
            def finish(handler):
                try:
                    super().finish()
                finally:
                    handler.connection.close()

            def handle(handler):
                handler.wfile.write(b'220 isolated SMTP fixture\r\n')
                authenticated = False
                while line := handler.rfile.readline(65537):
                    command = line.decode().strip()
                    upper = command.upper()
                    if upper.startswith('EHLO'):
                        handler.wfile.write(b'250-fixture\r\n250-STARTTLS\r\n250 AUTH PLAIN\r\n')
                    elif upper == 'STARTTLS':
                        handler.wfile.write(b'220 Begin TLS\r\n')
                        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
                        context.load_cert_chain(certificate, key)
                        handler.connection = context.wrap_socket(handler.connection, server_side=True)
                        handler.rfile = handler.connection.makefile('rb')
                        handler.wfile = handler.connection.makefile('wb', buffering=0)
                    elif upper.startswith('AUTH PLAIN '):
                        authenticated = base64.b64decode(command.split()[-1]) == b'\x00fixture-user\x00fixture-password'
                        handler.wfile.write(b'235 Authenticated\r\n' if authenticated else b'535 Refused\r\n')
                    elif upper.startswith('MAIL FROM:'):
                        handler.wfile.write(b'250 Sender accepted\r\n' if authenticated else b'530 Authentication required\r\n')
                    elif upper.startswith('RCPT TO:'):
                        handler.wfile.write(b'550 Recipient refused\r\n' if handler.server.refuse_recipient else b'250 Recipient accepted\r\n')
                    elif upper == 'DATA':
                        handler.wfile.write(b'354 Send message\r\n')
                        body = bytearray()
                        while (part := handler.rfile.readline(65537)) != b'.\r\n':
                            if not part or len(body) > 65536:
                                return
                            body.extend(part)
                        handler.server.messages.append(bytes(body))
                        handler.wfile.write(b'250 Accepted fixture only\r\n')
                    elif upper == 'QUIT':
                        handler.wfile.write(b'221 Goodbye\r\n')
                        return
                    else:
                        handler.wfile.write(b'250 OK\r\n')
        server = socketserver.ThreadingTCPServer(('127.0.0.1', 0), SMTPHandler)
        server.messages, server.refuse_recipient = [], False
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        secret = self.case / 'smtp-password'
        self.write(secret, 'fixture-password')
        self.config['smtp'] = {'enabled': True, 'host': 'backup.test', 'port': 587, 'username': 'fixture-user', 'password_file': str(secret),
                               'sender': 'ops-fixture@example.invalid', 'recipient': 'approved-fixture@example.invalid', 'approved_destination': True}
        event = {'contract': CONTRACT, 'task': 'monitor', 'runId': 'c' * 32, 'failures': [{'check': 'backup-iam', 'error': 'latest_backup_failed'}]}
        smtp_class, default_context = smtplib.SMTP, ssl.create_default_context
        try:
            with patch('monitor.smtplib.SMTP', side_effect=lambda host, _port, **kwargs: smtp_class(host, server.server_address[1], **kwargs)), \
                 patch('monitor.ssl.create_default_context', side_effect=lambda: default_context(cafile=self.cert)):
                self.assertEqual(monitor.deliver_alert(self.config, event), 'smtp-accepted')
                self.assertEqual(monitor.deliver_alert(self.config, event), 'smtp-accepted-deduplicated')
                self.assertEqual(len(server.messages), 1)
                self.assertNotIn(b'fixture-password', server.messages[0])
                receipt_path = next((self.state / 'outbox').glob('*.json'))
                prior = read_json(receipt_path)
                future = {**prior, 'deliveredAt': timestamp(utc_now() + dt.timedelta(days=1))}
                atomic_json(receipt_path, future)
                with self.assertRaisesRegex(OpsError, '^alert_acceptance_receipt_invalid$'):
                    monitor.deliver_alert(self.config, event)
                self.assertEqual(len(server.messages), 1, 'A backward clock must fail visibly without duplicating accepted mail')
                self.assertEqual(read_json(receipt_path), future, 'The known SMTP acceptance must remain available for reconciliation')
                self.config['smtp']['recipient'] = 'new-approved-fixture@example.invalid'
                self.assertEqual(monitor.deliver_alert(self.config, event), 'smtp-accepted')
                self.assertEqual(len(server.messages), 2, 'A changed approved destination needs its own delivery')
                server.refuse_recipient = True
                failed = {**event, 'failures': [{'check': 'api-ready', 'error': 'unexpected_http_status'}]}
                with self.assertRaisesRegex(OpsError, 'alert_delivery_failed'):
                    monitor.deliver_alert(self.config, failed)
                receipts = [read_json(path) for path in (self.state / 'outbox').glob('*.json')]
                self.assertEqual(sorted(row['delivery'] for row in receipts), ['pending', 'smtp-accepted', 'smtp-accepted'])
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_monitor_failure_logic_emits_actionable_safe_outbox_and_nonpassing_status(self):
        origin = f'https://backup.test:{self.server.server_port}'
        self.config['monitor'] = {'api_origin': origin, 'web_origin': origin, 'iam_origin': origin,
            'issuer': origin + '/realms/accesslobby-first-party', 'expected_source': 'a' * 40, 'api_container': 'f' * 64,
            'backup_max_age_seconds': 300, 'certificate_warning_days': 14, 'login_error_threshold': 5, 'api_error_threshold': 1}
        for kind in ['identity', 'iam', 'configuration']:
            row = {'contract': CONTRACT, 'task': 'backup-' + kind, 'runId': 'e' * 32, 'status': 'pass', 'remoteVerified': True,
                   'environment': self.config['environment'], 'privateAclVerified': True,
                   'ciphertextSha256': 'b' * 64, 'completedAt': timestamp()}
            for suffix in ['latest', 'last-success']:
                atomic_json(self.state / ('backup-' + kind + '-' + suffix + '.json'), row)
        probe = monitor.probe_https
        tls_context = ssl.create_default_context(cafile=self.cert)
        metrics = {'identity': {'failed': 0, 'staleQueued': 0, 'expiredRunning': 0},
                   'iam': {'eventsEnabled': True, 'loginErrorsRecorded': True, 'loginErrors': 0}}
        with patch('monitor.probe_https', side_effect=lambda *args, **kwargs: probe(*args, **kwargs, context=tls_context)), \
             patch('monitor.postgres_metrics', side_effect=lambda _config, kind, _query: metrics[kind]), \
             patch('monitor.api_error_counts', return_value={'identity.unavailable': 0, 'identity.rejected': 0, 'identity.resolved': 1}):
            passing = monitor.execute(self.config)
            self.assertEqual(passing['status'], 'pass')
            for recording in [False, None, 1, 'true']:
                metrics['iam']['loginErrorsRecorded'] = recording
                unavailable = monitor.execute(self.config)
                self.assertEqual(unavailable['status'], 'fail')
                self.assertEqual(unavailable['failures'],
                                 [{'check': 'login-errors', 'error': 'iam_login_events_disabled_or_missing'}])
                self.assertEqual(unavailable['alertDelivery'], 'local-outbox-only')
            metrics['iam']['loginErrorsRecorded'] = True
            self.assertEqual(monitor.execute(self.config)['status'], 'pass')
            metrics['iam']['loginErrors'] = 5
            metrics['identity']['staleQueued'] = 1
            failed = monitor.execute(self.config)
            self.assertEqual(failed['status'], 'fail')
            self.assertEqual({row['error'] for row in failed['failures']}, {'iam_login_error_threshold', 'activation_worker_attention_required'})
            self.assertEqual(failed['alertDelivery'], 'local-outbox-only')
            self.assertEqual(len(list((self.state / 'outbox').glob('*.json'))), 2)
            self.config['monitor']['certificate_warning_days'] = 60
            cert_failure = monitor.execute(self.config)
            self.assertIn('certificate_expiring', {row['error'] for row in cert_failure['failures']})

    def test_log_sampler_captures_error_stderr_but_retains_only_fixed_counters(self):
        import sys
        executable = self.case / 'docker'
        executable.write_text('#!' + sys.executable + '\nimport sys\nprint(\'{"event":"identity.unavailable","subject":"never-export-subject","token":"never-export-token"}\',file=sys.stderr)\nprint(\'{"event":"database.connection_failed","phase":"idle"}\',file=sys.stderr)\n')
        executable.chmod(0o700)
        self.config['tools']['docker'] = str(executable)
        counts = monitor.api_error_counts(self.config, 'a' * 64)
        self.assertEqual(counts['identity.unavailable'], 1)
        self.assertEqual(counts['database.connection_failed'], 1)
        self.assertNotIn('never-export', json.dumps(counts))
        with self.assertRaisesRegex(OpsError, 'exact_api_container_required'):
            monitor.api_error_counts(self.config, '--privileged')

    def test_missing_postgresql_clients_fail_explicitly_without_fabricating_dump_success(self):
        report = backup.execute(self.config, 'identity')
        self.assertEqual(report['status'], 'fail')
        self.assertEqual(report['error'], 'postgresql_clients_required')
        self.assertFalse(report['remoteVerified'])
        self.assertFalse((self.state / 'backup-identity-last-success.json').exists())

    def test_ci_cleanup_failure_never_becomes_passing_rehearsal_or_suppresses_other_owned_cleanup(self):
        from ci_postgres_backup import cleanup_owned
        calls = []
        def sql(_database, statement):
            calls.append(statement)
            if 'owned-b' in statement:
                raise OpsError('operation_command_failed')
        with self.assertRaisesRegex(OpsError, 'ci_owned_cleanup_failed'):
            cleanup_owned(['owned-a', 'owned-b'], sql, lambda: calls.append('remote-cleanup'), lambda: calls.append('local-cleanup'))
        self.assertEqual(calls, ['DROP DATABASE owned-b WITH (FORCE)', 'DROP DATABASE owned-a WITH (FORCE)', 'remote-cleanup', 'local-cleanup'])
        calls.clear()
        cleanup_owned(['owned-a'], sql, lambda: calls.append('remote-cleanup'), lambda: calls.append('local-cleanup'))
        self.assertEqual(calls, ['DROP DATABASE owned-a WITH (FORCE)', 'remote-cleanup', 'local-cleanup'])

    def test_external_monitor_checks_real_tls_without_inventing_local_backup_login_or_worker_results(self):
        origin = f'https://backup.test:{self.server.server_port}'
        self.config['monitor'] = {'api_origin': origin, 'web_origin': origin, 'iam_origin': origin,
            'issuer': origin + '/realms/accesslobby-first-party', 'expected_source': 'a' * 40, 'certificate_warning_days': 14}
        probe = monitor.probe_https
        tls_context = ssl.create_default_context(cafile=self.cert)
        with patch('monitor.probe_https', side_effect=lambda *args, **kwargs: probe(*args, **kwargs, context=tls_context)), \
             patch('monitor.postgres_metrics', side_effect=AssertionError('External monitoring must not query protected databases')):
            report = monitor.execute(self.config, external=True)
            self.assertEqual(report['task'], 'external-monitor')
            self.assertEqual(report['status'], 'pass')
            self.assertEqual({item['check'] for item in report['checks']}, {'api-live', 'api-ready', 'web', 'iam-discovery'})
            self.config['monitor']['expected_source'] = 'b' * 40
            report = monitor.execute(self.config, external=True)
            self.assertEqual(report['status'], 'fail')
            self.assertEqual({row['error'] for row in report['failures']}, {'health_response_mismatch'})


if __name__ == '__main__':
    unittest.main()
