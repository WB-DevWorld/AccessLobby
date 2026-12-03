"""Owned HTTP/config fixtures; no native IAM or live recovery acceptance."""
from contextlib import contextmanager, redirect_stdout
from http.server import BaseHTTPRequestHandler, HTTPServer
import io
import json
from pathlib import Path
import tempfile
from threading import Thread
import unittest
from unittest.mock import patch

import privileged_mfa as mfa
from test_privileged_mfa import NativeApiFixture


@contextmanager
def owned_reply(body, headers=None):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'

        def do_GET(self):
            self.send_response(200)
            for name, value in headers or [('Content-Length', str(len(body)))]:
                self.send_header(name, value)
            self.send_header('Connection', 'close')
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = HTTPServer(('127.0.0.1', 0), Handler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield mfa.Admin('http://127.0.0.1:' + str(server.server_port), 'master', 'a' * 24)
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
        if thread.is_alive():
            raise AssertionError('Owned HTTP fixture failed to stop')


class PrivateTransportTests(unittest.TestCase):
    def test_ambiguous_and_nonfinite_admin_readback_is_never_native_evidence(self):
        for body in [
            b'{"systemInfo":{"version":"26.7.4","version":"26.8.2"}}',
            b'{"enabled":true,"enabled":false}',
            b'[{"type":"otp","type":"password"}]',
            b'{"notBefore":NaN}', b'{"notBefore":Infinity}',
            b'{"notBefore":-Infinity}', b'{"notBefore":1e999}',
        ]:
            with self.subTest(body=body), owned_reply(body) as admin:
                with self.assertRaises(mfa.Refusal):
                    admin.call(server=True)
                self.assertEqual(admin.last_http_category, 'invalid_json')

    def test_conflicting_or_unsupported_transfer_framing_never_confirms_recovery_state(self):
        body = b'{"enabled":false}'
        chunked = ('%x\r\n' % len(body)).encode() + body + b'\r\n0\r\n\r\n'
        for content, headers in [
            (chunked, [('Transfer-Encoding', 'chunked'), ('Content-Length', str(len(body)))]),
            (body, [('Transfer-Encoding', 'identity'), ('Content-Length', str(len(body)))]),
            (body, [('Transfer-Encoding', 'gzip'), ('Content-Length', str(len(body)))]),
        ]:
            with self.subTest(headers=headers), owned_reply(content, headers) as admin:
                with self.assertRaises(mfa.Refusal):
                    admin.call('/users/owned-fixture')
                self.assertEqual(admin.last_http_category, 'response_framing')

    def test_valid_bounded_json_and_unambiguous_chunked_readback_remain_supported(self):
        body = b'{"enabled":false,"notBefore":123,"fraction":1.25}'
        expected = {'enabled': False, 'notBefore': 123, 'fraction': 1.25}
        with owned_reply(body) as admin:
            self.assertEqual(admin.call('/users/owned-fixture'), expected)
            self.assertEqual(admin.last_http_category, 'success')
        chunked = ('%x\r\n' % len(body)).encode() + body + b'\r\n0\r\n\r\n'
        with owned_reply(chunked, [('Transfer-Encoding', 'chunked')]) as admin:
            self.assertEqual(admin.call('/users/owned-fixture'), expected)
            self.assertEqual(admin.last_http_category, 'success')

    def test_duplicate_protected_config_fails_before_admin_or_native_plan(self):
        fixture = NativeApiFixture()
        value = json.dumps(fixture.config).replace('"profile": "platform"', '"profile": "platform", "profile": "platform"')
        state = mfa.Policy(fixture.config, fixture).inspect()
        with tempfile.TemporaryDirectory(dir=Path.home().resolve()) as temporary:
            config = Path(temporary) / 'config'
            config.write_text(value)
            config.chmod(0o600)
            output = io.StringIO()
            with patch.object(mfa, 'Admin') as admin, patch.object(mfa.Policy, 'inspect', return_value=state), redirect_stdout(output):
                status = mfa.main(['plan', '--config', str(config)], input_stream=io.BytesIO(b'a' * 24))
            self.assertEqual(status, 1)
            admin.assert_not_called()
            self.assertIs(json.loads(output.getvalue())['passed'], False)
            self.assertNotIn(str(config), output.getvalue())


if __name__ == '__main__':
    unittest.main()
