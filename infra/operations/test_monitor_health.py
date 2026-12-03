"""Offline HTTP framing regressions; no sockets, provider access or live probes."""
from collections import deque
from http.client import HTTPResponse
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import monitor
from ops_core import CONTRACT, OpsError, read_json


class WireSocket:
    def __init__(self, reply):
        self.reply = reply

    def makefile(self, *_args):
        return io.BytesIO(self.reply)

    def getpeercert(self):
        return {'notAfter': 'Dec 30 12:00:00 2027 GMT'}


class OfflineHTTPS:
    replies = None
    requests = None

    def __init__(self, *_args, **_kwargs):
        self.sock = WireSocket(self.replies.popleft())

    def connect(self):
        pass

    def request(self, method, path, **_kwargs):
        self.requests.append((method, path))

    def getresponse(self):
        response = HTTPResponse(self.sock)
        response.begin()
        return response

    def close(self):
        pass


def response(body, length=None):
    headers = b'' if length is None else b'Content-Length: ' + str(length).encode() + b'\r\n'
    return b'HTTP/1.1 200 OK\r\n' + headers + b'Connection: close\r\n\r\n' + body


class MonitorHealthFramingTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='al-monitor-framing-')
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.root.chmod(0o700)
        OfflineHTTPS.replies, OfflineHTTPS.requests = deque(), []
        connection = patch.object(monitor.http.client, 'HTTPSConnection', OfflineHTTPS)
        connection.start()
        self.addCleanup(connection.stop)

    def test_valid_json_with_an_incomplete_declared_body_never_passes(self):
        body = b'{"status":"ok"}'
        OfflineHTTPS.replies.append(response(body, len(body) + 100))
        with self.assertRaisesRegex(OpsError, '^health_response_truncated$'):
            monitor.probe_https('https://fixture.invalid', '/health/live', expected_json={'status': 'ok'})

    def test_oversized_declared_body_is_refused_even_if_short_valid_json_arrives(self):
        OfflineHTTPS.replies.append(response(b'{"status":"ok"}', 65537))
        with self.assertRaisesRegex(OpsError, '^health_response_limit_exceeded$'):
            monitor.probe_https('https://fixture.invalid', '/health/live', expected_json={'status': 'ok'})

    def test_malformed_or_duplicate_lengths_are_not_healthy(self):
        for header in [b'Content-Length: -1\r\n', b'Content-Length: private\r\n',
                       b'Content-Length: 15\r\nContent-Length: 500\r\n']:
            with self.subTest(header=header):
                OfflineHTTPS.replies.append(b'HTTP/1.1 200 OK\r\n' + header + b'\r\n{"status":"ok"}')
                with self.assertRaisesRegex(OpsError, '^health_response_framing_invalid$'):
                    monitor.probe_https('https://fixture.invalid', '/health/live', expected_json={'status': 'ok'})

    def test_chunked_body_with_content_length_is_ambiguous_even_when_both_sizes_match(self):
        body = b'{"status":"ok"}'
        OfflineHTTPS.replies.append(b'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Length: ' +
                                    str(len(body)).encode() + b'\r\n\r\n' +
                                    format(len(body), 'x').encode() + b'\r\n' + body + b'\r\n0\r\n\r\n')
        with self.assertRaisesRegex(OpsError, '^health_response_framing_invalid$'):
            monitor.probe_https('https://fixture.invalid', '/health/live', expected_json={'status': 'ok'})

    def test_conflicting_json_and_nonfinite_values_cannot_be_reported_healthy(self):
        for body in [b'{"status":"failed","status":"ok"}',
                     b'{"status":"ok","observed":NaN}', b'{"status":"ok","observed":1e400}']:
            with self.subTest(body=body):
                OfflineHTTPS.replies.append(response(body, len(body)))
                with self.assertRaisesRegex(OpsError, '^https_probe_failed$'):
                    monitor.probe_https('https://fixture.invalid', '/health/live', expected_json={'status': 'ok'})

    def test_complete_chunked_response_remains_usable(self):
        body = b'{"status":"ok"}'
        OfflineHTTPS.replies.append(b'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n' +
                                    format(len(body), 'x').encode() + b'\r\n' + body + b'\r\n0\r\n\r\n')
        self.assertEqual(monitor.probe_https('https://fixture.invalid', '/health/live', expected_json={'status': 'ok'}),
                         {'certificateExpiresAt': '2027-12-30T12:00:00Z'})

    def test_unsupported_or_repeated_transfer_codings_do_not_establish_health(self):
        for header in [b'Transfer-Encoding: gzip\r\n',
                       b'Transfer-Encoding: chunked\r\nTransfer-Encoding: gzip\r\n']:
            with self.subTest(header=header):
                OfflineHTTPS.replies.append(b'HTTP/1.1 200 OK\r\n' + header + b'\r\n{"status":"ok"}')
                with self.assertRaisesRegex(OpsError, '^health_response_framing_invalid$'):
                    monitor.probe_https('https://fixture.invalid', '/health/live', expected_json={'status': 'ok'})

    def test_complete_declared_and_close_delimited_responses_remain_usable(self):
        body = b'{"status":"ok"}'
        for length in (len(body), None):
            with self.subTest(length=length):
                OfflineHTTPS.replies.append(response(body, length))
                observed = monitor.probe_https('https://fixture.invalid', '/health/live', expected_json={'status': 'ok'})
                self.assertEqual(observed, {'certificateExpiresAt': '2027-12-30T12:00:00Z'})

    def test_truncated_probe_fails_the_monitor_cycle_and_retains_private_failure(self):
        origin, source = 'https://fixture.invalid', 'a' * 40
        issuer = origin + '/realms/accesslobby-first-party'
        bodies = [json.dumps(value).encode() for value in
                  [{'status': 'ok', 'version': source}, {'status': 'ready', 'version': source}, {}, {'issuer': issuer}]]
        for index, body in enumerate(bodies):
            OfflineHTTPS.replies.append(response(body, len(body) + (100 if index == 0 else 0)))
        config = {'contract': CONTRACT, 'environment': 'fixture', 'source': source, 'state_dir': str(self.root),
                  'smtp': {'enabled': False}, 'monitor': {'api_origin': origin, 'web_origin': origin,
                  'iam_origin': origin, 'issuer': issuer, 'expected_source': source, 'certificate_warning_days': 14}}
        result = monitor.execute(config, external=True)
        self.assertEqual(result['status'], 'fail')
        self.assertEqual(result['failures'], [{'check': 'api-live', 'error': 'health_response_truncated'}])
        self.assertEqual(result['alertDelivery'], 'local-outbox-only')
        self.assertEqual(read_json(self.root / 'external-monitor-latest.json')['status'], 'fail')
        outbox = list((self.root / 'outbox').glob('*.json'))
        self.assertEqual(len(outbox), 1)
        self.assertEqual(outbox[0].stat().st_mode & 0o777, 0o600)
        self.assertEqual(read_json(outbox[0])['delivery'], 'pending')
        self.assertEqual(len(OfflineHTTPS.requests), 4)


if __name__ == '__main__':
    unittest.main()
