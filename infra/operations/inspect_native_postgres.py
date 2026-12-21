#!/usr/bin/env python3
"""Offline, bounded pg_restore 17 --list inventory of one retained gzip.

The operator supplies an independently trusted reader pin. Matching that pin is
not producer provenance. Listing a TOC does not validate table data, execute SQL,
connect to a database, restore anything or establish recoverability.
"""
from __future__ import annotations

import argparse
import contextlib
import fcntl
import hashlib
import hmac
import json
import math
import os
from pathlib import Path
import re
import resource
import selectors
import signal
import stat
import subprocess
import tempfile
import time
import zlib

import inspect_native_gzip as gzip_inspection
from ops_core import OpsError, absolute_timeout, exact, integer, secure_path, timestamp, tmpfs_required

CONTRACT = 'accesslobby.native-postgres-toc-inspection.v1'
READER_CONTRACT = 'accesslobby.native-postgres-reader.v1'
# The reader is the pinned release. It also reads archives taken by the release
# before it, so backups retained across a patch upgrade stay inspectable.
VERSION = '17.12'
ARCHIVE_VERSIONS = (VERSION, '17.11')
BLOCK = 65536
MAXIMUM = 20 * 1024 ** 3
# Linux UAPI values: some Python builds omit the names despite supporting
# memfd_create. Read back the exact seals; unsupported kernels fail closed.
ADD_SEALS = getattr(fcntl, 'F_ADD_SEALS', 1033)
GET_SEALS = getattr(fcntl, 'F_GET_SEALS', 1034)
READER_SEALS = (getattr(fcntl, 'F_SEAL_WRITE', 8) | getattr(fcntl, 'F_SEAL_GROW', 4)
                | getattr(fcntl, 'F_SEAL_SHRINK', 2) | getattr(fcntl, 'F_SEAL_SEAL', 1))
GZIP_FALSE = frozenset({'plaintextPublished', 'producerAuthenticityEstablished',
    'captureChecksumProvenanceVerified', 'encryptionVerified', 'universalPrivateAclVerified',
    'correspondingStoresAtomic', 'databaseRestored', 'genuineLoginVerified',
    'recoverabilityAccepted', 'productionReady', 'liveChanges', 'sqlValidityVerified',
    'sqlControlDirectivesParsed', 'singleTransactionPsqlQualified'})
GZIP_KEYS = {'contract', 'passed', 'role', 'completedAt', 'scope', 'retainedObjectDigestMatched',
    'gzipSingleMemberCrcAndTrailerVerified', 'compressedBytes', 'plaintextBytes',
    'compressedSha256', 'plaintextSha256', 'payloadObservation', 'nativePlainDumpMarkersObserved',
    'databaseVersionObserved', 'dumpVersionObserved', 'readerSelectionRequired', *GZIP_FALSE}
CLASSES = ('DATABASE PROPERTIES', 'MATERIALIZED VIEW DATA', 'PUBLICATION TABLES IN SCHEMA',
    'FOREIGN DATA WRAPPER', 'SEQUENCE OWNED BY', 'MATERIALIZED VIEW', 'PUBLICATION TABLE',
    'FOREIGN TABLE', 'FOREIGN SERVER', 'USER MAPPING', 'FK CONSTRAINT', 'INDEX ATTACH',
    'TABLE DATA', 'SEQUENCE SET', 'BLOB COMMENTS', 'ROW SECURITY', 'SHELL TYPE',
    'DATABASE', 'ENCODING', 'STDSTRINGS', 'SEARCHPATH', 'SCHEMA', 'EXTENSION', 'COMMENT',
    'TABLE', 'SEQUENCE', 'CONSTRAINT', 'INDEX', 'TRIGGER', 'RULE', 'FUNCTION', 'PROCEDURE',
    'AGGREGATE', 'TYPE', 'DOMAIN', 'VIEW', 'POLICY', 'PUBLICATION', 'SUBSCRIPTION',
    'BLOBS', 'BLOB', 'ACL')


def identity(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid,
            info.st_nlink, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


class ProtectedInput:
    def __init__(self, path, limit, *, executable=False):
        self.private = not executable
        self.path = secure_path(path, private=not executable)
        self.fd = os.open(self.path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            self.before = os.fstat(self.fd)
            if (not stat.S_ISREG(self.before.st_mode) or self.before.st_nlink != 1
                    or not 0 < self.before.st_size <= limit
                    or self.before.st_mode & 0o6022
                    or (executable and (not self.before.st_mode & 0o111 or not os.access(self.path, os.X_OK)))):
                raise OpsError('protected_native_input_required')
            self.check()
        except BaseException:
            os.close(self.fd)
            raise

    def check(self):
        secure_path(self.path, private=self.private)
        if identity(self.before) != identity(os.fstat(self.fd)) or identity(self.before) != identity(self.path.lstat()):
            raise OpsError('protected_native_input_changed')

    def bytes(self, maximum):
        os.lseek(self.fd, 0, os.SEEK_SET)
        value = bytearray()
        while block := os.read(self.fd, min(BLOCK, maximum - len(value) + 1)):
            value.extend(block)
            if len(value) > maximum:
                raise OpsError('protected_native_input_limit')
        self.check()
        return bytes(value)

    def close(self):
        os.close(self.fd)


def protected_json(item, maximum):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise OpsError('ambiguous_native_json')
            result[key] = value
        return result
    def invalid(_):
        raise OpsError('invalid_native_json')
    def finite(raw):
        value = float(raw)
        if not math.isfinite(value):
            invalid(raw)
        return value
    raw = item.bytes(maximum)
    try:
        value = json.loads(raw, object_pairs_hook=unique, parse_constant=invalid, parse_float=finite)
    except (ValueError, UnicodeError):
        raise OpsError('invalid_native_json') from None
    return value, hashlib.sha256(raw).hexdigest()


def sealed_reader(item, expected):
    if not isinstance(expected, str) or not re.fullmatch(r'[0-9a-f]{64}', expected):
        raise OpsError('independent_native_reader_pin_required')
    fd = os.memfd_create('al-native-reader', os.MFD_CLOEXEC | os.MFD_ALLOW_SEALING)
    try:
        digest = hashlib.sha256()
        prefix = os.read(item.fd, 4)
        os.lseek(item.fd, 0, os.SEEK_SET)
        if prefix != b'\x7fELF':
            raise OpsError('native_elf_reader_required')
        copied = 0
        while block := os.read(item.fd, BLOCK):
            copied += len(block)
            if copied > item.before.st_size or copied > 64 * 1024 ** 2:
                raise OpsError('native_reader_changed_or_too_large')
            digest.update(block)
            offset = 0
            while offset < len(block):
                offset += os.write(fd, block[offset:])
        if copied != item.before.st_size:
            raise OpsError('native_reader_changed_or_too_large')
        item.check()
        if not hmac.compare_digest(digest.hexdigest(), expected):
            raise OpsError('native_reader_digest_mismatch')
        os.fchmod(fd, 0o500)
        fcntl.fcntl(fd, ADD_SEALS, READER_SEALS)
        if fcntl.fcntl(fd, GET_SEALS) != READER_SEALS:
            raise OpsError('immutable_native_reader_required')
        return fd
    except BaseException:
        os.close(fd)
        raise


def run_reader(reader_fd, arguments, archive_fd=None, *, deadline, output_limit, memory_bytes, cpu_seconds):
    """FD-pinned immutable ELF; no shell, inherited environment or stderr export."""
    def limits():
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_AS, (memory_bytes, memory_bytes))
        resource.setrlimit(resource.RLIMIT_CPU, (cpu_seconds, cpu_seconds + 1))
        resource.setrlimit(resource.RLIMIT_NOFILE, (32, 32))
        resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
    passed = (reader_fd,) if archive_fd is None else (reader_fd, archive_fd)
    environment = {'PATH': '/usr/bin:/bin', 'LANG': 'C', 'LC_ALL': 'C', 'HOME': '/nonexistent',
                   'PGPASSFILE': '/nonexistent', 'PGSERVICEFILE': '/nonexistent', 'PGSYSCONFDIR': '/nonexistent'}
    process = subprocess.Popen(['pg_restore', *arguments], executable='/proc/self/fd/' + str(reader_fd),
        pass_fds=passed, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        env=environment, preexec_fn=limits, start_new_session=True)
    selector = None
    output = bytearray()
    try:
        selector = selectors.DefaultSelector()
        selector.register(process.stdout, selectors.EVENT_READ)
        while selector.get_map():
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise OpsError('native_reader_timed_out')
            for key, _ in selector.select(min(0.1, remaining)):
                block = os.read(key.fd, BLOCK)
                if not block:
                    selector.unregister(key.fd)
                    continue
                output.extend(block)
                if len(output) > output_limit:
                    raise OpsError('native_toc_output_limit_exceeded')
        process.wait(timeout=max(0.001, deadline - time.monotonic()))
        if process.returncode:
            raise OpsError('native_reader_refused_archive')
        return bytes(output)
    except BaseException:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
        process.wait()
        raise
    finally:
        if selector is not None: selector.close()
        process.stdout.close()


def toc_summary(raw, maximum_entries):
    fields, counts, rows, seen = {}, {}, 0, set()
    names = ('TOC Entries', 'Compression', 'Dump Version', 'Format', 'Integer', 'Offset',
             'Dumped from database version', 'Dumped by pg_dump version')
    selected = False
    for line in raw.split(b'\n'):
        if len(line) > 65536:
            raise OpsError('native_toc_line_limit_exceeded')
        if line == b'; Selected TOC Entries:':
            if selected:
                raise OpsError('ambiguous_native_toc')
            selected = True
            continue
        if not selected:
            for name in names:
                prefix = b';     ' + name.encode() + b': '
                if line.startswith(prefix):
                    if name in fields:
                        raise OpsError('ambiguous_native_toc')
                    fields[name] = line[len(prefix):]
            if line and not line.startswith(b';'):
                raise OpsError('invalid_native_toc')
            continue
        if not line or line.startswith(b';'):
            continue
        match = re.fullmatch(rb'([0-9]{1,10}); ([0-9]{1,10}) ([0-9]{1,10}) (.+)', line)
        if not match or int(match[1]) in seen or not 1 <= int(match[1]) <= 2147483647 or any(int(match[k]) > 4294967295 for k in (2, 3)):
            raise OpsError('invalid_native_toc_entry')
        seen.add(int(match[1]))
        rows += 1
        if rows > maximum_entries:
            raise OpsError('native_toc_entry_limit_exceeded')
        kind = next((name for name in CLASSES if match[4].startswith(name.encode() + b' ')), 'OTHER')
        counts[kind] = counts.get(kind, 0) + 1
    if set(fields) != set(names) or not selected or fields['Format'] != b'CUSTOM' or fields['Dump Version'] != b'1.16-0' or fields['Integer'] != b'4 bytes' or fields['Offset'] != b'8 bytes':
        raise OpsError('qualified_native_custom_format_required')
    observed = {}
    for key in ('Dumped from database version', 'Dumped by pg_dump version'):
        match = re.fullmatch(rb'([0-9.]{1,10})(?: \([a-zA-Z0-9.+~:_ -]{1,100}\))?', fields[key])
        if not match or match[1].decode('ascii') not in ARCHIVE_VERSIONS:
            raise OpsError('matching_native_postgres_version_required')
        observed[key] = match[1].decode('ascii')
    if not re.fullmatch(rb'[0-9]{1,10}', fields['TOC Entries']):
        raise OpsError('invalid_native_toc')
    total = int(fields['TOC Entries'])
    if not rows <= total <= maximum_entries:
        raise OpsError('native_toc_entry_limit_exceeded')
    if fields['Compression'] not in {b'none', b'gzip', b'lz4', b'zstd'}:
        raise OpsError('qualified_native_compression_required')
    return {'archiveFormatObserved': 'CUSTOM', 'archiveVersionObserved': '1.16-0',
            'databaseVersionObserved': observed['Dumped from database version'],
            'dumpVersionObserved': observed['Dumped by pg_dump version'],
            'compressionObserved': fields['Compression'].decode('ascii'), 'reportedTocEntryCount': total,
            'defaultSelectedTocEntryCount': rows, 'tocClassPrefixesObserved': counts, 'tocSha256': hashlib.sha256(raw).hexdigest()}


def tmpfs_descriptor_required(fd):
    """Check the actual open file's mount, rather than a replaceable pathname."""
    with open('/proc/self/fdinfo/' + str(fd), encoding='ascii') as stream:
        ids = [line.split(':', 1)[1].strip() for line in stream if line.startswith('mnt_id:')]
    if len(ids) != 1 or not ids[0].isdigit():
        raise OpsError('protected_tmpfs_required')
    with open('/proc/self/mountinfo', encoding='utf-8') as stream:
        for line in stream:
            left, right = line.rstrip().split(' - ', 1)
            if left.split()[0] == ids[0]:
                if right.split()[0] != 'tmpfs': raise OpsError('protected_tmpfs_required')
                return
    raise OpsError('protected_tmpfs_required')


def inspect(inspection_report, gzip_report, role, reader_config, work_dir, *,
            max_compressed_bytes=256 * 1024 ** 2, max_plaintext_bytes=256 * 1024 ** 2,
            max_toc_bytes=4 * 1024 ** 2, max_toc_entries=100000, total_timeout_seconds=120,
            reader_memory_bytes=256 * 1024 ** 2, reader_cpu_seconds=10):
    for limit in (max_compressed_bytes, max_plaintext_bytes): integer(limit, 1, MAXIMUM)
    integer(max_toc_bytes, 1024, 16 * 1024 ** 2)
    integer(max_toc_entries, 1, 100000)
    integer(total_timeout_seconds, 1, 120)
    integer(reader_memory_bytes, 64 * 1024 ** 2, 512 * 1024 ** 2)
    integer(reader_cpu_seconds, 1, 120)
    inputs, reader_fd, work_fd = [], None, None
    with absolute_timeout(total_timeout_seconds):
        deadline = time.monotonic() + total_timeout_seconds
        try:
            for path, maximum in ((inspection_report, 1024 * 1024), (gzip_report, 65536), (reader_config, 65536)):
                inputs.append(ProtectedInput(path, maximum))
            _, inspection_sha = protected_json(inputs[0], 1024 * 1024)
            prior, gzip_sha = protected_json(inputs[1], 65536)
            config, _ = protected_json(inputs[2], 65536)
            exact(config, ['contract', 'pg_restore', 'sha256', 'version'])
            if (config['contract'] != READER_CONTRACT or config['version'] != VERSION
                    or not isinstance(config['pg_restore'], str)
                    or str(Path(config['pg_restore'])) != config['pg_restore']):
                raise OpsError('qualified_native_reader_profile_required')
            path, row = gzip_inspection.selected_input(inspection_report, role, max_compressed_bytes)
            if (not isinstance(prior, dict) or set(prior) != GZIP_KEYS or prior['contract'] != gzip_inspection.CONTRACT
                    or prior['scope'] != 'offline_retained_object_integrity_and_payload_markers_only'
                    or prior['role'] != role or prior['payloadObservation'] != 'postgresql_custom_signature'
                    or prior['nativePlainDumpMarkersObserved'] is not False
                    or prior['databaseVersionObserved'] is not None or prior['dumpVersionObserved'] is not None
                    or any(prior[k] is not True for k in ('passed', 'retainedObjectDigestMatched', 'gzipSingleMemberCrcAndTrailerVerified', 'readerSelectionRequired'))
                    or any(prior[k] is not False for k in GZIP_FALSE)
                    or prior['compressedBytes'] != row['bytesRead'] or prior['compressedSha256'] != row['downloadedObjectSha256']
                    or type(prior['plaintextBytes']) is not int or not 32 <= prior['plaintextBytes'] <= max_plaintext_bytes
                    or not isinstance(prior['plaintextSha256'], str) or not re.fullmatch(r'[0-9a-f]{64}', prior['plaintextSha256'])):
                raise OpsError('matching_successful_native_gzip_result_required')
            binary = ProtectedInput(config['pg_restore'], 64 * 1024 ** 2, executable=True)
            inputs.append(binary)
            reader_fd = sealed_reader(binary, config['sha256'])
            options = dict(deadline=deadline, memory_bytes=reader_memory_bytes, cpu_seconds=reader_cpu_seconds)
            version = run_reader(reader_fd, ['--version'], output_limit=256, **options)
            if not re.fullmatch(rb'pg_restore \(PostgreSQL\) ' + re.escape(VERSION.encode()) + rb'(?: \([a-zA-Z0-9.+~:_ -]{1,100}\))?\n', version):
                raise OpsError('matching_native_reader_version_required')
            directory = secure_path(work_dir, directory=True)
            tmpfs_required(directory)
            work_fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
            work_identity = lambda info: (info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid)
            work_before = work_identity(os.fstat(work_fd))
            if work_before != work_identity(directory.lstat()): raise OpsError('protected_native_work_directory_changed')
            tmpfs_descriptor_required(work_fd)
            object_input = ProtectedInput(path, max_compressed_bytes)
            inputs.append(object_input)
            with tempfile.TemporaryFile(dir='/proc/self/fd/' + str(work_fd)) as staged:
                os.fchmod(staged.fileno(), 0o600)
                tmpfs_descriptor_required(staged.fileno())
                if os.fstat(staged.fileno()).st_nlink != 0:
                    raise OpsError('anonymous_native_plaintext_required')
                digest, plain_digest = hashlib.sha256(), hashlib.sha256()
                compressed, expanded, prefix = 0, 0, b''
                decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
                while block := os.read(object_input.fd, BLOCK):
                    compressed += len(block)
                    digest.update(block)
                    if compressed > row['bytesRead'] or decoder.eof:
                        raise OpsError('single_bound_native_gzip_required')
                    pending = block
                    while pending:
                        plain = decoder.decompress(pending, min(BLOCK, max_plaintext_bytes - expanded + 1))
                        pending = decoder.unconsumed_tail
                        expanded += len(plain)
                        if expanded > max_plaintext_bytes:
                            raise OpsError('native_payload_limit_exceeded')
                        if len(prefix) < 5: prefix += plain[:5 - len(prefix)]
                        plain_digest.update(plain)
                        staged.write(plain)
                        if decoder.unused_data: raise OpsError('single_bound_native_gzip_required')
                if not decoder.eof or prefix != b'PGDMP': raise OpsError('native_custom_archive_required')
                if (compressed != row['bytesRead'] or not hmac.compare_digest(digest.hexdigest(), prior['compressedSha256'])
                        or expanded != prior['plaintextBytes'] or not hmac.compare_digest(plain_digest.hexdigest(), prior['plaintextSha256'])):
                    raise OpsError('native_gzip_bytes_changed')
                staged.flush()
                archive_fd = os.open('/proc/self/fd/' + str(staged.fileno()), os.O_RDONLY | os.O_CLOEXEC)
                try:
                    output = run_reader(reader_fd, ['--list', '/proc/self/fd/' + str(archive_fd)], archive_fd,
                                        output_limit=max_toc_bytes, **options)
                finally:
                    os.close(archive_fd)
                summary = toc_summary(output, max_toc_entries)
            for item in inputs: item.check()
            secure_path(directory, directory=True)
            if work_before != work_identity(os.fstat(work_fd)) or work_before != work_identity(directory.lstat()):
                raise OpsError('protected_native_work_directory_changed')
        except zlib.error:
            raise OpsError('invalid_native_gzip') from None
        finally:
            if reader_fd is not None: os.close(reader_fd)
            if work_fd is not None: os.close(work_fd)
            for item in reversed(inputs): item.close()
    return {'contract': CONTRACT, 'passed': True, 'role': role, 'completedAt': timestamp(),
            'scope': 'offline_retained_gzip_and_native_custom_archive_default_toc_only',
            'inspectionReportSha256': inspection_sha, 'gzipReportSha256': gzip_sha,
            'compressedBytes': compressed, 'plaintextBytes': expanded,
            'compressedSha256': digest.hexdigest(), 'plaintextSha256': plain_digest.hexdigest(),
            'readerSha256': config['sha256'], 'readerVersionObserved': VERSION, 'readerPinMatched': True,
            'readerProvenanceIndependentlyVerified': False, 'sealedReaderBytesExecuted': True,
            'gzipIntegrityReverified': True, 'nativeTocParsed': True, **summary,
            'temporaryPlaintextRemoved': True, 'plaintextPublished': False,
            'archiveDataBlocksValidated': False, 'sqlValidityVerified': False,
            'databaseConnectionAttempted': False, 'databaseRestored': False,
            'producerAuthenticityEstablished': False, 'captureChecksumProvenanceVerified': False,
            'encryptionVerified': False, 'recoverabilityAccepted': False,
            'genuineLoginVerified': False, 'productionReady': False, 'liveChanges': False}


def main(argv=None):
    try:
        parser = gzip_inspection.SafeParser(description=__doc__)
        for name in ('inspection-report', 'gzip-report', 'reader-config', 'work-dir'):
            parser.add_argument('--' + name, required=True)
        parser.add_argument('--role', choices=('iam', 'identity'), required=True)
        for name, default in [('max-compressed-bytes', 256 * 1024 ** 2), ('max-plaintext-bytes', 256 * 1024 ** 2),
                              ('max-toc-bytes', 4 * 1024 ** 2), ('max-toc-entries', 100000),
                              ('total-timeout-seconds', 120), ('reader-memory-bytes', 256 * 1024 ** 2), ('reader-cpu-seconds', 10)]:
            parser.add_argument('--' + name, type=int, default=default)
        result = inspect(**vars(parser.parse_args(argv)))
    except (Exception, KeyboardInterrupt) as error:
        result = {'contract': CONTRACT, 'passed': False,
                  'error': error.code if isinstance(error, OpsError) else 'native_postgres_inspection_unavailable',
                  'plaintextPublished': False, 'databaseConnectionAttempted': False,
                  'databaseRestored': False, 'recoverabilityAccepted': False, 'productionReady': False, 'liveChanges': False}
    print(json.dumps(result, sort_keys=True))
    return 0 if result['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
