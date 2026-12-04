"""Owned offline gzip fixtures, not actual provider objects or native restores."""
import copy
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

import inspect_native_gzip as native
from ops_core import OpsError


class NativeGzipInspectionTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix='al-native-gzip-')
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.report_path = self.root / 'report.json'
        self.object_path = self.root / 'iam.object'
        self.plain = (b'--\n-- PostgreSQL database dump\n--\n\n'
                      b'-- Dumped from database version 17.11\n'
                      b'-- Dumped by pg_dump version 17.11\n\n'
                      b'CREATE TABLE owned_fixture (value text);\n'
                      b"INSERT INTO owned_fixture VALUES ('private-owned-fixture');\n"
                      b'\n--\n-- PostgreSQL database dump complete\n--\n')
        self.bind(gzip.compress(self.plain, mtime=0))

    def bind(self, data):
        self.object_path.write_bytes(data)
        self.object_path.chmod(0o600)
        self.report = {'contract': 'accesslobby.offhost-object-inspection.v1',
                       'passed': True, 'readOnly': True, 'mode': 'inspect', 'liveChanges': False, 'errors': [],
                       'roles': [{'role': 'iam', 'passed': True, 'inspectionComplete': True,
                                  'privateDownloadRetained': True, 'anonymousAccessDeniedObserved': True,
                                  'anonymousCurrentKeyAccessDeniedObserved': True, 'anonymousGetStatus': 403,
                                  'anonymousCurrentKeyGetStatus': 403, 'bytesRead': len(data), 'objectBytes': len(data),
                                  'downloadedObjectSha256': hashlib.sha256(data).hexdigest(),
                                  'captureChecksumProvenanceVerified': False}]}
        self.save()

    def save(self):
        self.report_path.write_text(json.dumps(self.report))
        self.report_path.chmod(0o600)

    def inspect(self, **limits):
        return native.inspect(str(self.report_path), 'iam', **limits)

    def test_full_gzip_crc_and_bound_hashes_without_plaintext_publication_or_recovery_claims(self):
        before = set(self.root.iterdir())
        result = self.inspect()
        self.assertTrue(result['passed'])
        self.assertTrue(result['gzipSingleMemberCrcAndTrailerVerified'])
        self.assertEqual(result['plaintextBytes'], len(self.plain))
        self.assertEqual(result['plaintextSha256'], hashlib.sha256(self.plain).hexdigest())
        self.assertEqual(result['payloadObservation'], 'postgresql_plain_dump_markers')
        self.assertEqual(result['databaseVersionObserved'], '17.11')
        self.assertEqual(result['dumpVersionObserved'], '17.11')
        for flag in ['plaintextPublished', 'producerAuthenticityEstablished', 'captureChecksumProvenanceVerified',
                     'encryptionVerified', 'universalPrivateAclVerified', 'correspondingStoresAtomic',
                     'sqlValidityVerified', 'sqlControlDirectivesParsed', 'singleTransactionPsqlQualified',
                     'databaseRestored', 'genuineLoginVerified', 'recoverabilityAccepted', 'productionReady', 'liveChanges']:
            self.assertIs(result[flag], False)
        self.assertTrue(result['readerSelectionRequired'])
        self.assertEqual(set(self.root.iterdir()), before)
        self.assertNotIn('private-owned-fixture', json.dumps(result))
        self.assertNotIn(str(self.root), json.dumps(result))

    def test_custom_signature_and_unknown_payload_do_not_select_a_reader(self):
        for payload, expected in [(b'PGDMP\x01\x10\x00owned-not-a-real-archive', 'postgresql_custom_signature'),
                                  (b'owned arbitrary bytes\x00\xff', 'unrecognized_payload')]:
            with self.subTest(expected=expected):
                self.bind(gzip.compress(payload, mtime=0))
                result = self.inspect()
                self.assertEqual(result['payloadObservation'], expected)
                self.assertTrue(result['readerSelectionRequired'])
                self.assertFalse(result['sqlValidityVerified'])

    def test_dump_like_comments_with_unsafe_sql_still_have_no_sql_safety_claim(self):
        self.bind(gzip.compress(self.plain.replace(b'CREATE TABLE', b'CREATE DATABASE injected;\n\\connect other\nCREATE TABLE')))
        result = self.inspect()
        self.assertTrue(result['nativePlainDumpMarkersObserved'])
        self.assertFalse(result['sqlControlDirectivesParsed'])
        self.assertFalse(result['singleTransactionPsqlQualified'])

    def test_marker_versions_remain_label_bound_and_require_both_distinct_labels(self):
        before = b'-- Dumped from database version 17.11\n-- Dumped by pg_dump version 17.11\n'
        for replacement, database, dump, markers in [
                (b'-- Dumped by pg_dump version 17.11\n-- Dumped from database version 17.10\n', '17.10', '17.11', True),
                (b'-- Dumped by pg_dump version 17.11\n-- Dumped by pg_dump version 17.10\n', None, None, False)]:
            with self.subTest(markers=markers):
                self.bind(gzip.compress(self.plain.replace(before, replacement)))
                result = self.inspect()
                self.assertEqual(result['nativePlainDumpMarkersObserved'], markers)
                self.assertEqual(result['databaseVersionObserved'], database)
                self.assertEqual(result['dumpVersionObserved'], dump)

    def test_bad_crc_bad_trailer_and_truncation_are_refused(self):
        original = self.object_path.read_bytes()
        crc = bytearray(original); crc[-8] ^= 1
        length = bytearray(original); length[-1] ^= 1
        for data in [bytes(crc), bytes(length), original[:-1], original[:-8], b'plain SQL is not gzip']:
            with self.subTest(size=len(data)):
                self.bind(data)
                with self.assertRaises(OpsError):
                    self.inspect()

    def test_extra_member_and_trailing_bytes_are_refused(self):
        original = self.object_path.read_bytes()
        for suffix in [gzip.compress(b'second member'), b'\x00', b'extra']:
            with self.subTest(suffix_size=len(suffix)):
                self.bind(original + suffix)
                with self.assertRaisesRegex(OpsError, 'single_gzip_member_required'):
                    self.inspect()

    def test_expansion_limit_is_enforced_during_actual_streaming_at_exact_boundary(self):
        payload = b'x' * (2 * 1024 * 1024 + 13)
        self.bind(gzip.compress(payload))
        result = self.inspect(max_plaintext_bytes=len(payload))
        self.assertEqual(result['plaintextBytes'], len(payload))
        with self.assertRaisesRegex(OpsError, 'native_payload_limit_exceeded'):
            self.inspect(max_plaintext_bytes=len(payload) - 1)
        with self.assertRaises(OpsError):
            self.inspect(max_compressed_bytes=self.object_path.stat().st_size - 1)

    def test_failed_or_unconfirmed_provider_inspection_cannot_supply_an_input(self):
        original = copy.deepcopy(self.report)
        for level, field, value in [('report', 'passed', False), ('report', 'mode', 'list'),
                                     ('row', 'privateDownloadRetained', False), ('row', 'anonymousGetStatus', 400),
                                     ('row', 'anonymousCurrentKeyGetStatus', 404),
                                     ('row', 'anonymousAccessDeniedObserved', False)]:
            with self.subTest(field=field, value=value):
                self.report = copy.deepcopy(original)
                (self.report if level == 'report' else self.report['roles'][0])[field] = value
                self.save()
                with self.assertRaises(OpsError):
                    self.inspect()

    def test_valid_gzip_substitution_cannot_replace_the_recorded_download(self):
        data = self.object_path.read_bytes()
        replacement = bytearray(data); replacement[4] ^= 1  # Valid gzip header mtime, same size.
        self.object_path.write_bytes(replacement)
        with self.assertRaisesRegex(OpsError, 'retained_object_digest_mismatch'):
            self.inspect()

    def test_same_bytes_replaced_path_during_read_is_refused(self):
        read = os.read
        replaced = False
        def replace_after_read(fd, count):
            nonlocal replaced
            value = read(fd, count)
            if value and not replaced:
                replaced = True
                other = self.root / 'replacement'
                other.write_bytes(self.object_path.read_bytes()); other.chmod(0o600)
                os.replace(other, self.object_path)
            return value
        with patch.object(native.os, 'read', side_effect=replace_after_read):
            with self.assertRaisesRegex(OpsError, 'protected_input_changed'):
                self.inspect()

    def test_duplicate_json_roles_and_unsafe_or_symlink_inputs_are_refused(self):
        self.report_path.write_text('{"contract":"one","contract":"two"}')
        with self.assertRaises(OpsError):
            self.inspect()
        self.save()
        self.report['roles'].append(copy.deepcopy(self.report['roles'][0])); self.save()
        with self.assertRaises(OpsError):
            self.inspect()
        self.bind(gzip.compress(self.plain))
        self.object_path.chmod(0o644)
        with self.assertRaisesRegex(OpsError, 'private_permissions_required'):
            self.inspect()
        self.object_path.chmod(0o600)
        other = self.root / 'other.object'
        self.object_path.rename(other); self.object_path.symlink_to(other)
        with self.assertRaises(OpsError):
            self.inspect()

    def test_cli_errors_never_export_input_paths_or_plaintext(self):
        for arguments in [[], ['--inspection-report', str(self.root / 'private-missing'), '--role', 'iam'],
                          ['--inspection-report', str(self.report_path), '--role', 'configuration']]:
            with self.subTest(arguments_count=len(arguments)):
                output = io.StringIO()
                with redirect_stdout(output):
                    status = native.main(arguments)
                result = json.loads(output.getvalue())
                self.assertEqual(status, 1)
                self.assertFalse(result['passed'])
                self.assertFalse(result['plaintextPublished'])
                self.assertNotIn(str(self.root), output.getvalue())
                self.assertNotIn('Traceback', output.getvalue())

    def test_actual_wall_deadline_covers_a_stalled_file_read(self):
        read = os.read
        def stalled_read(fd, count):
            time.sleep(2)
            return read(fd, count)
        started = time.monotonic()
        with patch.object(native.os, 'read', side_effect=stalled_read):
            with self.assertRaisesRegex(OpsError, 'operation_timed_out'):
                self.inspect(total_timeout_seconds=1)
        self.assertLess(time.monotonic() - started, 1.8)

    def test_actual_script_entrypoint_has_categorical_success_and_failure_output(self):
        for path, expected in [(self.report_path, 0), (self.root / 'private-missing', 1)]:
            with self.subTest(expected_status=expected):
                result = subprocess.run([sys.executable, '-E', '-s', '-B', str(Path(native.__file__).resolve()),
                                         '--inspection-report', str(path), '--role', 'iam'],
                                        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                        timeout=5, check=False)
                self.assertEqual(result.returncode, expected)
                report = json.loads(result.stdout)
                self.assertEqual(report['passed'], expected == 0)
                self.assertEqual(result.stderr, b'')
                self.assertNotIn(str(self.root).encode(), result.stdout)


if __name__ == '__main__':
    unittest.main()
