#!/usr/bin/env python3
"""Offline integrity observations of a retained privacy-checked native object.

No object-store request, plaintext output, SQL execution or database connection.
A matching downloaded hash is byte custody, never producer/capture attestation.
PostgreSQL header/trailer markers do not establish SQL validity or reader safety.
"""
from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import os
import re
import zlib

from ops_core import OpsError, absolute_timeout, integer, read_json, secure_path, timestamp

CONTRACT = 'accesslobby.native-gzip-inspection.v1'
MAXIMUM = 20 * 1024 ** 3
BLOCK = 65536


def selected_input(report_path, role, maximum):
    if role not in {'iam', 'identity'}:
        raise OpsError('native_database_role_required')
    report_path = secure_path(report_path)
    report = read_json(report_path, 1024 * 1024)
    if (not isinstance(report, dict) or report.get('contract') != 'accesslobby.offhost-object-inspection.v1'
            or report.get('passed') is not True or report.get('readOnly') is not True
            or report.get('mode') != 'inspect' or report.get('liveChanges') is not False
            or report.get('errors') != [] or not isinstance(report.get('roles'), list)):
        raise OpsError('successful_private_object_inspection_required')
    rows = [row for row in report['roles'] if isinstance(row, dict) and row.get('role') == role]
    if len(rows) != 1:
        raise OpsError('unique_retained_database_object_required')
    row = rows[0]
    if (any(row.get(flag) is not True for flag in ['passed', 'inspectionComplete', 'privateDownloadRetained',
                                                 'anonymousAccessDeniedObserved', 'anonymousCurrentKeyAccessDeniedObserved'])
            or row.get('anonymousGetStatus') not in {401, 403}
            or row.get('anonymousCurrentKeyGetStatus') not in {401, 403}
            or type(row.get('bytesRead')) is not int or type(row.get('objectBytes')) is not int
            or row['bytesRead'] != row['objectBytes'] or not 1 <= row['bytesRead'] <= maximum
            or not isinstance(row.get('downloadedObjectSha256'), str)
            or not re.fullmatch(r'[0-9a-f]{64}', row['downloadedObjectSha256'])):
        raise OpsError('retained_private_download_binding_required')
    return secure_path(report_path.parent / (role + '.object')), row


def classify(prefix, suffix):
    # Observed markers only: neither a SQL parser nor a safe-restore predicate.
    header = prefix.startswith(b'--\n-- PostgreSQL database dump\n--\n')
    trailer = b'\n-- PostgreSQL database dump complete\n--\n' in suffix
    versions = re.findall(rb'^-- Dumped (from database|by pg_dump) version ([0-9]{1,3}(?:\.[0-9]{1,3}){1,2})(?:[ \r\n]|$)',
                          prefix, flags=re.MULTILINE)
    database_versions = [value for label, value in versions if label == b'from database']
    dump_versions = [value for label, value in versions if label == b'by pg_dump']
    native_markers = header and trailer and len(database_versions) == len(dump_versions) == 1
    if prefix.startswith(b'PGDMP'):
        kind = 'postgresql_custom_signature'
    elif native_markers:
        kind = 'postgresql_plain_dump_markers'
    else:
        kind = 'unrecognized_payload'
    return {'payloadObservation': kind, 'nativePlainDumpMarkersObserved': native_markers,
            'databaseVersionObserved': database_versions[0].decode('ascii') if native_markers else None,
            'dumpVersionObserved': dump_versions[0].decode('ascii') if native_markers else None,
            'sqlValidityVerified': False, 'sqlControlDirectivesParsed': False,
            'singleTransactionPsqlQualified': False, 'readerSelectionRequired': True}


def inspect(report_path, role, *, max_compressed_bytes=256 * 1024 ** 2,
            max_plaintext_bytes=256 * 1024 ** 2, total_timeout_seconds=120):
    integer(max_compressed_bytes, 1, MAXIMUM)
    integer(max_plaintext_bytes, 1, MAXIMUM)
    integer(total_timeout_seconds, 1, 120)
    with absolute_timeout(total_timeout_seconds):
        path, row = selected_input(report_path, role, max_compressed_bytes)
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            before = os.fstat(fd)
            if before.st_size != row['bytesRead']:
                raise OpsError('retained_object_size_mismatch')
            digest, plain_digest = hashlib.sha256(), hashlib.sha256()
            compressed, expanded, prefix, suffix = 0, 0, bytearray(), bytearray()
            decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
            while block := os.read(fd, BLOCK):
                compressed += len(block)
                if compressed > row['bytesRead']:
                    raise OpsError('retained_object_size_mismatch')
                digest.update(block)
                if decoder.eof:
                    raise OpsError('single_gzip_member_required')
                pending = block
                while pending:
                    plain = decoder.decompress(pending, min(BLOCK, max_plaintext_bytes - expanded + 1))
                    pending = decoder.unconsumed_tail
                    expanded += len(plain)
                    if expanded > max_plaintext_bytes:
                        raise OpsError('native_payload_limit_exceeded')
                    plain_digest.update(plain)
                    if len(prefix) < BLOCK:
                        prefix.extend(plain[:BLOCK - len(prefix)])
                    suffix.extend(plain)
                    if len(suffix) > BLOCK:
                        del suffix[:-BLOCK]
                    if decoder.unused_data:
                        raise OpsError('single_gzip_member_required')
            if not decoder.eof:
                raise OpsError('incomplete_gzip_stream')
            identity = lambda info: (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
            secure_path(path)
            if identity(before) != identity(os.fstat(fd)) or identity(before) != identity(path.lstat()):
                raise OpsError('protected_input_changed')
            if compressed != row['bytesRead'] or not hmac.compare_digest(digest.hexdigest(), row['downloadedObjectSha256']):
                raise OpsError('retained_object_digest_mismatch')
        except zlib.error as error:
            raise OpsError('invalid_gzip_stream') from error
        finally:
            os.close(fd)
    return {'contract': CONTRACT, 'passed': True, 'role': role, 'completedAt': timestamp(),
            'scope': 'offline_retained_object_integrity_and_payload_markers_only',
            'retainedObjectDigestMatched': True, 'gzipSingleMemberCrcAndTrailerVerified': True,
            'compressedBytes': compressed, 'plaintextBytes': expanded,
            'compressedSha256': digest.hexdigest(), 'plaintextSha256': plain_digest.hexdigest(),
            **classify(bytes(prefix), bytes(suffix)), 'plaintextPublished': False,
            'producerAuthenticityEstablished': False, 'captureChecksumProvenanceVerified': False,
            'encryptionVerified': False, 'universalPrivateAclVerified': False,
            'correspondingStoresAtomic': False, 'databaseRestored': False, 'genuineLoginVerified': False,
            'recoverabilityAccepted': False, 'productionReady': False, 'liveChanges': False}


class SafeParser(argparse.ArgumentParser):
    def error(self, _message):
        raise OpsError('invalid_arguments')


def main(argv=None):
    try:
        parser = SafeParser(description=__doc__)
        parser.add_argument('--inspection-report', required=True)
        parser.add_argument('--role', required=True, choices=['iam', 'identity'])
        parser.add_argument('--max-compressed-bytes', type=int, default=256 * 1024 ** 2)
        parser.add_argument('--max-plaintext-bytes', type=int, default=256 * 1024 ** 2)
        parser.add_argument('--total-timeout-seconds', type=int, default=120)
        args = parser.parse_args(argv)
        result = inspect(args.inspection_report, args.role, max_compressed_bytes=args.max_compressed_bytes,
                         max_plaintext_bytes=args.max_plaintext_bytes, total_timeout_seconds=args.total_timeout_seconds)
    except (Exception, KeyboardInterrupt) as error:
        result = {'contract': CONTRACT, 'passed': False,
                  'error': error.code if isinstance(error, OpsError) else 'native_gzip_inspection_unavailable',
                  'plaintextPublished': False, 'recoverabilityAccepted': False, 'productionReady': False, 'liveChanges': False}
    print(json.dumps(result, sort_keys=True))
    return 0 if result['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
