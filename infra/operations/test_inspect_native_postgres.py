"""Local custody/process controls using an explicitly synthetic owned ELF.

The ELF's controlled TOC text is not a PostgreSQL parser or native archive proof.
Required real 17.12 pg_dump/pg_restore qualification belongs to the separate CI
driver; these tests never substitute a PGDMP marker for that native proof.
"""
import copy
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

import inspect_native_gzip as gzip_inspection
import inspect_native_postgres as native
from ops_core import OpsError

TOC = (b';\n; Archive created at owned-fixture\n;     dbname: PRIVATE_NAME_CANARY\n'
       b';     TOC Entries: 5\n;     Compression: gzip\n;     Dump Version: 1.16-0\n'
       b';     Format: CUSTOM\n;     Integer: 4 bytes\n;     Offset: 8 bytes\n'
       b';     Dumped from database version: 17.12\n;     Dumped by pg_dump version: 17.12\n'
       b';\n;\n; Selected TOC Entries:\n;\n'
       b'1; 2615 100 SCHEMA - PRIVATE_SCHEMA_CANARY PRIVATE_OWNER_CANARY\n'
       b'2; 1259 101 TABLE PRIVATE_SCHEMA_CANARY PRIVATE_TABLE_CANARY PRIVATE_OWNER_CANARY\n')


class NativePostgresInspectionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.binary_directory = tempfile.TemporaryDirectory(prefix='al-owned-elf-', dir=Path.home())
        root = Path(cls.binary_directory.name)
        code = ('#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\n#include <unistd.h>\n'
                'int main(int argc,char **argv){\n'
                'if(getenv("LD_PRELOAD") || getenv("PGHOST"))return 19;\n'
                'if(argc==2 && !strcmp(argv[1],"--version")){puts("pg_restore (PostgreSQL) 17.12");return 0;}\n'
                'if(argc!=3 || strcmp(argv[1],"--list"))return 20;\n'
                'FILE *f=fopen(argv[2],"rb");unsigned char b[32];if(!f || fread(b,1,32,f)!=32)return 21;\n'
                'if(memcmp(b,"PGDMP",5))return 22;\n'
                'if(b[5]==\'F\')return 23;\n'
                'if(b[5]==\'S\'){sleep(30);return 24;}\n'
                'if(b[5]==\'C\'){volatile unsigned long n=0;for(;;)n++;}\n'
                'if(b[5]==\'M\'){void *p=malloc(512UL*1024*1024);if(!p)return 25;memset(p,1,512UL*1024*1024);return 26;}\n'
                'if(b[5]==\'O\'){for(int i=0;i<100000;i++)puts("PRIVATE_OUTPUT_CANARY");return 0;}\n'
                'fwrite(' + json.dumps(TOC.decode()) + ',1,' + str(len(TOC)) + ',stdout);return 0;}\n')
        source = root / 'reader.c'
        source.write_text(code)
        cls.reader = root / 'pg_restore'
        built = subprocess.run(['gcc', '-O0', str(source), '-o', str(cls.reader)],
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30, check=False)
        if built.returncode:
            raise RuntimeError('Owned ELF compilation prerequisite unavailable')
        cls.reader.chmod(0o700)
        cls.reader_digest = hashlib.sha256(cls.reader.read_bytes()).hexdigest()

    @classmethod
    def tearDownClass(cls):
        cls.binary_directory.cleanup()

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix='al-pg-toc-', dir='/dev/shm')
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.work = self.root / 'work'; self.work.mkdir(mode=0o700)
        self.inspection = self.root / 'inspection.json'
        self.gzip_report = self.root / 'gzip.json'
        self.config = self.root / 'reader.json'
        self.reader_config = {'contract': native.READER_CONTRACT, 'pg_restore': str(self.reader),
                              'sha256': self.reader_digest, 'version': '17.12'}
        self.write(self.config, self.reader_config)
        self.bind(b'PGDMPG' + b'\0' * 64)

    def write(self, path, value):
        path.write_text(json.dumps(value)); path.chmod(0o600)

    def bind(self, payload):
        self.object = self.root / 'iam.object'
        data = gzip.compress(payload, mtime=0)
        self.object.write_bytes(data); self.object.chmod(0o600)
        self.report = {'contract': 'accesslobby.offhost-object-inspection.v1', 'passed': True,
            'readOnly': True, 'mode': 'inspect', 'liveChanges': False, 'errors': [],
            'roles': [{'role': 'iam', 'passed': True, 'inspectionComplete': True,
                'privateDownloadRetained': True, 'anonymousAccessDeniedObserved': True,
                'anonymousCurrentKeyAccessDeniedObserved': True, 'anonymousGetStatus': 403,
                'anonymousCurrentKeyGetStatus': 403, 'bytesRead': len(data), 'objectBytes': len(data),
                'downloadedObjectSha256': hashlib.sha256(data).hexdigest(),
                'captureChecksumProvenanceVerified': False}]}
        self.write(self.inspection, self.report)
        self.prior = gzip_inspection.inspect(str(self.inspection), 'iam')
        self.write(self.gzip_report, self.prior)

    def inspect(self, **kwargs):
        return native.inspect(str(self.inspection), str(self.gzip_report), 'iam', str(self.config), str(self.work), **kwargs)

    def test_owned_elf_fd_pin_process_and_private_toc_projection_not_native_archive_proof(self):
        before = set(self.work.iterdir())
        with patch.dict(os.environ, {'LD_PRELOAD': 'PRIVATE_ENV_CANARY', 'PGHOST': 'PRIVATE_HOST_CANARY'}):
            result = self.inspect()
        self.assertTrue(result['passed'])
        self.assertTrue(result['sealedReaderBytesExecuted'])
        self.assertTrue(result['nativeTocParsed'])
        self.assertEqual(result['reportedTocEntryCount'], 5)
        self.assertEqual(result['defaultSelectedTocEntryCount'], 2)
        self.assertEqual(result['tocClassPrefixesObserved'], {'SCHEMA': 1, 'TABLE': 1})
        self.assertEqual(result['tocSha256'], hashlib.sha256(TOC).hexdigest())
        for key in ['archiveDataBlocksValidated', 'sqlValidityVerified', 'databaseConnectionAttempted',
                    'databaseRestored', 'readerProvenanceIndependentlyVerified', 'producerAuthenticityEstablished',
                    'captureChecksumProvenanceVerified', 'encryptionVerified', 'recoverabilityAccepted',
                    'genuineLoginVerified', 'productionReady', 'liveChanges', 'plaintextPublished']:
            self.assertIs(result[key], False)
        for value in ['PRIVATE_', str(self.root), str(self.reader), 'SELECT', 'CREATE TABLE']:
            self.assertNotIn(value, json.dumps(result))
        self.assertEqual(before, set(self.work.iterdir()))

    def test_privacy_refusal_and_failed_or_contradictory_gzip_report_precede_execution(self):
        for field, value in [('anonymousGetStatus', 400), ('anonymousCurrentKeyGetStatus', 404),
                             ('privateDownloadRetained', False)]:
            with self.subTest(field=field):
                altered = copy.deepcopy(self.report); altered['roles'][0][field] = value
                self.write(self.inspection, altered)
                with patch.object(native, 'run_reader') as reader, self.assertRaises(OpsError): self.inspect()
                reader.assert_not_called()
        self.write(self.inspection, self.report)
        for field, value in [('passed', False), ('producerAuthenticityEstablished', True),
                             ('databaseRestored', True), ('plaintextSha256', '0' * 64), ('role', 'identity')]:
            with self.subTest(field=field):
                altered = copy.deepcopy(self.prior); altered[field] = value; self.write(self.gzip_report, altered)
                with self.assertRaises(OpsError): self.inspect()
        self.write(self.gzip_report, self.prior)

    def test_unknown_reader_bytes_scripts_wrong_profile_and_wrong_version_are_refused(self):
        for field, value in [('sha256', '0' * 64), ('sha256', ''), ('version', '18.1')]:
            altered = {**self.reader_config, field: value}; self.write(self.config, altered)
            with self.assertRaises(OpsError): self.inspect()
        script = self.root / 'script'
        script.write_text('#!/bin/sh\necho unsafe\n'); script.chmod(0o700)
        self.write(self.config, {**self.reader_config, 'pg_restore': str(script), 'sha256': hashlib.sha256(script.read_bytes()).hexdigest()})
        with self.assertRaisesRegex(OpsError, 'native_elf_reader_required'): self.inspect()
        self.write(self.config, self.reader_config)
        run = native.run_reader
        def wrong_version(fd, arguments, archive_fd=None, **options):
            return b'pg_restore (PostgreSQL) 18.1\n' if arguments == ['--version'] else run(fd, arguments, archive_fd, **options)
        with patch.object(native, 'run_reader', side_effect=wrong_version):
            with self.assertRaisesRegex(OpsError, 'matching_native_reader_version_required'): self.inspect()

    def test_elf_growth_is_rejected_before_oversized_bytes_are_written(self):
        copied = self.root / 'owned-reader'
        copied.write_bytes(self.reader.read_bytes()); copied.chmod(0o700)
        item = native.ProtectedInput(copied, 64 * 1024 ** 2, executable=True)
        self.addCleanup(item.close)
        with copied.open('ab') as stream: stream.write(b'x' * native.BLOCK)
        with patch.object(native.os, 'write', wraps=os.write) as written:
            with self.assertRaisesRegex(OpsError, 'native_reader_changed_or_too_large'):
                native.sealed_reader(item, self.reader_digest)
        written.assert_not_called()

    def test_full_gzip_crc_members_plaintext_limits_and_pg_dump_marker_only_are_refused(self):
        original = self.object.read_bytes()
        for data in [original[:-1], original + gzip.compress(b'second'), original + b'trailing',
                     original[:-8] + bytes([original[-8] ^ 1]) + original[-7:]]:
            with self.subTest(size=len(data)):
                self.object.write_bytes(data)
                with self.assertRaises(OpsError): self.inspect()
        self.bind(b'PGDMPG' + b'\0' * 64)
        with self.assertRaises(OpsError): self.inspect(max_plaintext_bytes=69)
        self.bind(b'PGDMP\x01\x10\x00')
        with self.assertRaises(OpsError): self.inspect()
        self.bind(b'PGDMPF' + b'\0' * 64)
        with self.assertRaisesRegex(OpsError, 'native_reader_refused_archive'): self.inspect()

    def test_changed_report_or_object_during_list_and_unsafe_inputs_are_refused(self):
        run = native.run_reader
        for target in (self.gzip_report, self.object):
            with self.subTest(target_kind=target.suffix):
                self.bind(b'PGDMPG' + b'\0' * 64)
                def changed(fd, arguments, archive_fd=None, **options):
                    result = run(fd, arguments, archive_fd, **options)
                    if arguments[0] == '--list':
                        replacement = self.root / 'replacement'; replacement.write_bytes(target.read_bytes()); replacement.chmod(0o600); os.replace(replacement, target)
                    return result
                with patch.object(native, 'run_reader', side_effect=changed):
                    with self.assertRaisesRegex(OpsError, 'protected_native_input_changed'): self.inspect()
        self.bind(b'PGDMPG' + b'\0' * 64)
        self.gzip_report.chmod(0o644)
        with self.assertRaises(OpsError): self.inspect()
        self.gzip_report.chmod(0o600)
        self.config.rename(self.root / 'real-reader.json'); self.config.symlink_to(self.root / 'real-reader.json')
        with self.assertRaises(OpsError): self.inspect()

    def test_malformed_duplicate_oversized_or_wrong_version_toc_is_refused_without_names(self):
        for raw in [TOC.replace(b'CUSTOM', b'TAR'), TOC.replace(b'17.12', b'18.1'),
                    TOC.replace(b';     TOC Entries: 5', b';     TOC Entries: 5\n;     TOC Entries: 5'),
                    TOC + b'1; 0 0 TABLE PRIVATE_DUPLICATE\n', TOC + b'X' * 65537,
                    TOC.replace(b'TOC Entries: 5', b'TOC Entries: 9999999999')]:
            with self.assertRaises(OpsError): native.toc_summary(raw, 100000)
        with self.assertRaises(OpsError): native.toc_summary(TOC, 1)

    def test_archives_from_the_previous_patch_release_stay_inspectable(self):
        summary = native.toc_summary(TOC.replace(b'17.12', b'17.11'), 100000)
        self.assertEqual((summary['databaseVersionObserved'], summary['dumpVersionObserved']), ('17.11', '17.11'))
        with self.assertRaisesRegex(OpsError, 'matching_native_postgres_version_required'):
            native.toc_summary(TOC.replace(b'17.12', b'17.10'), 100000)

    def test_actual_output_memory_cpu_and_wall_limits_terminate_owned_child_and_leave_no_plain_file(self):
        cases = [('O', {'max_toc_bytes': 1024}, 'native_toc_output_limit_exceeded'),
                 ('M', {'reader_memory_bytes': 64 * 1024 ** 2}, 'native_reader_refused_archive'),
                 ('C', {'reader_cpu_seconds': 1, 'total_timeout_seconds': 4}, 'native_reader_refused_archive'),
                 ('S', {'total_timeout_seconds': 1}, 'operation_timed_out')]
        for marker, limits, expected in cases:
            with self.subTest(mode=marker):
                self.bind(b'PGDMP' + marker.encode() + b'\0' * 64)
                pids, launch = [], native.subprocess.Popen
                def spawned(*args, **kwargs):
                    child = launch(*args, **kwargs); pids.append(child.pid); return child
                started = time.monotonic()
                with patch.object(native.subprocess, 'Popen', side_effect=spawned):
                    with self.assertRaisesRegex(OpsError, expected): self.inspect(**limits)
                self.assertLess(time.monotonic() - started, 5)
                self.assertEqual(list(self.work.iterdir()), [])
                for pid in pids:
                    with self.assertRaises(ProcessLookupError): os.kill(pid, 0)

    def test_cli_never_exports_input_paths_reader_stdout_or_errors(self):
        for args in [[], ['--inspection-report', str(self.inspection), '--gzip-report', str(self.gzip_report),
                          '--role', 'iam', '--reader-config', str(self.config), '--work-dir', str(self.work)]]:
            output = io.StringIO()
            with redirect_stdout(output): status = native.main(args)
            result = json.loads(output.getvalue())
            self.assertEqual(status, 0 if args else 1)
            for value in [str(self.root), str(self.reader), 'PRIVATE_', 'Traceback']:
                self.assertNotIn(value, output.getvalue())
            self.assertFalse(result['productionReady'])

    def test_process_setup_failure_reaps_the_actual_owned_child(self):
        pids, launch = [], native.subprocess.Popen
        def spawned(*args, **kwargs):
            child = launch(*args, **kwargs); pids.append(child.pid); return child
        with patch.object(native.subprocess, 'Popen', side_effect=spawned):
            with patch.object(native.selectors, 'DefaultSelector', side_effect=OSError('PRIVATE_SETUP_CANARY')):
                with self.assertRaises(OSError): self.inspect()
        self.assertTrue(pids)
        for pid in pids:
            with self.assertRaises(ProcessLookupError): os.kill(pid, 0)
        self.assertEqual(list(self.work.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
