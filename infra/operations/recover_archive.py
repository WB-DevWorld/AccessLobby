#!/usr/bin/env python3
"""Authenticate an existing operations CMS archive before exclusive RAM output.

No database connection, restore, object-store request, retention or scheduling
operation exists here. Legacy Dokploy objects are intentionally unsupported.
The independently supplied receipt hash is an operator trust anchor, not a
cryptographic assertion of who produced an unsigned receipt.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import hmac
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import tarfile
import tempfile

from ops_core import (CONTRACT as BACKUP_CONTRACT, OpsError, bounded, digest_file, exact,
                      integer, read_private, run_tool, secure_path, timestamp, tmpfs_required)

CONTRACT = 'accesslobby.cms-recovery-read.v1'
INPUT = 'accesslobby.cms-recovery-input.v1'
SHA = re.compile(r'[0-9a-f]{64}\Z')
SOURCE = re.compile(r'[0-9a-f]{40}\Z')
ENVIRONMENT = re.compile(r'[a-z][a-z0-9-]{1,39}\Z')
KINDS = {'identity', 'iam', 'configuration'}
MAXIMUM = 20 * 1024 ** 3


class PublishedRecoveryError(OpsError):
    plaintext_published = True


def parse(raw):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise OpsError('duplicate_json_key')
            result[key] = value
        return result
    try:
        return json.loads(raw, object_pairs_hook=unique,
                          parse_constant=lambda _: (_ for _ in ()).throw(OpsError('nonfinite_json')))
    except (ValueError, UnicodeError) as error:
        raise OpsError('invalid_protected_json') from error


def instant(value):
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ', value):
        raise OpsError('invalid_capture_time')
    try:
        return dt.datetime.strptime(value, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=dt.timezone.utc)
    except ValueError as error:
        raise OpsError('invalid_capture_time') from error


def validate_plan(plan):
    exact(plan, ['contract', 'receipt', 'receipt_sha256', 'ciphertext', 'certificate', 'private_key',
                 'source', 'environment', 'kind', 'output', 'openssl'],
          ['pg_restore', 'key_passphrase_file', 'max_ciphertext_bytes', 'max_plaintext_bytes'])
    if (plan['contract'] != INPUT or plan['kind'] not in KINDS
            or not isinstance(plan['source'], str) or not SOURCE.fullmatch(plan['source'])
            or not isinstance(plan['environment'], str) or not ENVIRONMENT.fullmatch(plan['environment'])
            or not isinstance(plan['receipt_sha256'], str) or not SHA.fullmatch(plan['receipt_sha256'])):
        raise OpsError('own_format_recovery_plan_required')
    for key in ['openssl'] + (['pg_restore'] if plan['kind'] != 'configuration' else []):
        if key not in plan:
            raise OpsError('compatible_postgresql_reader_required')
        tool = secure_path(plan[key], private=False)
        if not os.access(tool, os.X_OK):
            raise OpsError('tool_not_executable')
    for name in ['max_ciphertext_bytes', 'max_plaintext_bytes']:
        integer(plan.get(name, 256 * 1024 ** 2), 1024, MAXIMUM)
    output = Path(plan['output'])
    if (not output.is_absolute() or '..' in output.parts
            or output.is_relative_to(Path(__file__).resolve().parents[2])):
        raise OpsError('protected_output_outside_checkout_required')
    secure_path(output.parent, directory=True)
    tmpfs_required(output.parent)
    if output.exists() or output.is_symlink():
        raise OpsError('new_recovery_output_required')
    return plan


def validate_receipt(raw, plan):
    if not hmac.compare_digest(hashlib.sha256(raw).hexdigest(), plan['receipt_sha256']):
        raise OpsError('trusted_receipt_digest_mismatch')
    receipt = parse(raw)
    if not isinstance(receipt, dict) or receipt.get('contract') != BACKUP_CONTRACT:
        raise OpsError('unsupported_receipt_format')
    exact(receipt, ['contract', 'task', 'runId', 'source', 'environment', 'startedAt', 'completedAt',
                    'status', 'remoteVerified', 'privateAclVerified', 'encryptionRecipientSha256',
                    'objectKey', 'ciphertextSha256', 'ciphertextBytes', 'retentionDeleted'],
          ['serverVersionNum', 'metadataObservedAt', 'migrationInventorySha256', 'migrationCount'])
    if (receipt['task'] != 'backup-' + plan['kind'] or receipt['source'] != plan['source']
            or receipt['environment'] != plan['environment'] or receipt['status'] != 'pass'
            or receipt['remoteVerified'] is not True or receipt['privateAclVerified'] is not True
            or not isinstance(receipt['runId'], str) or not re.fullmatch(r'[0-9a-f]{32}', receipt['runId'])
            or any(not isinstance(receipt[key], str) or not SHA.fullmatch(receipt[key])
                   for key in ['ciphertextSha256', 'encryptionRecipientSha256'])):
        raise OpsError('matching_successful_backup_receipt_required')
    integer(receipt['ciphertextBytes'], 100, plan.get('max_ciphertext_bytes', 256 * 1024 ** 2))
    integer(receipt['retentionDeleted'], 0, 100000)
    start, end = instant(receipt['startedAt']), instant(receipt['completedAt'])
    if end < start:
        raise OpsError('invalid_capture_time')
    key = receipt['objectKey']
    if not isinstance(key, str) or len(key) > 1024 or '\\' in key:
        raise OpsError('matching_backup_object_required')
    parts = PurePosixPath(key).parts
    if len(parts) < 4 or key.startswith('/') or '..' in parts or parts[-3:-1] != (plan['environment'], plan['kind']):
        raise OpsError('matching_backup_object_required')
    suffix = '-' + receipt['runId'] + '-' + receipt['ciphertextSha256'] + '.cms'
    if not parts[-1].endswith(suffix):
        raise OpsError('matching_backup_object_required')
    try:
        named = dt.datetime.strptime(parts[-1][:-len(suffix)], '%Y%m%dT%H%M%SZ').replace(tzinfo=dt.timezone.utc)
    except ValueError as error:
        raise OpsError('matching_backup_object_required') from error
    if not start <= named <= end:
        raise OpsError('invalid_capture_time')
    if plan['kind'] != 'configuration':
        if (type(receipt.get('serverVersionNum')) is not int or not 170000 <= receipt['serverVersionNum'] < 180000
                or not start <= instant(receipt.get('metadataObservedAt')) <= end):
            raise OpsError('postgresql_17_receipt_required')
        if plan['kind'] == 'identity':
            integer(receipt.get('migrationCount'), 1, 500)
            if not isinstance(receipt.get('migrationInventorySha256'), str) or not SHA.fullmatch(receipt['migrationInventorySha256']):
                raise OpsError('identity_migration_receipt_required')
    return receipt


def read_public(path, limit=65536):
    path = secure_path(path, private=False)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        before = os.fstat(fd)
        data = os.read(fd, limit + 1)
        current = path.lstat()
        identity = lambda info: (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
        if len(data) != before.st_size or len(data) > limit or before.st_size > limit or identity(before) != identity(os.fstat(fd)) or identity(before) != identity(current):
            raise OpsError('protected_input_changed')
        return data
    finally:
        os.close(fd)


def private_file(path, raw):
    with open(path, 'xb') as stream:
        os.chmod(path, 0o600)
        stream.write(raw)


def copy_ciphertext(path, output, receipt):
    path = secure_path(path)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    digest, size = hashlib.sha256(), 0
    try:
        before = os.fstat(fd)
        if before.st_size != receipt['ciphertextBytes']:
            raise OpsError('ciphertext_size_mismatch')
        with os.fdopen(fd, 'rb', closefd=False) as source, open(output, 'xb') as sink:
            os.chmod(output, 0o600)
            while block := source.read(1024 * 1024):
                size += len(block)
                if size > receipt['ciphertextBytes']:
                    raise OpsError('ciphertext_size_mismatch')
                sink.write(block); digest.update(block)
        identity = lambda info: (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
        if identity(before) != identity(os.fstat(fd)) or identity(before) != identity(path.lstat()):
            raise OpsError('protected_input_changed')
        if size != receipt['ciphertextBytes'] or not hmac.compare_digest(digest.hexdigest(), receipt['ciphertextSha256']):
            raise OpsError('ciphertext_integrity_mismatch')
    finally:
        os.close(fd)


def validate_envelope(path):
    """Check actual CMS field positions, not an OID substring in ciphertext."""
    total = path.stat().st_size
    with path.open('rb') as stream:
        def tlv(offset, tag, end):
            if offset + 2 > end:
                raise OpsError('own_authenticated_cms_format_required')
            stream.seek(offset); first = stream.read(2)
            if len(first) != 2 or first[0] != tag:
                raise OpsError('own_authenticated_cms_format_required')
            length, header = first[1], 2
            if length & 128:
                count = length & 127
                raw = stream.read(count)
                if not 1 <= count <= 8 or len(raw) != count or raw[0] == 0:
                    raise OpsError('own_authenticated_cms_format_required')
                length = int.from_bytes(raw, 'big'); header += count
                if length < 128:
                    raise OpsError('own_authenticated_cms_format_required')
            finish = offset + header + length
            if finish > end:
                raise OpsError('own_authenticated_cms_format_required')
            return offset + header, finish
        def fixed(offset, tag, value, end):
            begin, finish = tlv(offset, tag, end)
            stream.seek(begin)
            if finish - begin != len(value) or stream.read(len(value)) != value:
                raise OpsError('own_authenticated_cms_format_required')
            return finish
        begin, end = tlv(0, 0x30, total)
        if end != total:
            raise OpsError('own_authenticated_cms_format_required')
        position = fixed(begin, 6, bytes.fromhex('2a864886f70d0109100117'), end)
        explicit, explicit_end = tlv(position, 0xa0, end)
        envelope, envelope_end = tlv(explicit, 0x30, explicit_end)
        if explicit_end != end or envelope_end != explicit_end:
            raise OpsError('own_authenticated_cms_format_required')
        position = fixed(envelope, 2, b'\0', envelope_end)
        recipients, position = tlv(position, 0x31, envelope_end)
        _, recipient_end = tlv(recipients, 0x30, position)
        if recipient_end != position:
            raise OpsError('one_backup_recipient_required')
        content, position = tlv(position, 0x30, envelope_end)
        content_end = position
        algorithm_position = fixed(content, 6, bytes.fromhex('2a864886f70d010701'), content_end)
        algorithm, algorithm_end = tlv(algorithm_position, 0x30, content_end)
        parameters_position = fixed(algorithm, 6, bytes.fromhex('60864801650304012e'), algorithm_end)
        parameters, parameters_end = tlv(parameters_position, 0x30, algorithm_end)
        nonce, next_parameter = tlv(parameters, 4, parameters_end)
        if next_parameter - nonce != 12 or parameters_end != algorithm_end:
            raise OpsError('own_authenticated_cms_format_required')
        if fixed(next_parameter, 2, b'\x10', parameters_end) != parameters_end:
            raise OpsError('own_authenticated_cms_format_required')
        _, encrypted_end = tlv(algorithm_end, 0x80, content_end)
        if encrypted_end != content_end:
            raise OpsError('own_authenticated_cms_format_required')
        mac, mac_end = tlv(position, 4, envelope_end)
        if mac_end - mac != 16 or mac_end != envelope_end:
            raise OpsError('own_authenticated_cms_format_required')


def validate_plaintext(plan, receipt, plain):
    size = plain.stat().st_size
    if not 1 <= size <= plan.get('max_plaintext_bytes', 256 * 1024 ** 2):
        raise OpsError('plaintext_size_refused')
    digest, observed_size = digest_file(plain)
    if observed_size != size:
        raise OpsError('protected_input_changed')
    if plan['kind'] == 'configuration':
        if size > 32 * 1024 ** 2 + 1024 * 1024:
            raise OpsError('configuration_archive_size_refused')
        names, total, end_of_members = set(), 0, 0
        with tarfile.open(plain, mode='r:') as archive:
            for item in archive:
                if (item.type != tarfile.REGTYPE or not re.fullmatch(r'[a-z][a-z0-9_-]{1,49}', item.name)
                        or item.name in names or item.mode != 0o600 or item.size > 16 * 1024 ** 2
                        or item.pax_headers or item.linkname or item.uid != 0 or item.gid != 0
                        or item.uname or item.gname or item.mtime != 0):
                    raise OpsError('configuration_archive_member_refused')
                names.add(item.name); total += item.size
                if len(names) > 32 or total > 32 * 1024 ** 2:
                    raise OpsError('configuration_archive_inventory_refused')
                # Read each member completely; tar headers alone are not integrity evidence.
                with archive.extractfile(item) as value:
                    count = 0
                    while block := value.read(1024 * 1024): count += len(block)
                if count != item.size:
                    raise OpsError('configuration_archive_truncated')
                end_of_members = item.offset_data + ((item.size + 511) // 512) * 512
        if not names:
            raise OpsError('configuration_archive_inventory_refused')
        if size % 512 or size - end_of_members < 1024:
            raise OpsError('configuration_archive_truncated')
        with plain.open('rb') as stream:
            stream.seek(end_of_members)
            while block := stream.read(1024 * 1024):
                if block.strip(b'\0'):
                    raise OpsError('configuration_archive_trailing_data')
        return {'format': 'operations-configuration-tar', 'memberCount': len(names),
                'plaintextSha256': digest, 'plaintextBytes': size}
    with plain.open('rb') as stream:
        if stream.read(5) != b'PGDMP':
            raise OpsError('postgresql_custom_archive_required')
    version = run_tool([plan['pg_restore'], '--version'], timeout=10).decode().strip()
    minor = re.fullmatch(r'pg_restore \(PostgreSQL\) 17\.([0-9]{1,3})(?: \([^\r\n]{1,200}\))?', version)
    if not minor or int(minor[1]) < receipt['serverVersionNum'] % 10000:
        raise OpsError('compatible_postgresql_reader_required')
    run_tool([plan['pg_restore'], '--list', str(plain)], timeout=60, output_limit=16 * 1024 * 1024)
    return {'format': 'postgresql-custom', 'postgresqlMajor': 17,
            'plaintextSha256': digest, 'plaintextBytes': size}


def _recover(plan, publication):
    os.umask(0o077)
    plan = validate_plan(plan)
    receipt = validate_receipt(read_private(plan['receipt']), plan)
    certificate = read_public(plan['certificate'])
    if b'PRIVATE KEY' in certificate or not hmac.compare_digest(hashlib.sha256(certificate).hexdigest(), receipt['encryptionRecipientSha256']):
        raise OpsError('encryption_recipient_mismatch')
    key = read_private(plan['private_key'], 131072)
    output = Path(plan['output'])
    parent = secure_path(output.parent, directory=True)
    parent_before = parent.stat()
    maximum = plan.get('max_plaintext_bytes', 256 * 1024 ** 2)
    if shutil.disk_usage(parent).free < receipt['ciphertextBytes'] + maximum + 16 * 1024 ** 2:
        raise OpsError('recovery_work_space_insufficient')
    with tempfile.TemporaryDirectory(prefix='.cms-recovery-', dir=parent) as directory:
        work = Path(directory)
        cipher, plain, cert_file, key_file = [work / name for name in ['archive.cms', 'archive', 'recipient.pem', 'recipient.key']]
        private_file(cert_file, certificate); private_file(key_file, key)
        copy_ciphertext(plan['ciphertext'], cipher, receipt)
        validate_envelope(cipher)
        description = run_tool([plan['openssl'], 'x509', '-in', str(cert_file), '-text', '-noout'], timeout=10).decode()
        match = re.search(r'Public Key Algorithm: rsaEncryption\s+Public-Key: \((\d+) bit\)', description)
        if not match or not 3072 <= int(match[1]) <= 8192:
            raise OpsError('matching_rsa_recovery_recipient_required')
        arguments = [plan['openssl'], 'cms', '-decrypt', '-binary', '-inform', 'DER', '-in', str(cipher),
                     '-recip', str(cert_file), '-inkey', str(key_file), '-out', str(plain)]
        if 'key_passphrase_file' in plan:
            password = read_private(plan['key_passphrase_file'], 4097)
            if (not password or len(password) > 4096 or b'\0' in password or b'\r' in password
                    or password.count(b'\n') > 1 or (b'\n' in password and not password.endswith(b'\n'))):
                raise OpsError('protected_single_line_passphrase_required')
            password_file = work / 'key-passphrase'; private_file(password_file, password)
            arguments.extend(['-passin', 'file:' + str(password_file)])
        run_tool(arguments, timeout=600, watch=plain, size_limit=maximum)
        plain.chmod(0o600)
        details = validate_plaintext(plan, receipt, plain)
        secure_path(parent, directory=True); tmpfs_required(parent)
        current = parent.stat()
        if (parent_before.st_dev, parent_before.st_ino) != (current.st_dev, current.st_ino):
            raise OpsError('recovery_output_parent_changed')
        directory_fd = os.open(parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            with plain.open('rb') as stream: os.fsync(stream.fileno())
            # link is atomic and refuses an existing destination, including symlinks.
            os.link(plain, output.name, dst_dir_fd=directory_fd, follow_symlinks=False)
            publication['published'] = True
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    return {'contract': CONTRACT, 'passed': True, 'kind': plan['kind'], 'source': plan['source'],
            'environment': plan['environment'], 'completedAt': timestamp(), 'trustedReceiptDigestMatched': True,
            'ciphertextDigestMatched': True, 'encryptionRecipientMatched': True, 'authenticatedDecryption': True,
            'plaintextPublished': True, **details, 'producerAuthenticityEstablished': False,
            'captureWindowPrecision': 'backup-job-bound-only', 'correspondingStoresAtomic': False,
            'databaseRestored': False, 'genuineLoginVerified': False, 'scheduledExecutionVerified': False,
            'legacyArchiveAccepted': False, 'recoverabilityAccepted': False, 'productionReady': False}


@bounded(900)
def recover(plan):
    publication = {'published': False}
    try:
        return _recover(plan, publication)
    except Exception as error:
        if publication['published']:
            raise PublishedRecoveryError('authenticated_plaintext_published_followup_failed') from error
        raise


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--plan', required=True)
    args = parser.parse_args(argv)
    try:
        print(json.dumps(recover(parse(read_private(args.plan))), sort_keys=True))
        return 0
    except Exception as error:
        print(json.dumps({'contract': CONTRACT, 'passed': False,
                          'plaintextPublished': bool(getattr(error, 'plaintext_published', False)),
                          'error': error.code if isinstance(error, OpsError) else 'archive_recovery_read_failed'}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
