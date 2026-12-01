#!/usr/bin/env python3
"""Independent scheduled DB/configuration backups; no restore or live writes."""
from __future__ import annotations

import argparse
import io
import json
import os
from pathlib import Path
import re
import shutil
import tarfile
import tempfile
import uuid

from ops_core import (CONTRACT, OpsError, atomic_json, bounded, database_env, digest_file, exact, integer, load_config,
                      read_private, run_tool, secure_path, task_lock, timestamp, tmpfs_required, utc_now)
from s3_store import S3Store

KINDS = ('identity', 'iam', 'configuration')


def configuration_archive(config, output):
    files = config.get('configuration_files')
    if not isinstance(files, list) or not 1 <= len(files) <= 32:
        raise OpsError('protected_configuration_inventory_required')
    seen, total = set(), 0
    with tarfile.open(output, 'w') as archive:
        for item in files:
            exact(item, ['label', 'path'])
            if not isinstance(item['label'], str) or not re.fullmatch(r'[a-z][a-z0-9_-]{1,49}', item['label']) or item['label'] in seen:
                raise OpsError('invalid_configuration_inventory')
            seen.add(item['label'])
            content = read_private(item['path'], 16 * 1024 * 1024)
            total += len(content)
            if total > 32 * 1024 * 1024:
                raise OpsError('protected_configuration_size_limit')
            info = tarfile.TarInfo(item['label'])
            info.size, info.mode, info.mtime = len(content), 0o600, 0
            archive.addfile(info, io.BytesIO(content))


def database_archive(config, kind, output):
    db, environment = database_env(config, kind)
    maximum = integer(db.get('max_bytes', 268435456), 1048576, 21474836480)
    # Snapshot metadata is explicitly observed before the dump, not fabricated
    # into a claim that a concurrent migration could never have occurred.
    query = "SELECT current_setting('server_version_num')"
    version = run_tool([config['tools']['psql'], '--no-psqlrc', '--no-password', '--tuples-only', '--no-align',
                        '--set=ON_ERROR_STOP=1', '--dbname=service=' + db['service'], '--command=' + query],
                       env=environment, timeout=30).decode().strip()
    if not re.fullmatch(r'\d{6}', version):
        raise OpsError('invalid_database_metadata')
    metadata = {'serverVersionNum': int(version), 'metadataObservedAt': timestamp()}
    if kind == 'identity':
        versions = run_tool([config['tools']['psql'], '--no-psqlrc', '--no-password', '--tuples-only', '--no-align',
                             '--set=ON_ERROR_STOP=1', '--dbname=service=' + db['service'],
                             '--command=SELECT version FROM schema_migrations ORDER BY version'], env=environment, timeout=30)
        lines = versions.decode().splitlines()
        if not lines or len(lines) > 500 or any(not re.fullmatch(r'\d{3}_[a-z0-9_]+', value) for value in lines):
            raise OpsError('invalid_migration_inventory')
        import hashlib
        metadata['migrationInventorySha256'] = hashlib.sha256(('\n'.join(lines) + '\n').encode()).hexdigest()
        metadata['migrationCount'] = len(lines)
    if shutil.disk_usage(output.parent).free < maximum * 3:
        raise OpsError('backup_work_space_insufficient')
    run_tool([config['tools']['pg_dump'], '--no-password', '--format=custom', '--no-owner', '--no-acl',
              '--lock-wait-timeout=30000', '--file=' + str(output), '--dbname=service=' + db['service']],
             env=environment, timeout=900, watch=output, size_limit=maximum)
    with open(output, 'rb') as stream:
        magic = stream.read(5)
    if output.stat().st_size > maximum or output.stat().st_size < 100 or magic != b'PGDMP':
        raise OpsError('invalid_postgresql_archive')
    run_tool([config['tools']['pg_restore'], '--list', str(output)], timeout=60, output_limit=16 * 1024 * 1024)
    return metadata


def encrypt_archive(config, source, encrypted):
    certificate = secure_path(config['encryption_certificate'], private=False)
    with open(certificate, 'rb') as stream:
        certificate_bytes = stream.read(65537)
    if len(certificate_bytes) > 65536 or b'PRIVATE KEY' in certificate_bytes:
        raise OpsError('public_encryption_certificate_required')
    # Rotation of the configured public certificate must not change the key
    # after validation or disagree with the recipient fingerprint in the receipt.
    work = secure_path(encrypted.parent, directory=True)
    with tempfile.NamedTemporaryFile(prefix='recipient-', dir=work) as snapshot:
        snapshot.write(certificate_bytes)
        snapshot.flush()
        certificate = Path(snapshot.name)
        run_tool([config['tools']['openssl'], 'x509', '-in', str(certificate), '-checkend', '604800', '-noout'], timeout=10)
        description = run_tool([config['tools']['openssl'], 'x509', '-in', str(certificate), '-text', '-noout'], timeout=10).decode()
        key = re.search(r'Public Key Algorithm: rsaEncryption\s+Public-Key: \((\d+) bit\)', description)
        if not key or not 3072 <= int(key[1]) <= 8192:
            raise OpsError('rsa_3072_to_8192_recipient_required')
        run_tool([config['tools']['openssl'], 'cms', '-encrypt', '-binary', '-aes-256-gcm', '-outform', 'DER',
                  '-in', str(source), '-out', str(encrypted), '-recip', str(certificate),
                  '-keyopt', 'rsa_padding_mode:oaep', '-keyopt', 'rsa_oaep_md:sha256'], timeout=900)
    run_tool([config['tools']['openssl'], 'cms', '-cmsout', '-noout', '-inform', 'DER', '-in', str(encrypted)], timeout=30)
    with open(encrypted, 'rb') as stream:
        header = stream.read(4096)
    # DER OIDs for AuthEnvelopedData and AES-256-GCM; no ciphertext is printed.
    if bytes.fromhex('2a864886f70d0109100117') not in header or bytes.fromhex('60864801650304012e') not in header:
        raise OpsError('authenticated_encryption_required')
    import hashlib
    return hashlib.sha256(certificate_bytes).hexdigest()


@bounded(3500)
def execute(config, kind):
    os.umask(0o077)
    task, run_id = 'backup-' + kind, uuid.uuid4().hex
    report = {'contract': CONTRACT, 'task': task, 'runId': run_id, 'source': config['source'],
              'environment': config['environment'], 'startedAt': timestamp(), 'status': 'fail', 'remoteVerified': False}
    with task_lock(config['state_dir'], task):
        try:
            tmpfs_required(config['work_dir'])
            if kind != 'configuration' and {'pg_dump', 'pg_restore', 'psql'} - set(config['tools']):
                raise OpsError('postgresql_clients_required')
            store = S3Store(config['s3'])
            with tempfile.TemporaryDirectory(prefix='backup-' + kind + '-', dir=config['work_dir']) as work:
                work = Path(work)
                source, encrypted = work / 'archive', work / 'archive.cms'
                report.update(database_archive(config, kind, source) if kind != 'configuration' else {})
                if kind == 'configuration':
                    configuration_archive(config, source)
                report['encryptionRecipientSha256'] = encrypt_archive(config, source, encrypted)
                source.unlink()
                digest, size = digest_file(encrypted)
                prefix = f'{config["s3"]["prefix"]}/{config["environment"]}/{kind}/'
                key = prefix + utc_now().strftime('%Y%m%dT%H%M%SZ') + '-' + run_id + '-' + digest + '.cms'
                store.put_verified(key, encrypted, digest, size)
                report.update({'objectKey': key, 'ciphertextSha256': digest, 'ciphertextBytes': size,
                               'remoteVerified': True, 'privateAclVerified': True})
                report['retentionDeleted'] = store.prune(prefix, utc_now())
                report['status'] = 'pass'
        except Exception as error:
            report['error'] = error.code if isinstance(error, OpsError) else 'backup_failed'
        report['completedAt'] = timestamp()
        atomic_json(Path(config['state_dir']) / (task + '-latest.json'), report)
        if report['status'] == 'pass':
            atomic_json(Path(config['state_dir']) / (task + '-last-success.json'), report)
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', required=True)
    parser.add_argument('--kind', required=True, choices=KINDS)
    args = parser.parse_args(argv)
    try:
        report = execute(load_config(args.config), args.kind)
        # Protected receipt has the recovery reference. Public output is categorical.
        print(json.dumps({key: report[key] for key in ['contract', 'task', 'runId', 'status', 'completedAt', 'remoteVerified']}))
        return 0 if report['status'] == 'pass' else 1
    except Exception as error:
        print(json.dumps({'contract': CONTRACT, 'task': 'backup-' + args.kind, 'status': 'fail',
                          'error': error.code if isinstance(error, OpsError) else 'backup_failed'}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
