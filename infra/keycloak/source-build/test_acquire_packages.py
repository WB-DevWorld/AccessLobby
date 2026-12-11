import hashlib
import http.server
import io
import os
from pathlib import Path
import signal
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import acquire_packages as acquisition


class Response(io.BytesIO):
    def __init__(self, body, url, status=200, length=None):
        super().__init__(body)
        self.status = status
        self.headers = {} if length is None else {'Content-Length': str(length)}
        self.url = url

    def geturl(self):
        return self.url


class Opener:
    def __init__(self, response):
        self.response = response

    def open(self, request, timeout):
        return self.response


class PackageAcquisitionTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.directory = Path(self.temporary.name)
        self.body = b'owned package fixture bytes'
        self.pin = {'role': 'runtime', 'filename': 'fixture.deb',
                    'url': acquisition.ORIGIN + 'pool/main/f/fixture/fixture.deb',
                    'bytes': len(self.body), 'sha256': hashlib.sha256(self.body).hexdigest()}

    def partial(self):
        descriptor, name = tempfile.mkstemp(prefix='.fixture.deb.', suffix='.partial', dir=self.directory)
        os.close(descriptor)
        return Path(name)

    def test_runtime_refresh_preserves_separate_icu_input(self):
        pins = acquisition.locked_artifacts()
        self.assertEqual(len(pins), 118)
        self.assertEqual(sum(p['bytes'] for p in pins if p['role'] == 'runtime'), 33634282)
        self.assertEqual(pins[-1], acquisition.BUILDER_ICU)
        self.assertTrue(pins[-1]["url"].startswith("https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/"))
        self.assertTrue(all(p["url"].startswith("https://snapshot.ubuntu.com/ubuntu/20261211T000000Z/")
                            for p in pins[:-1]))
        self.assertEqual(len({p['filename'] for p in pins}), 118)

    def test_exact_response_is_written_but_not_installed(self):
        partial = self.partial()
        acquisition.download_once(self.pin, partial, Opener(Response(self.body, self.pin['url'], length=len(self.body))))
        self.assertEqual(partial.read_bytes(), self.body)
        self.assertEqual(list(self.directory.iterdir()), [partial])

    def test_wrong_hash_truncation_overrun_status_and_length_are_refused(self):
        cases = [
            (b'x' * len(self.body), 200, None, 'downloaded_hash_mismatch'),
            (self.body[:-1], 200, None, 'downloaded_size_mismatch'),
            (self.body + b'x', 200, None, 'response_too_large'),
            (self.body, 503, None, 'http_503_unavailable'),
            (self.body, 200, len(self.body) + 1, 'response_length_mismatch'),
        ]
        for body, status, length, reason in cases:
            with self.subTest(reason=reason):
                partial = self.partial()
                with self.assertRaisesRegex(acquisition.AcquisitionRefused, reason):
                    acquisition.download_once(self.pin, partial, Opener(Response(body, self.pin['url'], status, length)))
                partial.unlink()
        self.assertFalse(list(self.directory.iterdir()))

    def test_redirect_handler_never_follows_even_same_origin(self):
        with self.assertRaisesRegex(acquisition.AcquisitionRefused, 'redirect_refused'):
            acquisition.NoRedirect().redirect_request(None, None, 302, '', {}, self.pin['url'])

    def test_http_failures_keep_only_safe_status_and_permanent_denials_do_not_retry(self):
        import urllib.error
        for status, reason in acquisition._HTTP_ERRORS.items():
            class FailedOpener:
                def open(self, request, timeout):
                    raise urllib.error.HTTPError('https://PRIVATE-PROXY-URL', status, 'PRIVATE-BODY', {}, io.BytesIO(b'PRIVATE'))
            with self.subTest(status=status):
                path = self.partial()
                with self.assertRaisesRegex(acquisition.AcquisitionRefused, '^' + reason + '$'):
                    acquisition.download_once(self.pin, path, FailedOpener())
                self.assertEqual(path.stat().st_size, 0)
                self.assertEqual(acquisition._ERRORS[reason] in acquisition._RETRYABLE, status in {429, 500, 502, 503, 504})
                path.unlink()
        calls = []
        def permanently_denied(index, partial, deadline, cancelled):
            calls.append(index)
            return acquisition._ERRORS['http_403_refused']
        with self.assertRaisesRegex(acquisition.AcquisitionRefused, 'http_403_refused'):
            acquisition.acquire_one(0, self.pin, self.directory, time.monotonic() + 5, threading.Event(), worker=permanently_denied)
        self.assertEqual(calls, [0]); self.assertFalse(list(self.directory.iterdir()))

    def test_cache_symlink_and_wrong_existing_bytes_are_preserved_and_refused(self):
        target = self.directory / self.pin['filename']
        target.write_bytes(b'unrelated bytes')
        with self.assertRaises(acquisition.AcquisitionRefused):
            acquisition.acquire_one(0, self.pin, self.directory, time.monotonic() + 5, threading.Event())
        self.assertEqual(target.read_bytes(), b'unrelated bytes')
        target.unlink()
        outside = self.directory / 'outside'
        outside.write_bytes(self.body)
        target.symlink_to(outside)
        with self.assertRaises(acquisition.AcquisitionRefused):
            acquisition.acquire_one(0, self.pin, self.directory, time.monotonic() + 5, threading.Event())
        self.assertTrue(target.is_symlink())

    def test_expired_or_cancelled_bundle_does_not_accept_cache_hits(self):
        target = self.directory / self.pin['filename']
        target.write_bytes(self.body)
        cancelled = threading.Event()
        cancelled.set()
        for deadline, event, reason in [(time.monotonic() - 1, threading.Event(), 'package_bundle_deadline'),
                                        (time.monotonic() + 5, cancelled, 'package_bundle_cancelled')]:
            with self.subTest(reason=reason), patch.object(acquisition, 'verify_file') as verify:
                with self.assertRaisesRegex(acquisition.AcquisitionRefused, '^' + reason + '$'):
                    acquisition.acquire_one(0, self.pin, self.directory, deadline, event)
                verify.assert_not_called()
        self.assertEqual(target.read_bytes(), self.body)

    def test_success_received_after_bundle_deadline_does_not_publish(self):
        def worker(index, partial, deadline, cancelled):
            partial.write_bytes(self.body)
            time.sleep(0.03)
            return 0
        with self.assertRaisesRegex(acquisition.AcquisitionRefused, '^package_bundle_deadline$'):
            acquisition.acquire_one(0, self.pin, self.directory, time.monotonic() + 0.01,
                                    threading.Event(), worker=worker)
        self.assertFalse(list(self.directory.iterdir()))

    def test_cache_verification_finishing_after_deadline_is_refused(self):
        target = self.directory / self.pin['filename']
        target.write_bytes(self.body)
        clock = [100.0]
        digest = acquisition.hashlib.sha256
        def slow_digest():
            clock[0] = 102.0
            return digest()
        with patch.object(acquisition.time, 'monotonic', side_effect=lambda: clock[0]), \
             patch.object(acquisition.hashlib, 'sha256', side_effect=slow_digest):
            with self.assertRaisesRegex(acquisition.AcquisitionRefused, '^package_bundle_deadline$'):
                acquisition.acquire_one(0, self.pin, self.directory, 101.0, threading.Event())
        self.assertEqual(target.read_bytes(), self.body)

    def test_parent_rehash_refuses_worker_success_with_wrong_bytes(self):
        def bad_worker(index, partial, deadline, cancelled):
            partial.write_bytes(b'x' * len(self.body))
            return 0
        with self.assertRaisesRegex(acquisition.AcquisitionRefused, 'cached_input_hash_mismatch'):
            acquisition.acquire_one(0, self.pin, self.directory, time.monotonic() + 5, threading.Event(), worker=bad_worker)
        self.assertFalse(list(self.directory.iterdir()))

    def test_fifo_cache_is_refused_without_open_blocking_or_fetch(self):
        target = self.directory / self.pin['filename']
        os.mkfifo(target)
        began = time.monotonic()
        with self.assertRaises(acquisition.AcquisitionRefused):
            acquisition.acquire_one(0, self.pin, self.directory, time.monotonic() + 5, threading.Event())
        self.assertLess(time.monotonic() - began, 1)
        self.assertTrue(target.exists())

    def test_bounded_same_input_retry_never_uses_failed_bytes(self):
        calls = []
        def worker(index, partial, deadline, cancelled):
            calls.append(index)
            partial.write_bytes(self.body if len(calls) == 2 else b'wrong bytes')
            return 0 if len(calls) == 2 else 8
        with patch.object(acquisition, 'ATTEMPTS', 2):
            receipt = acquisition.acquire_one(0, self.pin, self.directory, time.monotonic() + 5, threading.Event(), worker=worker)
        self.assertEqual(calls, [0, 0])
        self.assertEqual(receipt['attempts'], 2)
        self.assertEqual((self.directory / self.pin['filename']).read_bytes(), self.body)
        self.assertFalse(list(self.directory.glob('*.partial')))

    def test_wrong_response_never_publishes_after_last_attempt(self):
        def worker(index, partial, deadline, cancelled):
            partial.write_bytes(b'wrong bytes')
            return 8
        with patch.object(acquisition, 'ATTEMPTS', 1):
            with self.assertRaisesRegex(acquisition.AcquisitionRefused, 'downloaded_hash_mismatch'):
                acquisition.acquire_one(0, self.pin, self.directory, time.monotonic() + 5, threading.Event(), worker=worker)
        self.assertFalse(list(self.directory.iterdir()))

    def test_worker_deadline_kills_owned_process_and_returns_bound(self):
        pidfile = self.directory / 'pid'
        code = "import os,time,pathlib; pathlib.Path(" + repr(str(pidfile)) + ").write_text(str(os.getpid())); time.sleep(30)"
        began = time.monotonic()
        result = acquisition.run_worker(0, self.partial(), time.monotonic() + 0.3,
                                        threading.Event(), command=[sys.executable, '-c', code])
        self.assertEqual(result, 124)
        self.assertLess(time.monotonic() - began, 3)
        if pidfile.exists():
            with self.assertRaises(ProcessLookupError):
                os.kill(int(pidfile.read_text()), 0)

    def test_cancelled_worker_is_terminated_without_a_new_attempt(self):
        event = threading.Event()
        event.set()
        began = time.monotonic()
        with self.assertRaisesRegex(acquisition.AcquisitionRefused, 'cancelled'):
            acquisition.run_worker(0, self.partial(), time.monotonic() + 5, event,
                                   command=[sys.executable, '-c', 'import time; time.sleep(30)'])
        self.assertLess(time.monotonic() - began, 3)

    def test_copy_rechecks_bytes_and_refuses_links(self):
        source = self.directory / 'source'
        source.write_bytes(self.body)
        destination = self.directory / 'copied'
        acquisition.copy_verified(source, destination, self.pin)
        self.assertEqual(destination.read_bytes(), self.body)
        link = self.directory / 'link'
        link.symlink_to(source)
        with self.assertRaises(OSError):
            acquisition.copy_verified(link, self.directory / 'linked-copy', self.pin)

    def test_atomic_publication_does_not_clobber_even_an_empty_destination(self):
        stage = self.directory / 'stage'
        stage.mkdir()
        (stage / 'verified').write_bytes(self.body)
        destination = self.directory / 'destination'
        destination.mkdir()
        with self.assertRaisesRegex(acquisition.AcquisitionRefused, 'fresh_output_directory_required'):
            acquisition.publish_directory(stage, destination)
        self.assertFalse(list(destination.iterdir()))
        self.assertEqual((stage / 'verified').read_bytes(), self.body)
        destination.rmdir()
        acquisition.publish_directory(stage, destination)
        self.assertFalse(stage.exists())
        self.assertEqual((destination / 'verified').read_bytes(), self.body)


@unittest.skipUnless(__import__('shutil').which('openssl'), 'real TLS fixture requires openssl')
class PackageAcquisitionTlsTests(unittest.TestCase):
    def test_real_trusted_tls_and_untrusted_ca_refusal(self):
        import urllib.request
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            key, cert = root / 'key.pem', root / 'cert.pem'
            subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
                            '-keyout', str(key), '-out', str(cert), '-days', '1',
                            '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'],
                           check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
            body = b'owned TLS package bytes'
            class Handler(http.server.BaseHTTPRequestHandler):
                def do_GET(self):
                    self.send_response(200)
                    self.send_header('Content-Length', str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                def log_message(self, *args):
                    pass
            server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(cert, key)
            server.socket = context.wrap_socket(server.socket, server_side=True)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                pin = {'url': f'https://127.0.0.1:{server.server_port}/fixture.deb',
                       'sha256': hashlib.sha256(body).hexdigest(), 'bytes': len(body)}
                def partial(name):
                    path = root / name
                    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                    os.close(descriptor)
                    return path
                trusted = urllib.request.build_opener(acquisition.NoRedirect(), urllib.request.ProxyHandler({}),
                           urllib.request.HTTPSHandler(context=ssl.create_default_context(cafile=str(cert))))
                path = partial('trusted.partial')
                acquisition.download_once(pin, path, trusted)
                self.assertEqual(path.read_bytes(), body)
                untrusted = urllib.request.build_opener(acquisition.NoRedirect(), urllib.request.ProxyHandler({}),
                             urllib.request.HTTPSHandler(context=ssl.create_default_context()))
                with self.assertRaisesRegex(acquisition.AcquisitionRefused, 'transport_unavailable'):
                    acquisition.download_once(pin, partial('untrusted.partial'), untrusted)
            finally:
                server.shutdown()
                server.server_close()
                thread.join(timeout=2)


if __name__ == '__main__':
    unittest.main()
