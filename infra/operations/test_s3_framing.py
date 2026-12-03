"""Actual HTTP parser/retention wire fixtures; no provider, sockets or deletion."""
from collections import deque
import datetime as dt
import hashlib
from http.client import HTTPResponse
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from ops_core import OpsError
from s3_store import S3Store


class WireSocket:
    def __init__(self, reply):
        self.reply = reply

    def makefile(self, *_args):
        return io.BytesIO(self.reply)


class OfflineHTTPS:
    replies = None
    requests = None

    def __init__(self, *_args, **_kwargs):
        self.sock = WireSocket(self.replies.popleft())

    def request(self, method, path, **_kwargs):
        self.requests.append((method, path))

    def getresponse(self):
        response = HTTPResponse(self.sock)
        response.begin()
        return response

    def close(self):
        pass


def reply(body, extra=0, *, declared=True, status=200):
    header = b'Content-Length: ' + str(len(body) + extra).encode() + b'\r\n' if declared else b''
    return b'HTTP/1.1 ' + str(status).encode() + b' OK\r\n' + header + b'Connection: close\r\n\r\n' + body


def framed_reply(body, headers, *, chunked=False):
    wire = hex(len(body))[2:].encode() + b'\r\n' + body + b'\r\n0\r\n\r\n' if chunked else body
    return b'HTTP/1.1 200 OK\r\n' + b''.join(name + b': ' + value + b'\r\n' for name, value in headers) + b'Connection: close\r\n\r\n' + wire


class StorageFramingTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='al-storage-framing-')
        self.addCleanup(temporary.cleanup)
        credentials = Path(temporary.name) / 'credentials.json'
        credentials.write_text(json.dumps({'access_key': 'owned-fixture', 'secret_key': 'owned-fixture'}))
        credentials.chmod(0o600)
        self.store = S3Store({'endpoint': 'https://storage.example.invalid', 'bucket': 'owned-backups',
                              'region': 'owned', 'prefix': 'approved', 'credentials_file': str(credentials),
                              'retention_days': 30, 'minimum_copies': 2})
        OfflineHTTPS.replies, OfflineHTTPS.requests = deque(), []
        connection = patch('s3_store.http.client.HTTPSConnection', OfflineHTTPS)
        connection.start()
        self.addCleanup(connection.stop)

    def test_complete_xml_prefix_cannot_hide_a_truncated_http_body(self):
        OfflineHTTPS.replies.append(reply(b'<ListBucketResult/>', 100))
        with self.assertRaisesRegex(OpsError, '^storage_response_truncated$'):
            self.store._request('GET')

    def test_complete_and_close_delimited_bodies_retain_full_hash_and_size(self):
        body = b'owned complete ciphertext'
        for declared in (True, False):
            with self.subTest(declared=declared):
                OfflineHTTPS.replies.append(reply(body, declared=declared))
                observed = self.store._request('GET')
                self.assertEqual(observed, (body, hashlib.sha256(body).hexdigest(), len(body)))

    def test_failed_or_oversized_replies_still_refuse_before_success(self):
        for response, code in [(reply(b'private fixture error', 100, status=404), 'storage_request_failed'),
                               (reply(b'abcd'), 'storage_response_limit_exceeded'),
                               (reply(b'abcd', declared=False), 'storage_response_limit_exceeded')]:
            with self.subTest(code=code):
                OfflineHTTPS.replies.append(response)
                with self.assertRaisesRegex(OpsError, '^' + code + '$'):
                    self.store._request('GET', response_limit=3)

    def test_empty_successful_delete_retains_its_expected_semantics(self):
        OfflineHTTPS.replies.append(reply(b'', status=204))
        self.assertEqual(self.store._request('DELETE', 'approved/owned-fixture'),
                         (b'', hashlib.sha256(b'').hexdigest(), 0))

    def test_ambiguous_or_encoded_wire_headers_refuse_before_sink_or_xml(self):
        body = b'<ListBucketResult/>'
        cases = [([(b'Transfer-Encoding', b'chunked'), (b'Content-Length', str(len(body)).encode())], True),
                 ([(b'Transfer-Encoding', b'chunked'), (b'Transfer-Encoding', b'chunked')], True),
                 ([(b'Transfer-Encoding', b'identity')], False),
                 ([(b'Content-Encoding', b'gzip'), (b'Content-Length', str(len(body)).encode())], False),
                 ([(b'Content-Encoding', b'identity'), (b'Content-Encoding', b'gzip')], False)]
        for headers, chunked in cases:
            with self.subTest(headers=headers):
                OfflineHTTPS.replies.append(framed_reply(body, headers, chunked=chunked))
                sink = io.BytesIO()
                with self.assertRaises(OpsError): self.store._request('GET', sink=sink)
                self.assertEqual(sink.getvalue(), b'', 'Untrusted framing must not publish ciphertext or metadata bytes')

    def test_valid_chunked_and_explicit_identity_bodies_retain_hash_and_size(self):
        body = b'owned complete ciphertext'
        cases = [([(b'Transfer-Encoding', b'chunked')], True),
                 ([(b'Content-Encoding', b'identity'), (b'Content-Length', str(len(body)).encode())], False)]
        for headers, chunked in cases:
            with self.subTest(headers=headers):
                OfflineHTTPS.replies.append(framed_reply(body, headers, chunked=chunked))
                self.assertEqual(self.store._request('GET'), (body, hashlib.sha256(body).hexdigest(), len(body)))

    def retention_replies(self, *, listing_extra=0, acl_extra=0):
        prefix, body = 'approved/fixture/identity/', b'owned ciphertext'
        digest = hashlib.sha256(body).hexdigest()
        keys = [prefix + date + '-' + str(index) * 32 + '-' + digest + '.cms'
                for index, date in enumerate(('20260101T000000Z', '20261128T000000Z', '20261129T000000Z'))]
        listing = ('<ListBucketResult><Prefix>' + prefix + '</Prefix><IsTruncated>false</IsTruncated>' +
                   ''.join('<Contents><Key>' + key + '</Key></Contents>' for key in keys) + '</ListBucketResult>').encode()
        acl = (b'<AccessControlPolicy><Owner><ID>owner</ID></Owner><AccessControlList><Grant>'
               b'<Grantee><ID>owner</ID></Grantee><Permission>FULL_CONTROL</Permission></Grant>'
               b'</AccessControlList></AccessControlPolicy>')
        OfflineHTTPS.replies.extend([reply(listing, listing_extra), reply(acl, acl_extra), reply(body),
                                     reply(acl), reply(body), reply(b'', status=204)])
        return prefix

    def test_truncated_listing_preserves_every_older_backup_before_delete(self):
        prefix = self.retention_replies(listing_extra=100)
        with self.assertRaisesRegex(OpsError, '^storage_response_truncated$'):
            self.store.prune(prefix, dt.datetime(2026, 12, 1, tzinfo=dt.timezone.utc))
        self.assertFalse(any(method == 'DELETE' for method, _ in OfflineHTTPS.requests))

    def test_truncated_retained_copy_acl_preserves_every_older_backup(self):
        prefix = self.retention_replies(acl_extra=100)
        with self.assertRaisesRegex(OpsError, '^storage_response_truncated$'):
            self.store.prune(prefix, dt.datetime(2026, 12, 1, tzinfo=dt.timezone.utc))
        self.assertFalse(any(method == 'DELETE' for method, _ in OfflineHTTPS.requests))

    def test_ambiguous_listing_or_retained_acl_preserves_every_older_backup(self):
        for index in (0, 1):
            with self.subTest(stage='listing' if index == 0 else 'retained ACL'):
                OfflineHTTPS.replies.clear(); OfflineHTTPS.requests.clear()
                prefix = self.retention_replies()
                replies = list(OfflineHTTPS.replies)
                body = replies[index].split(b'\r\n\r\n', 1)[1]
                replies[index] = framed_reply(body, [(b'Transfer-Encoding', b'chunked'),
                                                     (b'Content-Length', str(len(body)).encode())], chunked=True)
                OfflineHTTPS.replies = deque(replies)
                with self.assertRaisesRegex(OpsError, '^ambiguous_storage_headers$'):
                    self.store.prune(prefix, dt.datetime(2026, 12, 1, tzinfo=dt.timezone.utc))
                self.assertFalse(any(method == 'DELETE' for method, _ in OfflineHTTPS.requests))

    def test_complete_transport_listing_acl_and_ciphertext_keep_scoped_retention_usable(self):
        prefix = self.retention_replies()
        self.assertEqual(self.store.prune(prefix, dt.datetime(2026, 12, 1, tzinfo=dt.timezone.utc)), 1)
        self.assertEqual(sum(method == 'DELETE' for method, _ in OfflineHTTPS.requests), 1)


if __name__ == '__main__':
    unittest.main()
